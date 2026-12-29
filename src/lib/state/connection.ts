// Device reconnect-window and unambiguous auto-connect candidate selection helpers.
// Framework-free so reconnect / auto-connect behavior can be unit-tested in Node.

import type { DriverEntry, PairedDevice } from "../drivers/registry.ts";
import type { KeyboardDefinition } from "../types.ts";

export const RECONNECT_MS = 10_000;

/** Tracks an expected USB re-enumeration window (e.g. after polling-rate change). */
export class ReconnectWindow {
  private until = 0;
  private readonly durationMs: number;
  private readonly now: () => number;

  constructor(durationMs = RECONNECT_MS, now: () => number = () => Date.now()) {
    this.durationMs = durationMs;
    this.now = now;
  }

  expect(): void {
    this.until = this.now() + this.durationMs;
  }

  isActive(): boolean {
    return this.now() < this.until;
  }

  clear(): void {
    this.until = 0;
  }
}

export interface AutoConnectCandidate {
  entry: DriverEntry;
  device: PairedDevice;
}

/**
 * Finds the unique already-granted hardware keyboard across registered driver entries.
 * Returns `null` when zero or multiple distinct keyboards are paired (ambiguous), skipping demos and local-server.
 */
export async function findUniquePairedHardware(
  entries: readonly DriverEntry[],
  defs: readonly KeyboardDefinition[],
): Promise<AutoConnectCandidate | null> {
  const found = new Map<string, AutoConnectCandidate>();
  for (const entry of entries) {
    // The local server is probed over the network; only reuse it when it was the last device.
    if (entry.demo || !entry.paired || entry.id === "local-server" || !entry.supported()) continue;
    const list = await entry.paired(defs as KeyboardDefinition[]).catch(() => [] as PairedDevice[]);
    for (const device of list) {
      const key = `${entry.id}:${device.def.id}`;
      if (!found.has(key)) found.set(key, { entry, device });
    }
  }
  if (found.size !== 1) return null;
  const [candidate] = found.values();
  return candidate;
}
