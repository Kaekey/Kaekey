// Live telemetry fan-out and deadline-based non-overlapping polling loop.
// Framework-free so route changes during polling, focus cadence, and error backoff can be unit-tested in Node.

import { isAbortError, type Driver } from "../drivers/base.ts";
import type { KeyMap } from "../types.ts";

export interface TelemetryFocus {
  keyId: string;
  locked: boolean;
  active: boolean;
}

export type TelemetryListener = (frame: KeyMap<number>, t: number, partial: boolean) => void;

/** Synchronous fan-out for incoming HID telemetry frames (never coalesced by animation frames). */
export class TelemetryHub {
  private readonly listeners = new Set<TelemetryListener>();

  subscribe(listener: TelemetryListener): () => void {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }

  emit(frame: KeyMap<number>, t: number, partial: boolean): void {
    for (const listener of this.listeners) listener(frame, t, partial);
  }

  get listenerCount(): number {
    return this.listeners.size;
  }
}

export interface TelemetryPollOptions {
  driver: Pick<Driver, "telemetry" | "wireless">;
  isTester: boolean;
  getFocus: () => TelemetryFocus | null;
  onFrame: (frame: KeyMap<number>, now: number, partial: boolean) => void;
  onStopped?: (error: unknown) => void;
  pollMs?: number;
  errorRetryMs?: number;
  maxConsecutiveErrors?: number;
  now?: () => number;
}

/**
 * Starts a non-overlapping, abortable telemetry polling loop.
 * Returns a cleanup callback suitable for a Svelte `$effect` destructor (e.g., on route change or disconnect).
 */
export function startTelemetryPolling(opts: TelemetryPollOptions): () => void {
  const {
    driver,
    isTester,
    getFocus,
    onFrame,
    onStopped,
    pollMs = isTester ? (driver.wireless ? 30 : 4) : (driver.wireless ? 100 : 16),
    errorRetryMs = 250,
    maxConsecutiveErrors = 3,
    now = () => performance.now(),
  } = opts;

  const ac = new AbortController();
  let timer: ReturnType<typeof setTimeout> | undefined;
  let consecutiveErrors = 0;
  let lastFullScan = 0;

  const tick = async () => {
    if (ac.signal.aborted) return;
    const started = now();
    const focus = isTester ? getFocus() : null;
    // Never switch pages mid-press (prevents page-switch stalls/bleed on held keys).
    // While idle: locked keys refresh the full board sparingly; unlocked auto-follow scans quickly.
    const useFocus = !!focus && (
      focus.active ||
      (started - lastFullScan < (focus.locked ? 1500 : 100))
    );
    try {
      const frame = await driver.telemetry(ac.signal, useFocus ? focus.keyId : undefined);
      if (ac.signal.aborted) return;
      const finished = now();
      if (!useFocus) lastFullScan = finished;
      if (Object.keys(frame).length > 0) {
        onFrame(frame, finished, useFocus);
      }
      consecutiveErrors = 0;
      const waitMs = Math.max(0, pollMs - (finished - started));
      timer = setTimeout(tick, waitMs);
    } catch (e) {
      if (ac.signal.aborted || isAbortError(e)) return;
      consecutiveErrors += 1;
      if (consecutiveErrors >= maxConsecutiveErrors) {
        onStopped?.(e);
        return;
      }
      timer = setTimeout(tick, errorRetryMs);
    }
  };

  void tick();

  return () => {
    ac.abort();
    if (timer !== undefined) {
      clearTimeout(timer);
      timer = undefined;
    }
  };
}
