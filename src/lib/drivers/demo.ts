// Simulated keyboard so the UI can be built and tested without hardware.
// Works with any keyboard definition. Nothing is saved; reloading resets it.

import type {
  AdvancedKey, DeviceSettings, KeyboardDefinition, KeyDef, KeyMap, KeySettings, LightingSettings, ProfileInfo, Rgb,
} from "../types";
import { Driver, type Feature, type RapidTriggerChange } from "./base";

export class DemoDriver extends Driver {
  static readonly id = "demo";
  static readonly label = "Demo";
  readonly capabilities: ReadonlySet<Feature> = new Set<Feature>(["actuation", "rapid_trigger", "telemetry", "rgb_live",
    "rgb_effects", "profiles", "remap", "advanced_keys", "polling_rate", "os_mode", "low_latency"]);
  readonly layers = 4;
  readonly keycodeSet: string;

  private lighting: LightingSettings = {
    on: true, effect: 3, brightness: 3, speed: 2, direction: false, sleepMinutes: 5, staticColor: 0, effectColor: 0,
    superResponse: false,
    colors: [[255, 0, 0], [0, 255, 0], [255, 200, 0], [0, 0, 255], [160, 0, 255], [0, 200, 255], [255, 255, 255]],
  };
  private keyColors: KeyMap<Rgb> = {};
  private profiles: ProfileInfo = { active: 0, names: ["", "", "", ""] };
  private keymaps: KeyMap<number>[];
  private advanced = new Map<string, AdvancedKey>();
  private device: DeviceSettings = { pollingRate: 1000, pollingRates: [8000, 4000, 2000, 1000, 500, 250, 125], osMode: "win", winLock: false };

  private settings: KeyMap<KeySettings>;
  private colors: KeyMap<Rgb> = {};
  private readonly t0 = performance.now();

  constructor(definition: KeyboardDefinition) {
    super(definition);
    this.keycodeSet = definition.driver || "aula";
    const transparent = definition.driver === "epomaker" ? 0 : 1;
    const actuation = Math.min(1.6, definition.travel.max / 2);
    this.settings = Object.fromEntries(
      this.keyIds.map((id) => [id, { actuation, rt: false, rtPress: 0.4, rtRelease: 0.4 }]),
    );
    const own = (k: KeyDef) => (typeof k.code === "number" ? k.code : 0);
    const keys = definition.layout.flat();
    this.keymaps = [0, 1, 2, 3].map((layer) => Object.fromEntries(keys.map((k) => [k.id, layer ? transparent : own(k)])));
  }

  info() { return { Mode: "Demo", Note: "Simulated keyboard. Changes are not saved." }; }

  async getKeySettings() { return structuredClone(this.settings); }

  async setActuation(keyIds: string[], mm: number) {
    for (const id of keyIds) this.settings[id].actuation = mm;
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
      staticEffect: 0, customEffect: 5, maxBrightness: 4, maxSpeed: 4, sleepOptions: [0, 1, 2, 5, 10, 30, 60] };
  }
  async setLighting(change: Partial<LightingSettings>) { Object.assign(this.lighting, structuredClone(change)); }
  async getKeyColors() {
    return Object.fromEntries(this.keyIds.map((id) => [id, this.keyColors[id] ?? [0, 0, 0]])) as KeyMap<Rgb>;
  }
  async setKeyColors(colors: KeyMap<Rgb>) { Object.assign(this.keyColors, structuredClone(colors)); }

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

  async getDeviceSettings() { return structuredClone(this.device); }
  async setDeviceSettings(change: DeviceSettings) { Object.assign(this.device, change); }
}
