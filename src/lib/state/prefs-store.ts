// Browser preference storage helpers with transparent `kaekey.*` / legacy `viber.*` migration.
// Framework-free so every persistence helper can be unit-tested in Node with an injected storage.

import {
  DEFAULT_APPEARANCE,
  normalizeAccentMode,
  normalizeCornerStyle,
  normalizeGradientAngle,
  normalizeGradientId,
  normalizeHex,
  type AppearancePrefs,
} from "../appearance.ts";
import { normalizeSwitchView, type SwitchViewMode } from "../key-meta.ts";
import { STANDARD_PCB_MM, clampPcbThickness, type CatalogSwitch } from "../switch-catalog-core.ts";

export interface StorageBackend {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
  removeItem(key: string): void;
}

export interface PrefsStore {
  get(key: string): string | null;
  set(key: string, value: string | null): void;
}

function defaultStorage(): StorageBackend | null {
  try {
    return typeof localStorage !== "undefined" ? localStorage : null;
  } catch {
    return null;
  }
}

/** Creates a key-value preference store that migrates legacy `viber.*` keys to `kaekey.*` on first read. */
export function createPrefsStore(storage?: StorageBackend | null): PrefsStore {
  const resolve = () => (storage === undefined ? defaultStorage() : storage);
  return {
    get(key: string) {
      try {
        const s = resolve();
        if (!s) return null;
        const v = s.getItem(`kaekey.${key}`);
        if (v != null) return v;
        // Settings saved before the rename to Kaekey: move them over on first read.
        const legacy = s.getItem(`viber.${key}`);
        if (legacy != null) {
          s.setItem(`kaekey.${key}`, legacy);
          s.removeItem(`viber.${key}`);
        }
        return legacy;
      } catch {
        return null;
      }
    },
    set(key: string, value: string | null) {
      try {
        const s = resolve();
        if (!s) return;
        if (value == null) s.removeItem(`kaekey.${key}`);
        else s.setItem(`kaekey.${key}`, value);
        s.removeItem(`viber.${key}`);
      } catch {
        // Storage blocked or unavailable
      }
    },
  };
}

export const prefsStore: PrefsStore = createPrefsStore();

export function readAppearancePrefs(store: PrefsStore): AppearancePrefs {
  try {
    const raw = store.get("appearance");
    const parsed = raw ? JSON.parse(raw) : null;
    if (!parsed || typeof parsed !== "object") return { ...DEFAULT_APPEARANCE };
    const legacyGrad = parsed.accentMode === undefined && parsed.gradients === true;
    return {
      accentMode: legacyGrad ? "gradient" : normalizeAccentMode(parsed.accentMode),
      accentId: parsed.accentId ?? DEFAULT_APPEARANCE.accentId,
      customAccent: normalizeHex(parsed.customAccent, DEFAULT_APPEARANCE.customAccent),
      gradientId: normalizeGradientId(parsed.gradientId),
      customGradientFrom: normalizeHex(parsed.customGradientFrom, DEFAULT_APPEARANCE.customGradientFrom),
      customGradientTo: normalizeHex(parsed.customGradientTo, DEFAULT_APPEARANCE.customGradientTo),
      customGradientAngle: normalizeGradientAngle(parsed.customGradientAngle),
      surfaceId: parsed.surfaceId ?? DEFAULT_APPEARANCE.surfaceId,
      customBg: normalizeHex(parsed.customBg, DEFAULT_APPEARANCE.customBg),
      corners: normalizeCornerStyle(parsed.corners),
    };
  } catch {
    return { ...DEFAULT_APPEARANCE };
  }
}

export function mergeAppearancePrefs(current: AppearancePrefs, patch: Partial<AppearancePrefs>): AppearancePrefs {
  return {
    ...current,
    ...patch,
    accentMode: normalizeAccentMode(patch.accentMode ?? current.accentMode),
    customAccent: normalizeHex(patch.customAccent ?? current.customAccent, DEFAULT_APPEARANCE.customAccent),
    gradientId: normalizeGradientId(patch.gradientId ?? current.gradientId),
    customGradientFrom: normalizeHex(patch.customGradientFrom ?? current.customGradientFrom, DEFAULT_APPEARANCE.customGradientFrom),
    customGradientTo: normalizeHex(patch.customGradientTo ?? current.customGradientTo, DEFAULT_APPEARANCE.customGradientTo),
    customGradientAngle: normalizeGradientAngle(patch.customGradientAngle ?? current.customGradientAngle),
    customBg: normalizeHex(patch.customBg ?? current.customBg, DEFAULT_APPEARANCE.customBg),
    corners: normalizeCornerStyle(patch.corners ?? current.corners),
  };
}

