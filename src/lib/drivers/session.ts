// One session per opened HID transport. Reconnects create a new driver and session.
import { abortable, sleep } from "../async.ts";
import { withTimeout } from "../transport/types.ts";
import { makeAbortError } from "./base.ts";
import { SerialQueue } from "./shared.ts";

const RESTORE_TIMEOUT_MS = 1000;
type RestoreLighting = (signal: AbortSignal) => Promise<void>;
type Transport = { close(): Promise<void> };

export class DriverSession {
  private readonly stop = new AbortController();
  readonly signal = this.stop.signal;
  private readonly operations = new SerialQueue();
  // Compound operations can await multiple exchanges without acquiring their own queue again.
  readonly wire = new SerialQueue();
  private closing?: Promise<void>;

  serialize<T>(fn: () => Promise<T>, signal?: AbortSignal): Promise<T> {
    if (this.signal.aborted) return Promise.reject(makeAbortError());
    return this.operations.enqueue(() => {
      this.signal.throwIfAborted();
      return fn();
    }, signal);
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
