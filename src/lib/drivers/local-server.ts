// Driver that uses the local Python backend (Viber drivers server) and its hidraw drivers.
//
// Handy for prototyping: new protocol features can be tried in Python first and used
// from this UI right away, then ported to the WebAssembly core for the WebHID path.
// The server only answers pages on localhost.

import type {
  AdvancedKey, AdvancedKeyType, DeviceSettings, KeyboardDefinition, KeyMap, KeySettings, LightingInfo, LightingSettings, ProfileInfo, Rgb,
} from "../types.ts";
import { Driver, FEATURES, FeatureNotImplemented, type Feature, type RapidTriggerChange } from "./base.ts";
import { EPOMAKER_ADVANCED_KEY_TYPES } from "./epomaker.ts";

export interface ServerDevice {
  id: string;
  keyboard: string;
  name: string;
  driver: string;
  target: string | null;
  demo: boolean;
}

interface ServerState {
  connected: boolean;
  capabilities?: string[];
  info?: Record<string, unknown>;
}

const isFeature = (f: string): f is Feature => f in FEATURES;

/** Calls the server's JSON API. `base` ends with "/" (e.g. "./api/"). */
export async function api<T>(base: string, method: "GET" | "POST", path: string, body?: unknown): Promise<T> {
  let res: Response;
  try {
    // Every POST carries JSON (the server rejects anything else, which blocks cross-site form posts).
    res = await fetch(base + path, method === "GET" ? undefined : {
      method, headers: { "Content-Type": "application/json" }, body: JSON.stringify(body ?? {}),
    });
  } catch {
    throw new Error("the local server isn't running (start it with: npm run server)");
  }
  const data = await res.json().catch(() => ({}));
  if (res.status === 501 && isFeature(data.feature)) throw new FeatureNotImplemented(data.feature);
  if (!res.ok) throw new Error(data.error ?? `local server error ${res.status}`);
  return data as T;
}

/** Real keyboards the server can see (its demo entries are skipped; the UI has its own). */
export async function serverDevices(base: string): Promise<ServerDevice[]> {
  return (await api<ServerDevice[]>(base, "GET", "devices")).filter((d) => !d.demo);
}

// The server speaks snake_case; the UI uses camelCase.
const camel = (k: string) => k.replace(/_([a-z])/g, (_, c: string) => c.toUpperCase());
const snake = (k: string) => k.replace(/[A-Z]/g, (c) => `_${c.toLowerCase()}`);
const mapKeys = (o: object, f: (k: string) => string) => Object.fromEntries(Object.entries(o).map(([k, v]) => [f(k), v]));

/** Server advanced keys use depth_um / depths_um / hold_ms; the UI uses mm and holdMs. */
function advFromServer(a: Record<string, unknown>): AdvancedKey {
  const o = mapKeys(a, camel) as Record<string, unknown>;
  if (typeof o.depthUm === "number") { o.depth = o.depthUm / 1000; delete o.depthUm; }
  if (Array.isArray(o.depthsUm)) { o.depths = (o.depthsUm as number[]).map((d) => d / 1000); delete o.depthsUm; }
  return o as unknown as AdvancedKey;
}
function advToServer(a: AdvancedKey): Record<string, unknown> {
  const o: Record<string, unknown> = { ...a };
  if ("depth" in a) { o.depthUm = Math.round(a.depth * 1000); delete o.depth; }
  if ("depths" in a) { o.depthsUm = a.depths.map((d) => Math.round(d * 1000)); delete o.depths; }
  if (a.type === "toggle") o.longPress = a.holdMs > 0;
  return mapKeys(o, snake);
}

export class LocalServerDriver extends Driver {
  static readonly id = "local-server";
  static readonly label = "Local server";
  capabilities: ReadonlySet<Feature> = new Set<Feature>();
  layers = 0;
  keycodeSet: string | null = null;
  override canRenameProfiles = true;
  override advancedKeyTypes: ReadonlySet<AdvancedKeyType> | null = null;

  private readonly base: string;
  private readonly deviceId: string;
  private facts: Record<string, string> = {};