export function readSwitchView(store: PrefsStore): SwitchViewMode {
  return normalizeSwitchView(store.get("switchView"));
}

export function writeSwitchView(store: PrefsStore, mode: SwitchViewMode): void {
  store.set("switchView", mode === "caps-off" ? null : mode);
}

export function readCustomSwitches(store: PrefsStore): CatalogSwitch[] {
  try {
    const raw = store.get("customSwitches");
    const parsed = raw ? JSON.parse(raw) : [];
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

export function writeCustomSwitches(store: PrefsStore, switches: readonly CatalogSwitch[]): void {
  store.set("customSwitches", switches.length ? JSON.stringify(switches) : null);
}

export function readPcbThickness(store: PrefsStore, defId: string | null | undefined): number {
  if (!defId) return STANDARD_PCB_MM;
  const raw = store.get(`pcbDepth.${defId}`);
  const parsed = raw != null ? parseFloat(raw) : NaN;
  return Number.isFinite(parsed) ? clampPcbThickness(parsed) : STANDARD_PCB_MM;
}

export function writePcbThickness(store: PrefsStore, defId: string | null | undefined, mm: number): number {
  const next = clampPcbThickness(mm);
  if (defId) {
    store.set(`pcbDepth.${defId}`, Math.abs(next - STANDARD_PCB_MM) < 1e-6 ? null : next.toFixed(2));
  }
  return next;
}

export function readLocalProfileNames(store: PrefsStore, defId: string | null | undefined): Record<number, string> {
  if (!defId) return {};
  try {
    const raw = store.get(`profileNames.${defId}`);
    const parsed = raw ? JSON.parse(raw) : {};
    return parsed && typeof parsed === "object" ? parsed : {};
  } catch {
    return {};
  }
}

export function writeLocalProfileName(
  store: PrefsStore,
  defId: string,
  index: number,
  name: string,
): string {
  const trimmed = name.trim();
  const map = readLocalProfileNames(store, defId);
  if (trimmed) map[index] = trimmed;
  else delete map[index];
  store.set(`profileNames.${defId}`, Object.keys(map).length ? JSON.stringify(map) : null);
  return trimmed;
}

export function switchLabelsStorageKey(defId: string, switchesGlobal: boolean, profile: number): string {
  return switchesGlobal ? `switchLabels.${defId}` : `switchLabels.${defId}.p${profile}`;
}

export function readSwitchLabels(
  store: PrefsStore,
  defId: string | null | undefined,
  switchesGlobal: boolean,
  profile: number,
): Record<string, string> {
  if (!defId) return {};
  try {
    const globalKey = `switchLabels.${defId}`;
    const profileKey = `switchLabels.${defId}.p${profile}`;
    const raw = switchesGlobal
      ? (store.get(globalKey) ?? store.get(profileKey) ?? store.get(`switchLabels.${defId}.p0`))
      : (store.get(profileKey) ?? store.get(globalKey));
    const parsed = raw ? JSON.parse(raw) : {};
    return parsed && typeof parsed === "object" ? parsed : {};
  } catch {
    return {};
  }
}

export function writeSwitchLabels(
  store: PrefsStore,
  defId: string,
  switchesGlobal: boolean,
  labels: Record<string, string>,
  profile: number,
): void {
  store.set(switchLabelsStorageKey(defId, switchesGlobal, profile), JSON.stringify(labels));
}

/** Removes all persisted per-key label references to a deleted custom switch across onboard profiles. */
export function purgeCustomSwitchLabels(
  store: PrefsStore,
  defId: string,
  switchId: string,
  profileCount: number,
): void {
  const count = Math.max(profileCount, 8);
  for (let i = 0; i < count; i++) {
    const key = `switchLabels.${defId}.p${i}`;
    const raw = store.get(key);
    if (!raw) continue;
    try {
      const parsed = JSON.parse(raw) as Record<string, string>;
      const next = Object.fromEntries(Object.entries(parsed).filter(([, v]) => v !== switchId));
      if (Object.keys(next).length !== Object.keys(parsed).length) store.set(key, JSON.stringify(next));
    } catch {
      // Ignore corrupt entry
    }
  }
  const legacyKey = `switchLabels.${defId}`;
  const legacyRaw = store.get(legacyKey);
  if (legacyRaw) {
    try {
      const parsed = JSON.parse(legacyRaw) as Record<string, string>;
      const next = Object.fromEntries(Object.entries(parsed).filter(([, v]) => v !== switchId));
      if (Object.keys(next).length !== Object.keys(parsed).length) {
        store.set(legacyKey, Object.keys(next).length ? JSON.stringify(next) : null);
      }
    } catch {
      // Ignore corrupt entry
    }
  }
}
