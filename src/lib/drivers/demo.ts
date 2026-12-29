// Simulated keyboard so the UI can be built and tested without hardware.
// Works with any keyboard definition. Nothing is saved; reloading resets it.

import { validateAdvancedKey } from "./advanced-key.ts";
import type {
  AdvancedKey, DeadzoneChange, DeviceSettings, EffectDirectionControl, KeyboardDefinition, KeyDef, KeyMap, KeySettings,
  LightingSettings, MacroEvent, MacroInfo, MacroSlot, ProfileInfo, Rgb, SideLightingInfo, SideLightingSettings, SwitchOption,
} from "../types.ts";
import {
  DEFAULT_ADVANCED_KEY_CONSTRAINTS,
  Driver,
  FeatureNotImplemented,
  makeAbortError,
  type AdvancedKeyConstraints,
  type Feature,
  type KeycodeCodec,
  type MacroCodec,
  type RapidTriggerChange,
} from "./base.ts";
import { DEMO_FALLBACK_MACRO_CODEC, getFamilyMeta, type DriverFamilyMeta } from "./families.ts";
import { checkedIndex, checkedMm } from "./shared.ts";

const DEMO_DIRECTIONS: Record<number, EffectDirectionControl> = {
  1: {
    kind: "angle",
    angles: [
      { value: 0, angle: 0, label: "Left → Right" },
      { value: 2, angle: 90, label: "Top → Bottom" },
      { value: 1, angle: 180, label: "Right → Left" },
      { value: 3, angle: 270, label: "Bottom → Top" },
    ],
  },
  4: {
    kind: "angle",
    angles: [
      { value: 0, angle: 0, label: "Left → Right" },
      { value: 1, angle: 180, label: "Right → Left" },
    ],
  },
};

export class DemoDriver extends Driver {
  static readonly id = "demo";
  static readonly label = "Demo";
  override readonly layers: number;
  override readonly profileLayers: number | null;
  override readonly keycodeSet: string | null;
  override readonly keycodeCodec: KeycodeCodec | null;
  override readonly macroCodec: MacroCodec | null;
  override readonly canRenameProfiles: boolean;
  override readonly advancedKeyTypes: ReadonlySet<import("../types.ts").AdvancedKeyType> | null;
  override readonly advancedKeyCode: ((code: number) => boolean) | null;
  override readonly advancedKeyConstraints: AdvancedKeyConstraints;
  override readonly switchTypes: readonly SwitchOption[];
  override readonly switchesGlobal: boolean;
  override readonly releasePoint: boolean;
  private readonly familyMeta: DriverFamilyMeta | null;

  private lighting: LightingSettings = {
    on: true, effect: 1, brightness: 3, speed: 2, direction: false, option: 0, sleepMinutes: 5, staticColor: 0, effectColor: 0,
    superResponse: false,
    colors: [[255, 0, 0], [0, 255, 0], [255, 200, 0], [0, 0, 255], [160, 0, 255], [0, 200, 255], [255, 255, 255]],
  };
  private sideLighting: SideLightingSettings = {
    on: true, effect: 3, brightness: 4, speed: 2, rainbow: true, color: [139, 108, 255],
  };
  private keyColorSlots: KeyMap<Rgb>[] = Array.from({ length: 5 }, () => ({}));
  private lastCustomSlot = 0;
  private profiles: ProfileInfo = { active: 0, names: ["", "", "", ""] };
  private keymaps: KeyMap<number>[];
  private advanced = new Map<string, AdvancedKey>();
  private macros: MacroSlot[];
  private device: DeviceSettings;

  private settings: KeyMap<KeySettings>;
  private colors: KeyMap<Rgb> = {};
  private readonly t0 = performance.now();

