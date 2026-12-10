// Simulated keyboard so the UI can be built and tested without hardware.
// Works with any keyboard definition. Nothing is saved; reloading resets it.

import { MACRO_TOTAL_BYTES, MAX_MACRO_SLOTS, measureEpomakerMacroBytes } from "../epomaker-macro";
import type {
  AdvancedKey, DeadzoneChange, DeviceSettings, EffectDirectionControl, KeyboardDefinition, KeyDef, KeyMap, KeySettings,
  LightingSettings, MacroEvent, MacroInfo, MacroSlot, ProfileInfo, Rgb, SideLightingInfo, SideLightingSettings, SwitchOption,
} from "../types";
import { Driver, type Feature, type RapidTriggerChange } from "./base";
import { AULA_DEMO_SWITCH_IDS, aulaSwitchOptions } from "./aula/switches";
import { EPOMAKER_SWITCH_TYPES } from "./epomaker";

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
  readonly capabilities: ReadonlySet<Feature>;
  readonly layers = 4;
  readonly keycodeSet: string;
  override readonly switchTypes: readonly SwitchOption[];
  override readonly switchesGlobal: boolean;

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
    const isEpomaker = definition.driver === "epomaker";
    const isAula = definition.driver === "aula";
    const caps: Feature[] = ["actuation", "rapid_trigger", "continuous_rt", "deadzones", "telemetry", "rgb_live",
      "rgb_effects", "profiles", "remap", "advanced_keys", "macros", "polling_rate", "os_mode", "low_latency"];
    if (definition.driverOptions?.sideLight) caps.push("rgb_side");
    this.capabilities = new Set(caps);
    this.keycodeSet = definition.driver || "aula";
    this.switchTypes = definition.switchTypes?.length
      ? definition.switchTypes
      : isAula
        ? aulaSwitchOptions([...AULA_DEMO_SWITCH_IDS])
        : EPOMAKER_SWITCH_TYPES;
    this.switchesGlobal = isEpomaker;
    this.device = isEpomaker
      ? {
          pollingRate: 1000,
          pollingRates: [8000, 4000, 2000, 1000, 500, 250, 125],
          osMode: "win",
          autoOs: false,
          fnIndex: 0,
          debounce: 3,
          antiGhosting: true,
          rtStability: 1,
          wasdSwap: false,
          switchType: 0,
          sleepTimers: { btSleepMin: 5, rf24SleepMin: 5, btDeepSleepMin: 30, rf24DeepSleepMin: 30 },
        }
      : { pollingRate: 1000, pollingRates: [8000, 4000, 2000, 1000, 500, 250, 125], osMode: "win", winLock: false };
    const transparent = isEpomaker ? 0 : 1;
    const actuation = Math.min(1.6, definition.travel.max / 2);
    this.settings = Object.fromEntries(
      this.keyIds.map((id) => [id, {
        actuation,
        release: actuation,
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
    this.keymaps = [0, 1, 2, 3].map((layer) => Object.fromEntries(keys.map((k) => [k.id, layer ? transparent : own(k)])));
    this.macros = Array.from({ length: MAX_MACRO_SLOTS }, (_, slot) => ({
      slot,
      repeat: 1,
      events: [],
      bytesUsed: 0,
    }));
  }

  info() { return { Mode: "Demo", Note: "Simulated keyboard. Changes are not saved." }; }

  async getKeySettings() { return structuredClone(this.settings); }

  async setActuation(keyIds: string[], mm: number) {
    for (const id of keyIds) {
      this.settings[id].actuation = mm;
      this.settings[id].release = mm;
    }
  }

  async setDeadzones(keyIds: string[], { top, bottom, release }: DeadzoneChange) {
    for (const id of keyIds) {
      const s = this.settings[id];
      if (top != null) s.topDeadzone = top;
      if (bottom != null) s.bottomDeadzone = bottom;
      if (release != null) s.release = release;
    }
  }

  async setSwitchType(keyIds: string[], switchId: number) {
    for (const id of keyIds) this.settings[id].switchType = switchId;
  }

  async setRapidTrigger(keyIds: string[], { enabled, press, release }: RapidTriggerChange) {
    for (const id of keyIds) {
      const s = this.settings[id];
      s.rt = enabled;
      if (press != null) s.rtPress = press;
      if (release != null) s.rtRelease = release;
    }
  }

  /** A pretend typist: a few keys pressed in sequence, each press lasting ~0.4 s. */
  async telemetry() {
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

  async getLighting() {
    return { settings: structuredClone(this.lighting), effects: ["Static", "Wave", "Breathing", "Ripple", "Rainbow", "Custom (per-key)"],
      staticEffect: 0, customEffect: 5, customSlots: this.definition.driver === "epomaker" ? 5 : 1,
      maxBrightness: 4, maxSpeed: 4, sleepOptions: [0, 1, 2, 5, 10, 30, 60],
      effectDirections: DEMO_DIRECTIONS };
  }
  async setLighting(change: Partial<LightingSettings>) {
    Object.assign(this.lighting, structuredClone(change));
    if (this.lighting.effect === 5) {
      if (change.option != null) this.lastCustomSlot = Math.max(0, Math.min(4, Math.round(change.option)));
      this.lighting.option = this.lastCustomSlot;
    } else if (change.option != null) {
      this.lighting.direction = change.option === 1;
    } else if (change.direction != null) {
      this.lighting.option = change.direction ? 1 : 0;
    }
  }
  async getKeyColors(slot = 0) {
    const idx = Math.max(0, Math.min(4, Math.round(slot)));
    const map = this.keyColorSlots[idx];
    return Object.fromEntries(this.keyIds.map((id) => [id, map[id] ?? [0, 0, 0]])) as KeyMap<Rgb>;
  }
  async setKeyColors(colors: KeyMap<Rgb>, slot = 0) {
    const idx = Math.max(0, Math.min(4, Math.round(slot)));
    Object.assign(this.keyColorSlots[idx], structuredClone(colors));
  }

  async getSideLighting(): Promise<SideLightingInfo> {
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
    Object.assign(this.sideLighting, structuredClone(change));
  }

  async getProfiles() { return structuredClone(this.profiles); }
  async setActiveProfile(i: number) { this.profiles.active = i; }
  async renameProfile(i: number, name: string) { this.profiles.names[i] = name; }

  async getKeymap(layer: number) { return { ...this.keymaps[layer] }; }
  async setKeymap(layer: number, changes: KeyMap<number>) { Object.assign(this.keymaps[layer], changes); }

  async getAdvancedKeys() { return structuredClone([...this.advanced.values()]); }
  async setAdvancedKey(item: AdvancedKey) {
    await this.clearAdvancedKey(item.key);
    if ("other" in item) await this.clearAdvancedKey(item.other);
    this.advanced.set(item.key, structuredClone(item));
  }
  async clearAdvancedKey(id: string) {
    for (const [k, a] of this.advanced) if (k === id || ("other" in a && a.other === id)) this.advanced.delete(k);
  }

  async getMacros(): Promise<MacroInfo> {
    return { count: MAX_MACRO_SLOTS, maxBytes: MACRO_TOTAL_BYTES, slots: structuredClone(this.macros) };
  }
  async setMacro(slot: number, events: MacroEvent[], repeat = 1) {
    if (!(slot >= 0 && slot < MAX_MACRO_SLOTS)) throw new Error("macro slot out of range");
    const bytesUsed = measureEpomakerMacroBytes(events);
    if (bytesUsed > MACRO_TOTAL_BYTES) throw new Error(`Macro exceeds ${MACRO_TOTAL_BYTES}-byte limit`);
    this.macros[slot] = { slot, repeat, events: structuredClone(events), bytesUsed };
  }
  async clearMacro(slot: number) {
    if (!(slot >= 0 && slot < MAX_MACRO_SLOTS)) throw new Error("macro slot out of range");
    this.macros[slot] = { slot, repeat: 1, events: [], bytesUsed: 0 };
  }

  async getDeviceSettings() { return structuredClone(this.device); }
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
