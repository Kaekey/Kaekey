// Driver that uses the local Python backend (the Viber-Drivers server) and its hidraw drivers.
//
// Handy for prototyping: new protocol features can be tried in Python first and used
// from this UI right away, then ported to the WebAssembly core for the WebHID path.
// The server only answers pages on localhost.

import { validateAdvancedKey } from "./advanced-key.ts";
import type {
  AdvancedKey,
  AdvancedKeyType,
  DeadzoneChange,
  DeviceSettings,
  EffectDirectionControl,
  KeyboardDefinition,
  KeyMap,
  KeySettings,
  LightingInfo,
  LightingSettings,
  MacroEvent,
  MacroInfo,
  ProfileInfo,
  Rgb,
  SideLightingInfo,
  SideLightingSettings,
  SleepTimers,
  SwitchOption,
} from "../types.ts";
import {
  DEFAULT_ADVANCED_KEY_CONSTRAINTS,
  Driver,
  FEATURES,
  FeatureNotImplemented,
  isAbortError,
  makeAbortError,
  type AdvancedKeyConstraints,
  type Feature,
  type KeycodeCodec,
  type MacroCodec,
  type RapidTriggerChange,
} from "./base.ts";
import { getFamilyMeta, type DriverFamilyMeta } from "./families.ts";
import { requireFinite } from "./shared.ts";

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
  /** Switch ids the keyboard reports for per-key switch types (AULA: order 118), in its order. */
  switch_ids?: number[];
  /** Optional rich firmware switch descriptors reported directly by a local backend driver. */
  switch_types?: SwitchOption[];
}

const isFeature = (f: string): f is Feature => f in FEATURES;
const isRecord = (v: unknown): v is Record<string, unknown> =>
  typeof v === "object" && v !== null && !Array.isArray(v);
const isFiniteNumber = (v: unknown): v is number => typeof v === "number" && Number.isFinite(v);

function invalidResponse(endpoint: string, field: string, detail: string): never {
  throw new Error(`local server ${endpoint} returned invalid "${field}": ${detail}`);
}
function expectRecord(v: unknown, endpoint: string, field?: string): Record<string, unknown> {
  if (!isRecord(v)) {
    if (field) invalidResponse(endpoint, field, "expected object");
    throw new Error(`local server ${endpoint} returned invalid response: expected object`);
  }
  return v;
}
function expectFiniteNumber(v: unknown, endpoint: string, field: string): number {
  if (!isFiniteNumber(v)) invalidResponse(endpoint, field, "expected finite number");
  return v;
}
function expectStringArray(v: unknown, endpoint: string, field: string): string[] {
  if (!Array.isArray(v) || !v.every((item) => typeof item === "string")) {
    invalidResponse(endpoint, field, "expected string array");
  }
  return v;
}
function expectNumberArray(v: unknown, endpoint: string, field: string): number[] {
  if (!Array.isArray(v) || !v.every(isFiniteNumber)) {
    invalidResponse(endpoint, field, "expected finite number array");
  }
  return v;
}
const UNREACHABLE_SERVER_MSG = "the local server isn't running (start it with: npm run server)";

class ServerUnreachableError extends Error {
  constructor() {
    super(UNREACHABLE_SERVER_MSG);
  }
}

interface ApiOptions {
  signal?: AbortSignal;
  probe?: boolean;
  /** True when a 2xx response must contain non-empty JSON (default: true for GET, false for POST). */
  expectJson?: boolean;
}

async function parseErrorBody(res: Response, signal?: AbortSignal): Promise<Record<string, unknown>> {
  let raw: string | null = null;
  try {
    if (typeof res.text === "function") {
      raw = await res.text();
    } else if (typeof res.json === "function") {
      const parsed = await res.json();
      return parsed && typeof parsed === "object" ? (parsed as Record<string, unknown>) : {};
    }
  } catch (e) {
    if (isAbortError(e)) throw e;
    if (signal?.aborted) throw makeAbortError();
    return {};
  }
  if (!raw || !raw.trim()) return {};
  try {
    const parsed = JSON.parse(raw);
    return parsed && typeof parsed === "object" ? (parsed as Record<string, unknown>) : {};
  } catch {
    return {};
  }
}

