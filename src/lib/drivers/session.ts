// One session per opened HID transport. Reconnects create a new driver and session.
import { abortable, sleep } from "../async.ts";
import { withTimeout, type ReportTransport } from "../transport/types.ts";
import { makeAbortError } from "./base.ts";
import { SerialQueue } from "./shared.ts";

const RESTORE_TIMEOUT_MS = 1000;
type RestoreLighting = (signal: AbortSignal) => Promise<void>;
type Transport = { close(): Promise<void> };

export interface ReportExchangeSpec {
  report: Uint8Array;
  /** Protocol-level reply identity used to block ambiguous reuse after a missed required reply. */
  identity: string;
  signal?: AbortSignal;
  /** True for writes whose ACK may legitimately be absent. */
  optional?: boolean;
  /** For optional writes whose late ACK is indistinguishable from a read (drain one window instead of finishing immediately). */
  drainOptionalAck?: boolean;
  replyTimeoutMs: number;
  ackTimeoutMs?: number;
  drainTimeoutMs: number;
  /** Return the completed reply once matched/assembled, or null/undefined to keep waiting for more reports. */
  collect: (data: Uint8Array, draining: boolean) => Uint8Array | null | undefined;
  timeoutError: () => Error;
  desyncError: () => Error;
}

export class DriverSession {
  private readonly stop = new AbortController();
  readonly signal = this.stop.signal;
  private readonly operations = new SerialQueue();
  // Compound operations can await multiple exchanges without acquiring their own queue again.
  readonly wire = new SerialQueue();
  // Replies carry no sequence number; only a fresh transport session can clear a desynced identity.
  private readonly missedReplies = new Map<string, Error>();
  private closing?: Promise<void>;

  serialize<T>(fn: () => Promise<T>, signal?: AbortSignal): Promise<T> {
    if (this.signal.aborted) return Promise.reject(makeAbortError());
    return this.operations.enqueue(() => {
      this.signal.throwIfAborted();
      return fn();
    }, signal);
  }

