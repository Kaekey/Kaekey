// Undo/redo history stack, in-flight write tracking, and per-key restore helpers.
// Framework-free so undo/redo transitions and write status can be unit-tested in Node.

import type { Driver } from "../drivers/base.ts";
import type { KeyMap, KeySettings } from "../types.ts";

/** One undoable change. Both directions run against the current driver. */
export interface HistoryEntry {
  label: string;
  undo: (d: Driver) => Promise<unknown>;
  redo: (d: Driver) => Promise<unknown>;
  /** Only touches browser storage, so undo/redo isn't a keyboard write either. */
  local?: boolean;
}

export interface ApplyOptions {
  reload?: boolean;
  /** Makes the change undoable: how to put things back. */
  undo?: (d: Driver) => Promise<unknown>;
  /** Shortcut for per-key performance changes: undo restores these keys' current settings. */
  keys?: string[];
  /** The change only touches browser storage: don't show it in the "saved to keyboard" indicator. */
  local?: boolean;
}

/** Outcome of the latest keyboard write, shown in the header. */
export interface SaveStatus {
  state: "idle" | "writing" | "saved" | "error";
  label: string | null;
  at: number;
  error?: string;
  retry?: () => Promise<unknown>;
}

export const HISTORY_LIMIT = 50;

export interface HistorySnapshot {
  past: HistoryEntry[];
  future: HistoryEntry[];
  save: SaveStatus;
  writesInFlight: number;
}

export interface WriteEndOutcome {
  error?: unknown;
  retry?: () => Promise<unknown>;
  skipped?: boolean;
}

/**
 * Pure controller for undo/redo history and header write-status tracking.
 * Accepts an optional `onChange` hook so reactive stores (Svelte runes) stay in sync.
 */
export class HistoryController {
  past: HistoryEntry[] = [];
  future: HistoryEntry[] = [];
  save: SaveStatus = { state: "idle", label: null, at: 0 };
  writesInFlight = 0;

  private readonly limit: number;
  private readonly now: () => number;
  private readonly onChange?: (snap: HistorySnapshot) => void;

  constructor(opts: { limit?: number; now?: () => number; onChange?: (snap: HistorySnapshot) => void } = {}) {
    this.limit = opts.limit ?? HISTORY_LIMIT;
    this.now = opts.now ?? (() => Date.now());
    this.onChange = opts.onChange;
  }

  private emit(): void {
    this.onChange?.({
      past: this.past,
      future: this.future,
      save: this.save,
      writesInFlight: this.writesInFlight,
    });
  }

  record(entry: HistoryEntry): void {
    this.past = [...this.past.slice(-this.limit + 1), entry];
    this.future = [];
    this.emit();
  }

  peek(dir: "undo" | "redo"): HistoryEntry | undefined {
    return (dir === "undo" ? this.past : this.future).at(-1);
  }

  commitStep(dir: "undo" | "redo"): HistoryEntry | undefined {
    const entry = this.peek(dir);
    if (!entry) return undefined;
    if (dir === "undo") {
      this.past = this.past.slice(0, -1);
      this.future = [...this.future, entry];
    } else {
      this.future = this.future.slice(0, -1);
      this.past = [...this.past, entry];
    }
    this.emit();
    return entry;
  }

  clearHistory(): void {
    this.past = [];
    this.future = [];
    this.emit();
  }

  beginWrite(label: string | null): void {
    this.writesInFlight += 1;
    this.save = { state: "writing", label, at: this.now() };
    this.emit();
  }

  /** Finish one tracked write. Failures always show; success shows once nothing else is still writing. */
  endWrite(label: string | null, outcome: WriteEndOutcome = {}): void {
    this.writesInFlight = Math.max(0, this.writesInFlight - 1);
    const { error, retry, skipped } = outcome;
    if (error !== undefined) {
      this.save = {
        state: "error",
        label,
        at: this.now(),
        error: error instanceof Error ? error.message : String(error),
        retry,
      };
    } else if (this.writesInFlight === 0 && this.save.state === "writing") {
      this.save = skipped
        ? { state: "idle", label: null, at: this.now() }
        : { state: "saved", label, at: this.now() };
    }
    this.emit();
  }

  dismissSaveError(): void {
    if (this.save.state === "error") {
      this.save = { state: "idle", label: null, at: this.now() };
      this.emit();
    }
  }

  async trackWrite<T>(label: string, fn: () => Promise<T>, retry?: () => Promise<unknown>): Promise<T> {
    this.beginWrite(label);
    try {
      const res = await fn();
      this.endWrite(label);
      return res;
    } catch (e) {
      this.endWrite(label, { error: e, retry });
      throw e;
    }
  }

  resetForDisconnect(): void {
    this.past = [];
    this.future = [];
    this.writesInFlight = 0;
    this.save = { state: "idle", label: null, at: this.now() };
    this.emit();
  }
}

/** Apply a copied or captured setting using the current target's capabilities. */
export async function applyKeySettings(d: Driver, ids: string[], s: KeySettings): Promise<void> {
  if (d.has("actuation")) await d.setActuation(ids, s.actuation);
  const release = d.releasePoint ? s.release : undefined;
  if (d.has("deadzones") && (s.topDeadzone != null || s.bottomDeadzone != null || release != null)) {
    await d.setDeadzones(ids, {
      top: s.topDeadzone,
      bottom: s.bottomDeadzone,
      ...(release != null ? { release } : {}),
    });
  }
  if (d.switchTypes.length > 0 && s.switchType != null) {
    await d.setSwitchType(ids, s.switchType);
  }
  if (d.has("rapid_trigger")) {
    await d.setRapidTrigger(ids, s.rt ? { enabled: true, press: s.rtPress, release: s.rtRelease } : { enabled: false });
  }
}

/** Builds an undo closure that restores `keys` to their captured actuation / deadzone / switch / RT settings. */
export function createRestoreKeys(
  settings: KeyMap<KeySettings> | null | undefined,
  keys: readonly string[],
): (d: Driver) => Promise<void> {
  const saved = Object.fromEntries(keys.flatMap((id) => (settings?.[id] ? [[id, { ...settings[id] }]] : [])));
  return async (d: Driver) => {
    const groups = new Map<string, string[]>();
    for (const [id, s] of Object.entries(saved)) {
      const k = JSON.stringify(s);
      groups.set(k, [...(groups.get(k) ?? []), id]);
    }
    for (const [k, ids] of groups) {
      await applyKeySettings(d, ids, JSON.parse(k) as KeySettings);
    }
  };
}
