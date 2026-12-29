// Shared serialized request/reply I/O, AbortSignal cancellation with bounded late-reply draining,
// and key index maps for SayoDevice v2 drivers.

import type { AnalogKeyRecord, SayoDeviceCore, SayoRequest } from "../../core/sayodevice-core.ts";
import type { ReportTransport } from "../../transport/types.ts";
import type { KeyboardDefinition } from "../../types.ts";
import { makeAbortError } from "../base.ts";
import { SerialQueue } from "../shared.ts";
import { DRAIN_TIMEOUT_MS, REPLY_TIMEOUT_MS } from "./constants.ts";

export interface SayoDeviceTiming {
  replyTimeoutMs?: number;
  drainTimeoutMs?: number;
}

function requestIdentity(req: Pick<SayoRequest, "cmd" | "index">): string {
  return `${req.cmd}:${req.index}`;
}

export class SayoDeviceContext {
  readonly core: SayoDeviceCore;
  readonly transport: ReportTransport;
  readonly definition: KeyboardDefinition;
  /** key id -> 0-based SayoDevice analog key index (cmd 0x1c / 0x15). */
  readonly index = new Map<string, number>();
  readonly idByIndex = new Map<number, string>();

  private readonly replyTimeoutMs: number;
  private readonly drainTimeoutMs: number;
  private readonly wireQueue = new SerialQueue();
  /** Outer operation queue serializing compound read-modify-write + SaveAll sequences.
   *  Separate from `wireQueue` so compound operations never deadlock on their own inner `ask()` calls. */
  private readonly opQueue = new SerialQueue();
  /** Cancels any active post-abort drain wait immediately (called during close()). */
  private activeDrainCancel: (() => void) | null = null;
  /**
   * Request identities (`cmd:index`) whose cancelled exchange timed out without observing its late
   * reply. Because SayoDevice v2 replies match only by `(echo=0x12, cmd, index)` with no per-request
   * sequence ID, a timeout cannot prove the late reply will never arrive; callers must resynchronize
   * (`open()` / reconnect) before reusing a desynchronized identity.
   */
  private readonly desyncedIdentities = new Set<string>();

  constructor(
    definition: KeyboardDefinition,
    transport: ReportTransport,
    core: SayoDeviceCore,
    timing: SayoDeviceTiming = {},
  ) {
    this.definition = definition;
    this.transport = transport;
    this.core = core;
    this.replyTimeoutMs = timing.replyTimeoutMs ?? REPLY_TIMEOUT_MS;
    this.drainTimeoutMs = timing.drainTimeoutMs ?? DRAIN_TIMEOUT_MS;
    for (const k of definition.layout.flat()) {
      if (typeof k.index !== "number" || !Number.isInteger(k.index) || k.index < 0 || k.index > 255) {
        throw new Error(`key "${k.id}" has no valid integer "index" in ${definition.id}`);
      }
      this.index.set(k.id, k.index);
      this.idByIndex.set(k.index, k.id);
    }
  }

  /** Resolve a key id from the definition, throwing on unknown ids. */
  indexOf(id: string): number {
    const idx = this.index.get(id);
    if (idx == null) throw new Error(`unknown key "${id}"`);
    return idx;
  }

  /** Cancel any in-flight post-abort drain timer/listener immediately (used on driver close()). */
  cancelPendingDrain(): void {
    this.activeDrainCancel?.();
  }

  /** Clear desynchronized request identities after a reconnect or re-open. */
  resetSync(): void {
    this.desyncedIdentities.clear();
  }

  /** True if a cancelled request for `(cmd, index)` timed out without draining its reply. */
  isDesynchronized(cmd: number, index: number): boolean {
    return this.desyncedIdentities.has(`${cmd}:${index}`);
  }

  /** Serialize a multi-step operation (e.g. read-modify-write + SaveAll) end-to-end.
   *  Never call `serialize()` recursively from inside an already-serialized callback. */
  serialize<T>(fn: () => Promise<T>, signal?: AbortSignal): Promise<T> {
    return this.opQueue.enqueue(fn, signal);
  }

