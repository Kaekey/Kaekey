// Screen and audio capture for the live lighting effects. Desktop app only (src-tauri/src/capture:
// PipeWire + portal on Linux, WASAPI + GDI on Windows); the web app doesn't offer Screen colour
// sync or the Audio visualizer.
//
// Sessions are polled: `read()` returns the latest data, in the shapes the shared mapping code in
// live-fx.ts expects. It rejects once the stream has ended (e.g. sharing stopped from the system).

import { invoke } from "@tauri-apps/api/core";
import { desktop } from "./platform";

export interface CaptureSupport {
  screen: boolean;
  /** The system asks which screen to share (Linux portal); otherwise the main display is used. */
  screenPicker: boolean;
  /** Microphone (default input). */
  mic: boolean;
  /** What's playing on the default output. */
  system: boolean;
}

/** Size of the RGBA screen thumbnail `startScreenCapture` reads. */
export const SCREEN_GRID = { width: 32, height: 18 } as const;

export interface CaptureSession {
  read(): Promise<Uint8Array>;
  stop(): Promise<void>;
}

/** Thrown by `read()` when the stream ended without an error. */
export const CAPTURE_ENDED = "ended";

const NONE: CaptureSupport = { screen: false, screenPicker: false, mic: false, system: false };
let support: Promise<CaptureSupport> | null = null;

export function captureSupport(): Promise<CaptureSupport> {
  if (!desktop) return Promise.resolve(NONE);
  return (support ??= invoke<CaptureSupport>("capture_support").catch(() => NONE));
}

async function call<T>(cmd: string, args?: Record<string, unknown>): Promise<T> {
  try {
    return await invoke<T>(cmd, args);
  } catch (e) {
    throw e instanceof Error ? e : new Error(String(e));
  }
}

function session(id: number): CaptureSession {
  let stopped = false;
  return {
    async read() {
      const data = await call<ArrayBuffer | number[]>("capture_read", { id });
      return data instanceof ArrayBuffer ? new Uint8Array(data) : Uint8Array.from(data);
    },
    async stop() {
      if (stopped) return;
      stopped = true;
      await call("capture_stop", { id }).catch(() => {});
    },
  };
}

/** Frequency bytes (Web Audio AnalyserNode format, 128 bins) from system audio or the mic. */
export async function startAudioCapture(source: "system" | "mic"): Promise<CaptureSession> {
  return session(await call<number>("capture_audio_start", { source }));
}

/** Asks which screen to share (system dialog). Null if the user cancels. Reads return an RGBA
 *  thumbnail of SCREEN_GRID size, or no bytes until the first frame arrives. */
export async function startScreenCapture(): Promise<CaptureSession | null> {
  const id = await call<number | null>("capture_screen_start");
  return id == null ? null : session(id);
}