/** Calls the server's JSON API. `base` ends with "/" (e.g. "./api/"). */
export async function api<T>(base: string, method: "GET" | "POST", path: string, body?: unknown, opts: ApiOptions = {}): Promise<T> {
  let res: Response;
  try {
    const headers: Record<string, string> = {};
    if (method !== "GET") headers["Content-Type"] = "application/json";
    if (opts.probe) headers["X-Kaekey-Probe"] = "1";
    // Every POST carries JSON (the server rejects anything else, which blocks cross-site form posts).
    res = await fetch(base + path, {
      method,
      headers: Object.keys(headers).length ? headers : undefined,
      body: method === "GET" ? undefined : JSON.stringify(body ?? {}),
      signal: opts.signal,
    });
  } catch (e) {
    if (isAbortError(e)) throw e;
    if (opts.signal?.aborted) throw makeAbortError();
    throw new ServerUnreachableError();
  }

  if (!res.ok) {
    const errData = await parseErrorBody(res, opts.signal);
    if (res.status === 501 && typeof errData.feature === "string" && isFeature(errData.feature)) {
      throw new FeatureNotImplemented(errData.feature);
    }
    const msg = typeof errData.error === "string" && errData.error ? errData.error : `local server error ${res.status}`;
    throw new Error(msg);
  }

  const expectJson = opts.expectJson ?? (method === "GET");
  if (res.status === 204) {
    if (expectJson) throw new Error("local server returned an empty response");
    return undefined as T;
  }

  if (typeof res.text === "function") {
    let raw: string;
    try {
      raw = await res.text();
    } catch (e) {
      if (isAbortError(e)) throw e;
      if (opts.signal?.aborted) throw makeAbortError();
      throw new Error("failed to read local server response");
    }
    if (!raw.trim()) {
      if (expectJson) throw new Error("local server returned an empty response");
      return undefined as T;
    }
    try {
      const parsed = JSON.parse(raw);
      if (expectJson && parsed === null) throw new Error("local server returned an empty response");
      return parsed as T;
    } catch (e) {
      if (e instanceof Error && e.message === "local server returned an empty response") throw e;
      throw new Error("local server returned invalid JSON");
    }
  }

  // Fallback for minimal Response mocks that only implement .json().
  try {
    const parsed = await res.json();
    if (expectJson && parsed == null) throw new Error("local server returned an empty response");
    return parsed as T;
  } catch (e) {
    if (isAbortError(e)) throw e;
    if (opts.signal?.aborted) throw makeAbortError();
    if (e instanceof Error && e.message === "local server returned an empty response") throw e;
    throw new Error("local server returned invalid JSON");
  }
}

