// Generation-tracked keycode catalog loader for AppState.
// Clears stale key names on disconnect, missing catalogs, or load errors, validates HTTP status
// and JSON payload shape, and ignores stale responses that finish after the active device changes.
// Framework-free so every race/error case can be unit-tested in Node.

import type { Keycode } from "../types.ts";

export interface KeycodeCatalogState {
  readonly keycodes: Keycode[];
  readonly transparentCode: number | null;
}

export interface KeycodeLoadResult {
  readonly stale: boolean;
  readonly error?: Error;
}

function parseKeycodeCatalogPayload(raw: unknown): KeycodeCatalogState {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
    throw new Error("Keycode catalog is not a JSON object");
  }
  const obj = raw as Record<string, unknown>;
  if (!Array.isArray(obj.keycodes)) {
    throw new Error('Keycode catalog is missing a "keycodes" array');
  }
  const keycodes: Keycode[] = [];
  for (let i = 0; i < obj.keycodes.length; i++) {
    const entry = obj.keycodes[i];
    if (!entry || typeof entry !== "object" || Array.isArray(entry)) {
      throw new Error(`Invalid keycode entry at index ${i}`);
    }
    const rec = entry as Record<string, unknown>;
    if (typeof rec.code !== "number" || !Number.isFinite(rec.code) || typeof rec.name !== "string") {
      throw new Error(`Keycode entry at index ${i} must have numeric "code" and string "name"`);
    }
    keycodes.push({
      code: rec.code,
      name: rec.name,
      group: typeof rec.group === "string" ? rec.group : "",
      ...(typeof rec.warn === "string" ? { warn: rec.warn } : {}),
    });
  }
  let transparentCode: number | null = null;
  if (obj.transparent !== undefined && obj.transparent !== null) {
    if (typeof obj.transparent !== "number" || !Number.isFinite(obj.transparent)) {
      throw new Error('Keycode catalog "transparent" must be a finite number or null');
    }
    transparentCode = obj.transparent;
  }
  return { keycodes, transparentCode };
}

export class KeycodeCatalogLoader {
  private generation = 0;
  private state: KeycodeCatalogState = { keycodes: [], transparentCode: null };
  private readonly onChange?: (state: KeycodeCatalogState) => void;

  constructor(onChange?: (state: KeycodeCatalogState) => void) {
    this.onChange = onChange;
  }

  get current(): KeycodeCatalogState {
    return this.state;
  }

  private setState(next: KeycodeCatalogState): void {
    this.state = next;
    this.onChange?.(next);
  }

  /** Clear loaded key names and transparent code and invalidate any in-flight catalog fetch. */
  clear(): void {
    this.generation++;
    this.setState({ keycodes: [], transparentCode: null });
  }

  /**
   * Load `public/keycodes/<set>.json`. When `set` is null/empty, clears state without fetching.
   * When another load or `clear()` occurs before this fetch completes, the stale result is ignored.
   */
  async load(
    set: string | null | undefined,
    opts: { baseUrl?: string; fetchImpl?: typeof fetch } = {},
  ): Promise<KeycodeLoadResult> {
    const myGen = ++this.generation;
    this.setState({ keycodes: [], transparentCode: null });
    if (!set) return { stale: false };

    const baseUrl = opts.baseUrl ?? "/";
    const fetchFn = opts.fetchImpl ?? globalThis.fetch;
    try {
      const res = await fetchFn(`${baseUrl}keycodes/${set}.json`);
      if (myGen !== this.generation) return { stale: true };
      if (!res.ok) {
        throw new Error(`HTTP ${res.status}${res.statusText ? ` ${res.statusText}` : ""} loading keycodes/${set}.json`);
      }
      const raw: unknown = await res.json();
      if (myGen !== this.generation) return { stale: true };
      const parsed = parseKeycodeCatalogPayload(raw);
      if (myGen !== this.generation) return { stale: true };
      this.setState(parsed);
      return { stale: false };
    } catch (e) {
      if (myGen !== this.generation) return { stale: true };
      this.setState({ keycodes: [], transparentCode: null });
      return { stale: false, error: e instanceof Error ? e : new Error(String(e)) };
    }
  }
}