  /**
   * Send one report and collect its matching reply strictly one at a time on `wire`.
   * - Pre-aborted or queued aborts reject immediately with AbortError and send nothing.
   * - In-flight aborts reject the caller promptly with AbortError while holding `wire`
   *   through one bounded `drainTimeoutMs` window so late reports cannot poison the next read.
   * - A required reply timeout or expired drain blocks `spec.identity` for the rest of this session.
   * - `close()` settles any active exchange or drain immediately and cleans up its listener and timer.
   */
  exchange(transport: ReportTransport, spec: ReportExchangeSpec): Promise<Uint8Array | null> {
    const {
      report,
      identity,
      signal,
      optional = false,
      drainOptionalAck = false,
      replyTimeoutMs,
      ackTimeoutMs = replyTimeoutMs,
      drainTimeoutMs,
      collect,
      timeoutError,
      desyncError,
    } = spec;

    if (this.signal.aborted || signal?.aborted) return Promise.reject(makeAbortError());
    const missed = this.missedReplies.get(identity);
    if (missed) return Promise.reject(missed);

    return new Promise<Uint8Array | null>((resolveCaller, rejectCaller) => {
      let callerSettled = false;
      let started = false;

      const settleCaller = (v: Uint8Array | null, err?: Error) => {
        if (callerSettled) return;
        callerSettled = true;
        if (signal) signal.removeEventListener("abort", onQueuedAbort);
        err ? rejectCaller(err) : resolveCaller(v);
      };

      const onQueuedAbort = () => {
        if (started) return;
        settleCaller(null, makeAbortError());
      };
      if (signal) signal.addEventListener("abort", onQueuedAbort, { once: true });

      const run = () => new Promise<void>((releaseQueue) => {
        if (callerSettled || this.signal.aborted || signal?.aborted) {
          settleCaller(null, makeAbortError());
          releaseQueue();
          return;
        }
        // An earlier request can time out while this one waits for the wire.
        const blocked = this.missedReplies.get(identity);
        if (blocked) {
          settleCaller(null, blocked);
          releaseQueue();
          return;
        }
        started = true;
        if (signal) signal.removeEventListener("abort", onQueuedAbort);

        let wireDone = false;
        let draining = false;
        let timer: ReturnType<typeof setTimeout> | null = null;

        const clearTimer = () => {
          if (timer !== null) {
            clearTimeout(timer);
            timer = null;
          }
        };

        const finishWire = (v: Uint8Array | null, err?: Error) => {
          if (wireDone) return;
          wireDone = true;
          this.signal.removeEventListener("abort", onClose);
          off();
          clearTimer();
          if (signal) signal.removeEventListener("abort", onInFlightAbort);
          if (!draining) settleCaller(v, err);
          releaseQueue();
        };

        const onTimeout = () => {
          if (wireDone) return;
          this.missedReplies.set(identity, desyncError());
          finishWire(null, timeoutError());
        };

        const onClose = () => finishWire(null, makeAbortError());
        const cancelDrain = () => finishWire(null);

        const startDrain = (err?: Error) => {
          if (wireDone || draining) return;
          draining = true;
          if (signal) signal.removeEventListener("abort", onInFlightAbort);
          clearTimer();
          timer = setTimeout(optional ? cancelDrain : onTimeout, drainTimeoutMs);
          settleCaller(null, err);
        };
        const onInFlightAbort = () => startDrain(makeAbortError());
        if (signal) signal.addEventListener("abort", onInFlightAbort, { once: true });

        const off = transport.onReport((data) => {
          if (wireDone) return;
          const assembled = collect(data, draining);
          if (!assembled) return;
          finishWire(draining ? null : assembled);
        });

        const onAckTimeout = () => {
          if (drainOptionalAck) startDrain();
          else finishWire(null);
        };
        timer = optional ? setTimeout(onAckTimeout, ackTimeoutMs) : setTimeout(onTimeout, replyTimeoutMs);

        this.signal.addEventListener("abort", onClose, { once: true });
        try {
          transport.send(report).catch((e) => {
            finishWire(null, e instanceof Error ? e : new Error(String(e)));
          });
        } catch (e) {
          finishWire(null, e instanceof Error ? e : new Error(String(e)));
        }
      });

      void this.wire.enqueue(run).catch((e) => settleCaller(null, e instanceof Error ? e : new Error(String(e))));
    });
  }

  /** Stop waiting for host I/O on disconnect. The host may still settle it later. */
  async io<T>(start: (signal: AbortSignal) => Promise<T>): Promise<T> {
    this.signal.throwIfAborted();
    return abortable(start(this.signal), this.signal);
  }

  delay(ms: number): Promise<void> {
    return sleep(ms, this.signal);
  }

  close(transport: Transport, restore?: RestoreLighting): Promise<void> {
    if (this.closing) return this.closing;
    if (this.signal.aborted) return Promise.resolve();
    this.closing = this.finish(transport, restore).finally(() => { this.closing = undefined; });
    this.stop.abort(makeAbortError());
    return this.closing;
  }

  private async finish(transport: Transport, restore?: RestoreLighting) {
    await Promise.all([this.wire.idle(), this.operations.idle()]);
    try {
      if (restore) await this.restoreLighting(restore);
    } catch (error) {
      try { await transport.close(); } catch { /* preserve the original release error */ }
      throw error;
    }
    await transport.close();
  }

  // Only the restore packet bypasses the stopped queues. Cancel any dongle
  // polling or feature-report waits when the restore deadline expires.
  private async restoreLighting(restore: RestoreLighting) {
    const cleanup = new AbortController();
    try {
      await withTimeout(restore(cleanup.signal), RESTORE_TIMEOUT_MS, "Restoring keyboard lighting");
    } finally {
      cleanup.abort();
    }
  }
}