/** Real keyboards the server can see (its demo entries are skipped; the UI has its own). */
export async function serverDevices(base: string, opts: { probe?: boolean; signal?: AbortSignal } = {}): Promise<ServerDevice[]> {
  const list = await api<ServerDevice[]>(base, "GET", "devices", undefined, opts);
  if (!Array.isArray(list)) throw new Error("local server returned invalid device list");
  return list.filter((d) => !d.demo);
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
  layers = 0;
  override profileLayers: number | null = null;
  keycodeSet: string | null = null;
  override keycodeCodec: KeycodeCodec | null = null;
  override macroCodec: MacroCodec | null = null;
  override canRenameProfiles = true;
  override advancedKeyTypes: ReadonlySet<AdvancedKeyType> | null = null;
  override advancedKeyCode: ((code: number) => boolean) | null = null;
  override advancedKeyConstraints: AdvancedKeyConstraints = DEFAULT_ADVANCED_KEY_CONSTRAINTS;
  override switchTypes: readonly SwitchOption[] = [];
  override switchesGlobal = false;
  override releasePoint = true;

  private readonly base: string;
  private readonly deviceId: string;
  private readonly familyMeta: DriverFamilyMeta | null;
  private readonly defaultSwitchTypes: readonly SwitchOption[];
  private facts: Record<string, string> = {};
  private connected = false;
  private closing: Promise<void> | null = null;

  constructor(definition: KeyboardDefinition, deviceId: string, base: string) {
    super(definition);
    this.deviceId = deviceId;
    this.base = base;
    const meta = getFamilyMeta(definition.driver);
    this.familyMeta = meta;
    this.defaultSwitchTypes = definition.switchTypes?.length
      ? definition.switchTypes
      : (meta?.defaultSwitchTypes ?? []);
    if (meta) {
      this.keycodeCodec = meta.keycodeCodec;
      this.macroCodec = meta.macroCodec;
      this.canRenameProfiles = meta.canRenameProfiles;
      this.profileLayers = meta.profileLayers;
      this.advancedKeyTypes = meta.advancedKeyTypes;
      this.advancedKeyCode = meta.advancedKeyCode;
      this.advancedKeyConstraints = meta.advancedKeyConstraints;
      this.switchesGlobal = meta.switchesGlobal;
      this.releasePoint = meta.releasePoint;
    }
    this.switchTypes = this.defaultSwitchTypes;
  }

  async open() {
    const s = await api<ServerState>(this.base, "POST", "connect", { device: this.deviceId }, { expectJson: true });
    this.connected = true;
    // Reset per-instance negotiated state before applying the newly connected device's metadata.
    this.layers = 0;
    this.keycodeSet = null;
    this.switchTypes = this.defaultSwitchTypes;
    this.facts = {};
    this.setCapabilities((s.capabilities ?? []).filter(isFeature));
    if (Array.isArray(s.switch_types) && s.switch_types.length > 0) {
      this.switchTypes = s.switch_types;
    } else if (this.familyMeta?.resolveSwitchIds && Array.isArray(s.switch_ids)) {
      this.switchTypes = this.familyMeta.resolveSwitchIds(s.switch_ids);
    }
    if (this.has("remap")) {
      this.layers = this.familyMeta?.layers || 4;
      this.keycodeSet = this.familyMeta?.keycodeSet ?? this.definition.driver;
    }
    this.facts = Object.fromEntries(Object.entries(s.info ?? {}).map(([k, v]) => [k.replace(/_/g, " "), String(v)]));
  }

  /**
   * Disconnect from the local Python server.
   * Verified against Viber-Drivers/server/server.py: POST /api/disconnect calls driver.close(),
   * which releases live RGB takeover if active, and unconditionally clears the server session in
   * a finally block, so no separate POST /api/rgb/release is required here.
   * Repeated close() calls are idempotent; unreachable-server network errors are tolerated since
   * the server session is already gone, while server-reported cleanup errors (HTTP 4xx/5xx) surface.
   */
  async close() {
    if (this.closing) return this.closing;
    if (!this.connected) return;
    this.closing = (async () => {
      try {
        await api(this.base, "POST", "disconnect");
      } catch (e) {
        if (e instanceof ServerUnreachableError) return;
        throw e;
      } finally {
        this.connected = false;
        this.closing = null;
      }
    })();
    return this.closing;
  }

  override get wireless(): boolean {
    return /2\.4|dongle/i.test(this.facts.connection ?? "");
  }

  override async refreshStatus(signal?: AbortSignal): Promise<void> {
    const s = await api<ServerState>(this.base, "GET", "state", undefined, { signal });
    if (s.info) {
      this.facts = Object.fromEntries(Object.entries(s.info).map(([k, v]) => [k.replace(/_/g, " "), String(v)]));
    }
  }

  info() { return this.facts; }

  async getKeySettings(signal?: AbortSignal): Promise<KeyMap<KeySettings>> {
    type Raw = {
      actuation: number;
      release?: number;
      rt: boolean;
      rt_press: number;
      rt_release: number;
      top_deadzone?: number;
      bottom_deadzone?: number;
      switch_type?: number;
    };
    const raw = await api<KeyMap<Raw>>(this.base, "GET", "keys", undefined, { signal });
    if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
      throw new Error("local server returned invalid key settings");
    }
    return Object.fromEntries(Object.entries(raw).map(([id, s]) => {
      const entry: KeySettings = {
        actuation: s.actuation, rt: s.rt, rtPress: s.rt_press, rtRelease: s.rt_release,
      };
      if (typeof s.release === "number") entry.release = s.release;
      if (typeof s.top_deadzone === "number") entry.topDeadzone = s.top_deadzone;
      if (typeof s.bottom_deadzone === "number") entry.bottomDeadzone = s.bottom_deadzone;
      if (typeof s.switch_type === "number") entry.switchType = s.switch_type;
      return [id, entry];
    }));
  }

  async setActuation(keyIds: string[], mm: number) {
    requireFinite(mm, "actuation");
    await api(this.base, "POST", "keys/actuation", { keys: keyIds, mm });
  }

  async setRapidTrigger(keyIds: string[], { enabled, press, release }: RapidTriggerChange) {
    if (press != null) requireFinite(press, "rapid trigger press");
    if (release != null) requireFinite(release, "rapid trigger release");
    await api(this.base, "POST", "keys/rapid-trigger", { keys: keyIds, enabled, press, release });
  }

  async setDeadzones(keyIds: string[], change: DeadzoneChange) {
    if (change.release != null && !this.releasePoint) {
      throw new Error("this keyboard has no independent release point");
    }
    if (change.top != null) requireFinite(change.top, "top dead zone");
    if (change.bottom != null) requireFinite(change.bottom, "bottom dead zone");
    if (change.release != null) requireFinite(change.release, "release point");
    await api(this.base, "POST", "keys/deadzones", { keys: keyIds, ...change });
  }

  async setSwitchType(keyIds: string[], switchId: number) {
    await api(this.base, "POST", "keys/switch-type", { keys: keyIds, switch_id: switchId });
  }

  async telemetry(signal?: AbortSignal): Promise<KeyMap<number>> { return api(this.base, "GET", "telemetry", undefined, { signal }); }

  async rgbLiveSet(colors: KeyMap<Rgb>) { await api(this.base, "POST", "rgb/live", { colors }); }

  async rgbLiveRelease() { await api(this.base, "POST", "rgb/release"); }

  async getLighting(signal?: AbortSignal): Promise<LightingInfo> {
    const endpoint = "GET lighting";
    const r = expectRecord(await api<unknown>(this.base, "GET", "lighting", undefined, { signal }), endpoint);
    const settings = expectRecord(r.settings, endpoint, "settings");
    const effects = expectStringArray(r.effects, endpoint, "effects");
    const sleepOptions = expectNumberArray(r.sleep_options, endpoint, "sleep_options");
    if (r.custom_slots !== undefined) expectFiniteNumber(r.custom_slots, endpoint, "custom_slots");
    if (r.effect_directions !== undefined) expectRecord(r.effect_directions, endpoint, "effect_directions");
    const custom = effects.findIndex((e) => /custom/i.test(e));
    const info: LightingInfo = {
      settings: mapKeys(settings, camel) as unknown as LightingSettings,
      effects,
      sleepOptions,
      maxBrightness: 4,
      maxSpeed: 4,
      staticEffect: 0,
      customEffect: custom < 0 ? undefined : custom,
    };
    if (typeof r.custom_slots === "number") info.customSlots = r.custom_slots;
    if (r.effect_directions) info.effectDirections = r.effect_directions as Record<number, EffectDirectionControl>;
    return info;
  }
  async setLighting(change: Partial<LightingSettings>) { await api(this.base, "POST", "lighting", mapKeys(change, snake)); }
  async getKeyColors(slot = 0, signal?: AbortSignal): Promise<KeyMap<Rgb>> {
    return api(this.base, "GET", slot > 0 ? `key-colors?slot=${slot}` : "key-colors", undefined, { signal });
  }
  async setKeyColors(colors: KeyMap<Rgb>, slot = 0) {
    await api(this.base, "POST", "key-colors", slot > 0 ? { slot, colors } : colors);
  }

  async getSideLighting(signal?: AbortSignal): Promise<SideLightingInfo> {
    const endpoint = "GET side-lighting";
    const r = expectRecord(await api<unknown>(this.base, "GET", "side-lighting", undefined, { signal }), endpoint);
    const settings = expectRecord(r.settings, endpoint, "settings");
    const effects = expectStringArray(r.effects, endpoint, "effects");
    const maxBrightness = expectFiniteNumber(r.max_brightness, endpoint, "max_brightness");
    const maxSpeed = expectFiniteNumber(r.max_speed, endpoint, "max_speed");
    const info: SideLightingInfo = {
      settings: mapKeys(settings, camel) as unknown as SideLightingSettings,
      effects,
      maxBrightness,
      maxSpeed,
    };
    if (r.static_effect !== undefined) info.staticEffect = expectFiniteNumber(r.static_effect, endpoint, "static_effect");
    if (r.always_rainbow !== undefined) info.alwaysRainbow = expectNumberArray(r.always_rainbow, endpoint, "always_rainbow");
    if (r.min_brightness !== undefined) info.minBrightness = expectFiniteNumber(r.min_brightness, endpoint, "min_brightness");
    return info;
  }
  async setSideLighting(change: Partial<SideLightingSettings>) {
    await api(this.base, "POST", "side-lighting", mapKeys(change, snake));
  }

  async getProfiles(signal?: AbortSignal): Promise<ProfileInfo> { return api(this.base, "GET", "profiles", undefined, { signal }); }
  async setActiveProfile(index: number) { await api(this.base, "POST", "profiles/active", { index }); }
  async renameProfile(index: number, name: string) { await api(this.base, "POST", "profiles/name", { index, name }); }

  async getKeymap(layer: number, signal?: AbortSignal): Promise<KeyMap<number>> { return api(this.base, "GET", `keymap?layer=${layer}`, undefined, { signal }); }
  async setKeymap(layer: number, changes: KeyMap<number>) { await api(this.base, "POST", "keymap", { layer, keys: changes }); }

  async getMacros(signal?: AbortSignal): Promise<MacroInfo> {
    const endpoint = "GET macros";
    const r = expectRecord(await api<unknown>(this.base, "GET", "macros", undefined, { signal }), endpoint);
    const count = expectFiniteNumber(r.count, endpoint, "count");
    const maxBytes = expectFiniteNumber(r.max_bytes, endpoint, "max_bytes");
    if (!Array.isArray(r.slots)) invalidResponse(endpoint, "slots", "expected array");
    const slots = r.slots.map((rawSlot, i) => {
      const slotField = `slots[${i}]`;
      const s = expectRecord(rawSlot, endpoint, slotField);
      const slot = expectFiniteNumber(s.slot, endpoint, `${slotField}.slot`);
      const repeat = expectFiniteNumber(s.repeat, endpoint, `${slotField}.repeat`);
      if (s.bytes_used !== undefined) expectFiniteNumber(s.bytes_used, endpoint, `${slotField}.bytes_used`);
      if (!Array.isArray(s.events)) invalidResponse(endpoint, `${slotField}.events`, "expected array");
      const events = s.events.map((rawEv, j) => {
        const evField = `${slotField}.events[${j}]`;
        const e = expectRecord(rawEv, endpoint, evField);
        const code = expectFiniteNumber(e.code, endpoint, `${evField}.code`);
        if (typeof e.down !== "boolean") invalidResponse(endpoint, `${evField}.down`, "expected boolean");
        const delayMs = expectFiniteNumber(e.delay_ms, endpoint, `${evField}.delay_ms`);
        return { code, down: e.down, delayMs };
      });
      return {
        slot,
        repeat,
        ...(typeof s.bytes_used === "number" ? { bytesUsed: s.bytes_used } : {}),
        events,
      };
    });
    return { count, maxBytes, slots };
  }
  async setMacro(slot: number, events: MacroEvent[], repeat = 1) {
    await api(this.base, "POST", "macros", {
      slot,
      repeat,
      events: events.map((e) => ({ code: e.code, down: e.down, delay_ms: e.delayMs })),
    });
  }
  async clearMacro(slot: number) {
    await api(this.base, "POST", "macros/clear", { slot });
  }

  async getAdvancedKeys(signal?: AbortSignal): Promise<AdvancedKey[]> {
    const raw = await api<Record<string, unknown>[]>(this.base, "GET", "advanced-keys", undefined, { signal });
    if (!Array.isArray(raw)) throw new Error("local server returned invalid advanced keys");
    return raw.map(advFromServer);
  }
  async setAdvancedKey(item: AdvancedKey) {
    validateAdvancedKey(this, item);
    await api(this.base, "POST", "advanced-keys", { item: advToServer(item) });
  }
  async clearAdvancedKey(keyId: string) { await api(this.base, "POST", "advanced-keys/clear", { key: keyId }); }

  async getDeviceSettings(signal?: AbortSignal): Promise<DeviceSettings> {
    const endpoint = "GET device";
    const body = expectRecord(await api<unknown>(this.base, "GET", "device", undefined, { signal }), endpoint);
    const raw = mapKeys(body, camel) as Record<string, unknown>;
    if (raw.sleepTimers !== undefined) {
      raw.sleepTimers = mapKeys(expectRecord(raw.sleepTimers, endpoint, "sleep_timers"), camel) as unknown as SleepTimers;
    }
    return raw as DeviceSettings;
  }
  async setDeviceSettings(change: DeviceSettings): Promise<{ reconnects?: boolean } | void> {
    const payload = mapKeys(change, snake) as Record<string, unknown>;
    if (change.sleepTimers && typeof change.sleepTimers === "object") {
      payload.sleep_timers = mapKeys(change.sleepTimers, snake);
    }
    const res = await api<unknown>(this.base, "POST", "device", payload);
    if (isRecord(res) && res.reconnects === true) return { reconnects: true };
  }
}
