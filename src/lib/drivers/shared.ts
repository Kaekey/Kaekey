// Shared framework-free helpers for keyboard drivers: FIFO async queue with abort support,
// timing, chunking, numeric bounds validation, and byte helpers.

import { makeAbortError } from "./base.ts";

/**
 * Strict FIFO async job queue.
 * - Jobs run strictly one at a time in submission order.
 * - A failing job never poisons the queue for subsequent jobs.
 * - Optional AbortSignal cancels jobs before enqueueing or while waiting in the queue
 *   (rejecting the caller immediately without running the skipped job).
 */
export class SerialQueue {
  private tail: Promise<unknown> = Promise.resolve();

  idle(): Promise<unknown> { return this.tail; }

  enqueue<T>(fn: () => Promise<T>, signal?: AbortSignal): Promise<T> {
    if (signal?.aborted) return Promise.reject(makeAbortError());

    return new Promise<T>((resolve, reject) => {
      let settled = false;
      let started = false;

      const settle = (ok: boolean, val: unknown) => {
        if (settled) return;
        settled = true;
        if (signal) signal.removeEventListener("abort", onQueuedAbort);
        if (ok) resolve(val as T);
        else reject(val);
      };

      const onQueuedAbort = () => {
        if (started) return;
        settle(false, makeAbortError());
      };
      if (signal) signal.addEventListener("abort", onQueuedAbort, { once: true });

      const run = async () => {
        if (settled || signal?.aborted) {
          settle(false, makeAbortError());
          return;
        }
        started = true;
        if (signal) signal.removeEventListener("abort", onQueuedAbort);
        try {
          const result = await fn();
          settle(true, result);
        } catch (err) {
          settle(false, err);
        }
      };

      const next = this.tail.then(run, run);
      this.tail = next.catch(() => undefined);
    });
  }
}

export { sleep } from "../async.ts";

export const chunks = <T>(xs: readonly T[], n: number): T[][] =>
  Array.from({ length: Math.ceil(xs.length / n) }, (_, i) => xs.slice(i * n, i * n + n));

export const clamp = (v: number, lo: number, hi: number): number => Math.max(lo, Math.min(hi, v));

export const round2 = (v: number): number => Math.round(v * 100) / 100;

export const round3 = (v: number): number => Math.round(v * 1000) / 1000;

export const u16le = (buf: Uint8Array, off: number): number =>
  off + 1 < buf.length ? buf[off] | (buf[off + 1] << 8) : 0;

export function requireFinite(v: number, what: string): number {
  if (typeof v !== "number" || !Number.isFinite(v)) throw new Error(`${what} must be a finite number`);
  return v;
}

/** Validate a millimetre value against [min, max] (rejecting non-finite and out-of-range values) and convert to µm. */
export function checkedUm(mm: number, min: number, max: number, what: string): number {
  requireFinite(mm, what);
  const minUm = Math.round(min * 1000);
  const maxUm = Math.round(max * 1000);
  const v = Math.round(mm * 1000);
  if (v < minUm || v > maxUm) {
    throw new Error(`${what} ${mm} mm is out of range (${min}–${max} mm)`);
  }
  return v;
}

/** Validate a 0-based integer index in [0, count - 1]. */
export function checkedIndex(index: number, count: number, what: string): number {
  if (typeof index !== "number" || !Number.isInteger(index) || index < 0 || index >= count) {
    if (count <= 0) throw new Error(`${what} is not supported on this keyboard`);
    throw new Error(`${what} ${index} is out of range (0–${count - 1})`);
  }
  return index;
}

/** Validate a millimetre value against [min, max] using µm boundary rounding and return the millimetre value. */
export function checkedMm(mm: number, min: number, max: number, what: string): number {
  checkedUm(mm, min, max, what);
  return mm;
}
