// Live RGB streaming lifecycle controller (angled wave, screen sync, audio visualizer).
// Framework-free so stream switching, route-leave teardown, transient HID retries, and
// failure-recovery rgbLiveRelease() can be unit-tested in Node.

import type { Driver } from "./drivers/base.ts";
import type { KeyMap, Rgb } from "./types.ts";

export type LiveMode = "none" | "wave" | "screen" | "audio";

export interface LiveCaptureHandle {
  stop(): Promise<void> | void;
}

export type LiveRgbDriver = Pick<Driver, "has" | "rgbLiveSet" | "rgbLiveRelease" | "wireless">;

export const MAX_LIVE_FRAME_FAILURES = 8;

/**
 * Wraps `driver.rgbLiveSet()` so transient USB/HID hiccups are retried instead of aborting
 * a live stream immediately; only `maxFailures` consecutive failures abort the stream.
 */
export function createFrameSender(
  driver: Pick<Driver, "rgbLiveSet">,
  maxFailures = MAX_LIVE_FRAME_FAILURES,
  retryDelayMs = 100,
): (frame: KeyMap<Rgb>) => Promise<void> {
  let failures = 0;
  return async (frame: KeyMap<Rgb>) => {
    try {
      await driver.rgbLiveSet(frame);
      failures = 0;
    } catch (e) {
      if (++failures >= maxFailures) throw e;
      if (retryDelayMs > 0) await new Promise((r) => setTimeout(r, retryDelayMs));
    }
  };
}

/**
 * Gives the keyboard its own lighting back after a mid-stream failure, retrying briefly in case
 * the bus or keyboard is momentarily busy. Returns true if `rgbLiveRelease()` succeeded.
 */
export async function releaseLiveWithRetry(
  driver: Pick<Driver, "rgbLiveRelease">,
  shouldContinue: () => boolean,
  attempts = 3,
  retryDelayMs = 400,
): Promise<boolean> {
  for (let attempt = 0; attempt < attempts && shouldContinue(); attempt++) {
    try {
      await driver.rgbLiveRelease();
      return true;
    } catch {
      if (attempt + 1 < attempts && retryDelayMs > 0) {
        await new Promise((r) => setTimeout(r, retryDelayMs));
      }
    }
  }
  return false;
}

export interface LiveRgbControllerCallbacks {
  getDriver: () => LiveRgbDriver | null;
  onModeChange?: (mode: LiveMode) => void;
  onLiveColors: (colors: KeyMap<Rgb>) => void;
  /** Called on explicit stop with `release: true` to release hardware live RGB (e.g. via app.apply). */
  onRelease: (prevMode: Exclude<LiveMode, "none">, toastLabel?: string) => Promise<void>;
  /** Called when a running stream fails after retries so the UI can notify the user. */
  onStreamError?: (what: string, error: unknown) => void;
  releaseAttempts?: number;
  releaseRetryMs?: number;
}

export interface LiveStreamRunContext {
  token: number;
  isActive: () => boolean;
  setCapture: (capture: LiveCaptureHandle | null) => void;
  sendFrame: (frame: KeyMap<Rgb>) => Promise<void>;
  emitColors: (frame: KeyMap<Rgb>) => void;
}

/**
 * Coordinates mutually exclusive live RGB streams, capture handles, failure recovery,
 * and clean unmount/route-change teardown.
 */
export class LiveRgbController {
  mode: LiveMode = "none";
  private token = 0;
  private loop: Promise<void> | null = null;
  private activeCapture: LiveCaptureHandle | null = null;
  private readonly cb: LiveRgbControllerCallbacks;

  constructor(callbacks: LiveRgbControllerCallbacks) {
    this.cb = callbacks;
  }

  private setMode(next: LiveMode): void {
    if (this.mode === next) return;
    this.mode = next;
    this.cb.onModeChange?.(next);
  }

  cleanupMedia(): void {
    if (this.activeCapture) {
      void this.activeCapture.stop();
      this.activeCapture = null;
    }
  }

  /** Advance the generation token (used to cancel a pending capture picker before `run()` starts). */
  nextToken(): number {
    return ++this.token;
  }

  get currentToken(): number {
    return this.token;
  }

  /**
   * Starts a live stream loop for `mode`. The caller may pass an already-allocated `token`
   * (e.g. allocated before an async screen/audio picker) and `capture` handle.
   */
  run(
    mode: Exclude<LiveMode, "none">,
    what: string,
    driver: LiveRgbDriver,
    runner: (ctx: LiveStreamRunContext) => Promise<void>,
    opts: { token?: number; capture?: LiveCaptureHandle | null; maxFrameFailures?: number; frameRetryMs?: number } = {},
  ): void {
    const myToken = opts.token ?? ++this.token;
    if (this.token !== myToken || this.cb.getDriver() !== driver) {
      void opts.capture?.stop();
      return;
    }
    if (opts.capture) this.activeCapture = opts.capture;
    this.setMode(mode);

    const sendFrame = createFrameSender(driver, opts.maxFrameFailures, opts.frameRetryMs);
    const ctx: LiveStreamRunContext = {
      token: myToken,
      isActive: () => this.mode === mode && this.token === myToken && this.cb.getDriver() === driver,
      setCapture: (cap) => { this.activeCapture = cap; },
      sendFrame,
      emitColors: (frame) => {
        if (this.token === myToken) this.cb.onLiveColors(frame);
      },
    };

    this.loop = (async () => {
      try {
        await runner(ctx);
      } catch (e) {
        if (this.token === myToken) {
          this.cb.onLiveColors({});
          this.cb.onStreamError?.(what, e);
          await releaseLiveWithRetry(
            driver,
            () => this.cb.getDriver() === driver,
            this.cb.releaseAttempts,
            this.cb.releaseRetryMs,
          );
        }
      } finally {
        if (this.token === myToken) {
          this.cleanupMedia();
          this.setMode("none");
        }
      }
    })();
  }

  /** Stop the active live stream; optionally releases hardware live RGB mode via `onRelease`. */
  async stop(release = true, toastLabel?: string): Promise<void> {
    const prevMode = this.mode;
    this.setMode("none");
    this.token++;
    this.cleanupMedia();
    if (this.loop) {
      await this.loop.catch(() => undefined);
      this.loop = null;
    }
    if (release && prevMode !== "none" && this.cb.getDriver()?.has("rgb_live")) {
      await this.cb.onRelease(prevMode, toastLabel);
    }
  }

  /**
   * Synchronous destructor for component unmount / route leave / driver switch.
   * Cancels pending pickers and active loops, stops media capture, and releases hardware
   * live RGB once the in-flight frame loop settles (only if `drv` is still the active driver).
   */
  teardownForDriver(drv: LiveRgbDriver | null): void {
    this.token++;
    if (this.mode === "none") return;
    this.setMode("none");
    this.cleanupMedia();
    const pendingLoop = this.loop;
    this.loop = null;
    void (pendingLoop ?? Promise.resolve()).finally(() => {
      if (drv && this.cb.getDriver() === drv && drv.has("rgb_live")) {
        drv.rgbLiveRelease().catch(() => undefined);
        this.cb.onLiveColors({});
      }
    });
  }
}