  constructor(definition: KeyboardDefinition, deviceId: string, base: string) {
    super(definition);
    this.deviceId = deviceId;
    this.base = base;
    if (definition.driver === "epomaker") {
      this.canRenameProfiles = false;
      this.advancedKeyTypes = EPOMAKER_ADVANCED_KEY_TYPES;
    }
  }

  async open() {
    const s = await api<ServerState>(this.base, "POST", "connect", { device: this.deviceId });
    this.capabilities = new Set((s.capabilities ?? []).filter(isFeature));
    if (this.has("remap")) { this.layers = 4; this.keycodeSet = this.definition.driver; }
    this.facts = Object.fromEntries(Object.entries(s.info ?? {}).map(([k, v]) => [k.replace(/_/g, " "), String(v)]));
  }

  async close() { await api(this.base, "POST", "disconnect"); }

  info() { return this.facts; }

  async getKeySettings(): Promise<KeyMap<KeySettings>> {
    type Raw = { actuation: number; rt: boolean; rt_press: number; rt_release: number };
    const raw = await api<KeyMap<Raw>>(this.base, "GET", "keys");
    return Object.fromEntries(Object.entries(raw).map(([id, s]) => [id, {
      actuation: s.actuation, rt: s.rt, rtPress: s.rt_press, rtRelease: s.rt_release,
    }]));
  }

  async setActuation(keyIds: string[], mm: number) {
    await api(this.base, "POST", "keys/actuation", { keys: keyIds, mm });
  }

  async setRapidTrigger(keyIds: string[], { enabled, press, release }: RapidTriggerChange) {
    await api(this.base, "POST", "keys/rapid-trigger", { keys: keyIds, enabled, press, release });
  }

  async telemetry(): Promise<KeyMap<number>> { return api(this.base, "GET", "telemetry"); }

  async rgbLiveSet(colors: KeyMap<Rgb>) { await api(this.base, "POST", "rgb/live", { colors }); }

  async rgbLiveRelease() { await api(this.base, "POST", "rgb/release"); }

  async getLighting(): Promise<LightingInfo> {
    const r = await api<{ settings: Record<string, unknown>; effects: string[]; sleep_options: number[] }>(this.base, "GET", "lighting");
    const custom = r.effects.findIndex((e) => /custom/i.test(e));
    return { settings: mapKeys(r.settings, camel) as unknown as LightingSettings, effects: r.effects, sleepOptions: r.sleep_options,
      maxBrightness: 4, maxSpeed: 4, staticEffect: 0, customEffect: custom < 0 ? undefined : custom };
  }
  async setLighting(change: Partial<LightingSettings>) { await api(this.base, "POST", "lighting", mapKeys(change, snake)); }
  async getKeyColors(): Promise<KeyMap<Rgb>> { return api(this.base, "GET", "key-colors"); }
  async setKeyColors(colors: KeyMap<Rgb>) { await api(this.base, "POST", "key-colors", colors); }

  async getProfiles(): Promise<ProfileInfo> { return api(this.base, "GET", "profiles"); }
  async setActiveProfile(index: number) { await api(this.base, "POST", "profiles/active", { index }); }
  async renameProfile(index: number, name: string) { await api(this.base, "POST", "profiles/name", { index, name }); }

  async getKeymap(layer: number): Promise<KeyMap<number>> { return api(this.base, "GET", `keymap?layer=${layer}`); }
  async setKeymap(layer: number, changes: KeyMap<number>) { await api(this.base, "POST", "keymap", { layer, keys: changes }); }

  async getAdvancedKeys(): Promise<AdvancedKey[]> {
    return (await api<Record<string, unknown>[]>(this.base, "GET", "advanced-keys")).map(advFromServer);
  }
  async setAdvancedKey(item: AdvancedKey) { await api(this.base, "POST", "advanced-keys", { item: advToServer(item) }); }
  async clearAdvancedKey(keyId: string) { await api(this.base, "POST", "advanced-keys/clear", { key: keyId }); }

  async getDeviceSettings(): Promise<DeviceSettings> {
    return mapKeys(await api<object>(this.base, "GET", "device"), camel) as DeviceSettings;
  }
  async setDeviceSettings(change: DeviceSettings) { await api(this.base, "POST", "device", mapKeys(change, snake)); }
}