  constructor(definition: KeyboardDefinition) {
    super(definition);
    const meta = getFamilyMeta(definition.driver);
    this.familyMeta = meta;
    this.layers = meta ? meta.layers : 4;
    this.keycodeSet = meta ? meta.keycodeSet : (definition.driver || "aula");
    const hasCatalog = this.keycodeSet != null;
    const hasRemap = this.layers > 0 && hasCatalog;
    const caps: Feature[] = ["actuation", "rapid_trigger", "continuous_rt", "deadzones", "telemetry", "rgb_live",
      "rgb_effects", "profiles", "polling_rate", "os_mode", "low_latency"];
    if (hasRemap) caps.push("remap");
    if (hasCatalog) caps.push("advanced_keys", "macros");
    if (definition.driverOptions?.sideLight) caps.push("rgb_side");
    this.setCapabilities(caps);
    this.keycodeCodec = meta?.keycodeCodec ?? null;
    this.macroCodec = hasCatalog ? (meta?.macroCodec ?? DEMO_FALLBACK_MACRO_CODEC) : null;
    this.profileLayers = meta?.profileLayers ?? null;
    this.canRenameProfiles = meta?.canRenameProfiles ?? true;
    this.advancedKeyTypes = meta?.advancedKeyTypes ?? null;
    this.advancedKeyCode = meta?.advancedKeyCode ?? null;
    this.advancedKeyConstraints = meta?.advancedKeyConstraints ?? DEFAULT_ADVANCED_KEY_CONSTRAINTS;
    this.switchTypes = definition.switchTypes?.length
      ? definition.switchTypes
      : (meta?.demoSwitchTypes.length ? meta.demoSwitchTypes : meta?.defaultSwitchTypes ?? []);
    this.switchesGlobal = meta?.switchesGlobal ?? false;
    this.releasePoint = meta?.releasePoint ?? true;
    this.device = structuredClone(meta?.demoDeviceSettings ?? {
      pollingRate: 1000,
      pollingRates: [8000, 4000, 2000, 1000, 500, 250, 125],
      osMode: "win",
      winLock: false,
    });
    const transparent = meta?.transparentKeycode ?? 1;
    const actuation = Math.min(1.6, definition.travel.max / 2);
    this.settings = Object.fromEntries(
      this.keyIds.map((id) => [id, {
        actuation,
        ...(this.releasePoint ? { release: actuation } : {}),
        rt: false,
        rtPress: 0.4,
        rtRelease: 0.4,
        topDeadzone: 0.1,
        bottomDeadzone: 0.1,
        ...(this.switchTypes.length > 0 ? { switchType: 0 } : {}),
      }]),
    );
    const own = (k: KeyDef) => (typeof k.code === "number" ? k.code : 0);
    const keys = definition.layout.flat();
    this.keymaps = Array.from({ length: this.layers }, (_, layer) =>
      Object.fromEntries(keys.map((k) => [k.id, layer ? transparent : own(k)])),
    );
    this.macros = this.macroCodec
      ? Array.from({ length: this.macroCodec.maxSlots }, (_, slot) => ({
          slot,
          repeat: 1,
          events: [],
          bytesUsed: 0,
        }))
      : [];
  }

  info() { return { Mode: "Demo", Note: "Simulated keyboard. Changes are not saved." }; }

  override async close() {
    this.colors = {};
  }

  private checkAborted(signal?: AbortSignal) {
    if (signal?.aborted) throw makeAbortError();
  }

  private checkedKeys(keyIds: string[]): string[] {
    for (const id of keyIds) {
      if (!(id in this.settings)) throw new Error(`unknown key "${id}"`);
    }
    return [...new Set(keyIds)];
  }

  async getKeySettings(signal?: AbortSignal) {
    this.checkAborted(signal);
    return structuredClone(this.settings);
  }

  async setActuation(keyIds: string[], mm: number) {
    const { min, max } = this.definition.travel;
    const val = checkedMm(mm, min, max, "actuation");
    for (const id of this.checkedKeys(keyIds)) {
      this.settings[id].actuation = val;
      if (this.releasePoint) this.settings[id].release = val;
    }
  }

  async setDeadzones(keyIds: string[], { top, bottom, release }: DeadzoneChange) {
    if (release != null && !this.releasePoint) {
      throw new Error("this keyboard has no independent release point");
    }
    const { min, max } = this.definition.travel;
    const topVal = top != null ? checkedMm(top, 0, 1, "top dead zone") : null;
    const bottomVal = bottom != null ? checkedMm(bottom, 0, 1, "bottom dead zone") : null;
    const releaseVal = release != null ? checkedMm(release, min, max, "release point") : null;
    for (const id of this.checkedKeys(keyIds)) {
      const s = this.settings[id];
      if (topVal != null) s.topDeadzone = topVal;
      if (bottomVal != null) s.bottomDeadzone = bottomVal;
      if (releaseVal != null) s.release = releaseVal;
    }
  }