  /**
   * Send one request and wait for its matching Report ID 0x22 reply. Strictly one in flight.
   *
   * Cancellation semantics:
   * - Pre-aborted or queued aborts reject immediately with `AbortError` and send nothing.
   * - In-flight aborts reject the caller promptly with `AbortError` while holding `wireQueue`
   *   for up to `drainTimeoutMs` so a late matching reply is consumed instead of satisfying the
   *   next request with the same `(cmd, index)`.
   * - If the drain window expires without observing the late reply, `(cmd, index)` is marked
   *   desynchronized and subsequent requests for that identity reject until resynchronization
   *   (`open()` / reconnect).
   */
  ask(req: SayoRequest, signal?: AbortSignal): Promise<Uint8Array> {
    if (signal?.aborted) return Promise.reject(makeAbortError());
    const identity = requestIdentity(req);
    if (this.desyncedIdentities.has(identity)) {
      return Promise.reject(new Error(
        `SayoDevice command 0x${req.cmd.toString(16)} (index ${req.index}) lost synchronization after a cancelled reply timed out; reconnect or re-open the device`,
      ));
    }

    return new Promise<Uint8Array>((resolveCaller, rejectCaller) => {
      let callerSettled = false;
      let started = false;

      const settleCaller = (v: Uint8Array | null, err?: Error) => {
        if (callerSettled) return;
        callerSettled = true;
        if (signal) signal.removeEventListener("abort", onQueuedAbort);
        err ? rejectCaller(err) : resolveCaller(v!);
      };

      const onQueuedAbort = () => {
        if (started) return;
        settleCaller(null, makeAbortError());
      };
      if (signal) signal.addEventListener("abort", onQueuedAbort, { once: true });

      const run = () => new Promise<void>((releaseQueue) => {
        if (callerSettled || signal?.aborted) {
          settleCaller(null, makeAbortError());
          releaseQueue();
          return;
        }
        if (this.desyncedIdentities.has(identity)) {
          settleCaller(null, new Error(
            `SayoDevice command 0x${req.cmd.toString(16)} (index ${req.index}) lost synchronization after a cancelled reply timed out; reconnect or re-open the device`,
          ));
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
          if (this.activeDrainCancel === cancelDrain) this.activeDrainCancel = null;
          off();
          clearTimer();
          if (signal) signal.removeEventListener("abort", onInFlightAbort);
          if (!draining) settleCaller(v, err);
          releaseQueue();
        };

        const cancelDrain = () => finishWire(null);

        const onInFlightAbort = () => {
          if (wireDone || draining) return;
          draining = true;
          if (signal) signal.removeEventListener("abort", onInFlightAbort);
          this.activeDrainCancel = cancelDrain;
          clearTimer();
          timer = setTimeout(() => {
            // Drain timed out without seeing the late reply: the protocol has no per-request
            // sequence ID, so mark this (cmd, index) identity desynchronized until resync/re-open.
            this.desyncedIdentities.add(identity);
            finishWire(null);
          }, this.drainTimeoutMs);
          settleCaller(null, makeAbortError());
        };
        if (signal) signal.addEventListener("abort", onInFlightAbort, { once: true });

        const off = this.transport.onReport((data) => {
          if (wireDone) return;
          if (!this.core.matches(req, data)) return; // ignore unsolicited push frames / unrelated reports
          if (draining) {
            finishWire(null);
            return;
          }
          finishWire(data);
        });

        timer = setTimeout(
          () => finishWire(null, new Error(`keyboard didn't answer command 0x${req.cmd.toString(16)}`)),
          this.replyTimeoutMs,
        );

        try {
          this.transport.send(req.report).catch((e) => {
            finishWire(null, e instanceof Error ? e : new Error(String(e)));
          });
        } catch (e) {
          finishWire(null, e instanceof Error ? e : new Error(String(e)));
        }
      });

      void this.wireQueue.enqueue(run);
    });
  }

  async readAnalogKey(keyIndex: number, signal?: AbortSignal): Promise<AnalogKeyRecord> {
    if (signal?.aborted) throw makeAbortError();
    const reply = await this.ask(this.core.getAnalogKey2(keyIndex), signal);
    return this.core.decodeAnalogKey2(reply, keyIndex);
  }

  async writeAnalogKey(keyIndex: number, record: AnalogKeyRecord): Promise<AnalogKeyRecord> {
    const reply = await this.ask(this.core.setAnalogKey2(keyIndex, record));
    return this.core.decodeAnalogKey2(reply, keyIndex);
  }

  async saveAll(): Promise<void> {
    const reply = await this.ask(this.core.saveAll());
    this.core.decodeSaveAll(reply);
  }
}