  async setSwitchType(keyIds: string[], switchId: number) {
    if (this.switchTypes.length === 0) {
      throw new Error("this keyboard has no switch presets");
    }
    const idx = checkedIndex(switchId, this.switchTypes.length, "switch");
    for (const id of this.checkedKeys(keyIds)) this.settings[id].switchType = idx;
  }

  async setRapidTrigger(keyIds: string[], { enabled, press, release }: RapidTriggerChange) {
    const { rtMin, rtMax } = this.definition.travel;
    const pressVal = press != null ? checkedMm(press, rtMin, rtMax, "rapid trigger press") : null;
    const releaseVal = release != null ? checkedMm(release, rtMin, rtMax, "rapid trigger release") : null;
    for (const id of this.checkedKeys(keyIds)) {
      const s = this.settings[id];
      s.rt = enabled;
      if (pressVal != null) s.rtPress = pressVal;
      if (releaseVal != null) s.rtRelease = releaseVal;
    }
  }

  /** A pretend typist: a few keys pressed in sequence, each press lasting ~0.4 s. */
  async telemetry(signal?: AbortSignal) {
    this.checkAborted(signal);
    const t = (performance.now() - this.t0) / 1000;
    const max = this.definition.travel.max;
    const n = this.keyIds.length;
    const out: KeyMap<number> = Object.fromEntries(this.keyIds.map((id) => [id, 0]));
    for (let j = 0; j < 3; j++) {
      const phase = (t * 2.2 + j * 0.37) % n;
      const idx = Math.floor(phase);
      const depth = Math.sin(Math.PI * (phase - idx)) ** 2;
      out[this.keyIds[(idx * 7 + j * 11) % n]] = +(max * depth).toFixed(3);
    }
    return out;
  }

  async rgbLiveSet(colors: KeyMap<Rgb>) { Object.assign(this.colors, colors); }
  async rgbLiveRelease() { this.colors = {}; }

  async getLighting(signal?: AbortSignal) {
    this.checkAborted(signal);
    return { settings: structuredClone(this.lighting), effects: ["Static", "Wave", "Breathing", "Ripple", "Rainbow", "Custom (per-key)"],
      staticEffect: 0, customEffect: 5, customSlots: this.familyMeta?.demoCustomSlots ?? 1,
      maxBrightness: 4, maxSpeed: 4, sleepOptions: [0, 1, 2, 5, 10, 30, 60],
      effectDirections: DEMO_DIRECTIONS };
  }
  async setLighting(change: Partial<LightingSettings>) {
    const { colors, ...settings } = structuredClone(change);
    if (colors) {
      if (colors.length > this.lighting.colors.length) throw new Error("too many lighting palette colors");
      // Like a fixed-size hardware palette, a short update only edits the supplied slots.
      this.lighting.colors.splice(0, colors.length, ...colors);
    }
    Object.assign(this.lighting, settings);
    if (this.lighting.effect === 5) {
      if (change.option != null) this.lastCustomSlot = Math.max(0, Math.min(4, Math.round(change.option)));
      this.lighting.option = this.lastCustomSlot;
    } else if (change.option != null) {
      this.lighting.direction = change.option === 1;
    } else if (change.direction != null) {
      this.lighting.option = change.direction ? 1 : 0;
    }
  }
  async getKeyColors(slot = 0, signal?: AbortSignal) {
    this.checkAborted(signal);
    const idx = Math.max(0, Math.min(4, Math.round(slot)));
    const map = this.keyColorSlots[idx];
    return Object.fromEntries(this.keyIds.map((id) => [id, map[id] ?? [0, 0, 0]])) as KeyMap<Rgb>;
  }
  async setKeyColors(colors: KeyMap<Rgb>, slot = 0) {
    const idx = Math.max(0, Math.min(4, Math.round(slot)));
    Object.assign(this.keyColorSlots[idx], structuredClone(colors));
  }

  async getSideLighting(signal?: AbortSignal): Promise<SideLightingInfo> {
    if (!this.has("rgb_side")) throw new FeatureNotImplemented("rgb_side");
    this.checkAborted(signal);
    return {
      settings: structuredClone(this.sideLighting),
      effects: ["Static", "Breath", "Neon", "Wave", "Snake"],
      staticEffect: 0,
      alwaysRainbow: [2],
      minBrightness: 1,
      maxBrightness: 4,
      maxSpeed: 3,
    };
  }
  async setSideLighting(change: Partial<SideLightingSettings>) {
    if (!this.has("rgb_side")) throw new FeatureNotImplemented("rgb_side");
    Object.assign(this.sideLighting, structuredClone(change));
  }

  async getProfiles(signal?: AbortSignal) {
    this.checkAborted(signal);
    return structuredClone(this.profiles);
  }
  async setActiveProfile(i: number) { this.profiles.active = i; }
  async renameProfile(i: number, name: string) { this.profiles.names[i] = name; }

  private checkedLayer(layer: number): number {
    if (!this.has("remap")) throw new FeatureNotImplemented("remap");
    return checkedIndex(layer, this.layers, "layer");
  }

  async getKeymap(layer: number, signal?: AbortSignal) {
    this.checkAborted(signal);
    const idx = this.checkedLayer(layer);
    return { ...this.keymaps[idx] };
  }
  async setKeymap(layer: number, changes: KeyMap<number>) {
    const idx = this.checkedLayer(layer);
    const ids = this.checkedKeys(Object.keys(changes));
    for (const id of ids) this.keymaps[idx][id] = changes[id];
  }

  async getAdvancedKeys(signal?: AbortSignal) {
    if (!this.has("advanced_keys")) throw new FeatureNotImplemented("advanced_keys");
    this.checkAborted(signal);
    return structuredClone([...this.advanced.values()]);
  }
  async setAdvancedKey(item: AdvancedKey) {
    if (!this.has("advanced_keys")) throw new FeatureNotImplemented("advanced_keys");
    validateAdvancedKey(this, item);
    this.checkedKeys("other" in item ? [item.key, item.other] : [item.key]);
    await this.clearAdvancedKey(item.key);
    if ("other" in item) await this.clearAdvancedKey(item.other);
    this.advanced.set(item.key, structuredClone(item));
  }
  async clearAdvancedKey(id: string) {
    if (!this.has("advanced_keys")) throw new FeatureNotImplemented("advanced_keys");
    this.checkedKeys([id]);
    for (const [k, a] of this.advanced) if (k === id || ("other" in a && a.other === id)) this.advanced.delete(k);
  }

  async getMacros(signal?: AbortSignal): Promise<MacroInfo> {
    if (!this.has("macros") || !this.macroCodec) throw new FeatureNotImplemented("macros");
    this.checkAborted(signal);
    return { count: this.macroCodec.maxSlots, maxBytes: this.macroCodec.maxBytes, slots: structuredClone(this.macros) };
  }
  async setMacro(slot: number, events: MacroEvent[], repeat = 1) {
    if (!this.has("macros") || !this.macroCodec) throw new FeatureNotImplemented("macros");
    const idx = checkedIndex(slot, this.macroCodec.maxSlots, "macro slot");
    const bytesUsed = this.macroCodec.measureBytes(events);
    if (bytesUsed > this.macroCodec.maxBytes) throw new Error(`Macro exceeds ${this.macroCodec.maxBytes}-byte limit`);
    this.macros[idx] = { slot: idx, repeat, events: structuredClone(events), bytesUsed };
  }
  async clearMacro(slot: number) {
    if (!this.has("macros") || !this.macroCodec) throw new FeatureNotImplemented("macros");
    const idx = checkedIndex(slot, this.macroCodec.maxSlots, "macro slot");
    this.macros[idx] = { slot: idx, repeat: 1, events: [], bytesUsed: 0 };
  }

  async getDeviceSettings(signal?: AbortSignal) {
    this.checkAborted(signal);
    return structuredClone(this.device);
  }
  async setDeviceSettings(change: DeviceSettings) {
    const { sleepTimers, ...rest } = change;
    Object.assign(this.device, rest);
    if (sleepTimers) {
      this.device.sleepTimers = {
        ...(this.device.sleepTimers ?? { btSleepMin: 5, rf24SleepMin: 5, btDeepSleepMin: 30, rf24DeepSleepMin: 30 }),
        ...sleepTimers,
      };
    }
    if (change.switchType !== undefined) {
      for (const id of this.keyIds) this.settings[id].switchType = change.switchType;
    }
  }
}
