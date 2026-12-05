// AULA HE keyboard driver: actuation, rapid trigger, live travel, live and saved lighting,
// profiles, remapping, advanced keys and device settings.
//
// Transport-agnostic: protocol bytes come from the WebAssembly core (AulaCore) and
// travel over any ReportTransport (WebHID in the browser, hidraw in tests).
// Keyboard definitions give each key a `code`: the keyboard's own matrix keycode.

import {
  ADV, AulaCore, FIELD, LIGHT, ORDER, POLLING_HZ, PROFILES, TELEMETRY, TOUCH, type KeyRecord, type LightingStruct, type Request,
} from "../core/aula-core.ts";
import type { ReportTransport } from "../transport/types.ts";
import type {
  AdvancedKey, DeviceSettings, EffectDirectionControl, KeyboardDefinition, KeyMap, KeySettings, LightingInfo, LightingSettings,
  ProfileInfo, Rgb,
} from "../types.ts";
import { Driver, type Feature, type RapidTriggerChange } from "./base.ts";

const BATCH = 14;            // records / colours per report
const REPLY_TIMEOUT_MS = 1000;
const ACK_TIMEOUT_MS = 300;  // writes are acknowledged; tolerate a missing ack

export const AULA_EFFECTS = [
  "Static", "Rippling Water", "Tide Flux", "Soft Ripples", "Spinning Storm", "Lucky Rainbow", "Glowing Rainbow",
  "Radiant Glow", "Shifting Panes", "Wave Shift", "Shape Shift", "Sine Wave", "Smooth Flow", "Blooming Flowers",
  "Colorful Pattern", "Heavy Rain", "Eternal Pulse", "Traceless Steps", "Snow Blossoms", "Laser Beam", "Water Ripples",
  "Custom (per-key)",
];
export const AULA_SLEEP_OPTIONS = [0, 1, 2, 3, 5, 10, 15, 20, 25, 30, 45, 60, 120];
const AULA_ANGLE_2WAY: EffectDirectionControl = {
  kind: "angle",
  angles: [
    { value: 0, angle: 0, label: "Left → Right" },
    { value: 1, angle: 180, label: "Right → Left" },
  ],
};
export const AULA_EFFECT_DIRECTIONS: Record<number, EffectDirectionControl> = Object.fromEntries(
  Array.from({ length: 20 }, (_, i) => [i + 1, AULA_ANGLE_2WAY]),
);

const chunks = <T>(xs: T[], n: number) => Array.from({ length: Math.ceil(xs.length / n) }, (_, i) => xs.slice(i * n, i * n + n));

export class AulaDriver extends Driver {
  static readonly id = "aula";
  static readonly label = "AULA";
  readonly capabilities: ReadonlySet<Feature>;
  readonly layers = 4;
  readonly keycodeSet = "aula";

  private readonly core: AulaCore;
  private readonly transport: ReportTransport;
  private readonly code = new Map<string, number>();   // key id -> keycode
  private readonly pos = new Map<string, [number, number]>(); // key id -> matrix (row, col)
  private queue: Promise<unknown> = Promise.resolve();
  private savedLighting: Uint8Array | null = null;
  private facts: Record<string, string> = {};

  constructor(definition: KeyboardDefinition, transport: ReportTransport, core: AulaCore) {
    super(definition);
    this.transport = transport;
    this.core = core;
    const caps: Feature[] = ["actuation", "rapid_trigger", "telemetry", "rgb_live", "rgb_effects", "profiles", "remap",
      "advanced_keys", "polling_rate", "os_mode", "continuous_rt"];
    // "super response" only where the official app offers it (definition: "driverOptions": {"superResponse": true})
    if (definition.driverOptions?.superResponse) caps.push("low_latency");
    this.capabilities = new Set(caps);
    for (const k of definition.layout.flat()) {
      if (typeof k.code !== "number") throw new Error(`key "${k.id}" has no numeric "code" in ${definition.id}`);
      this.code.set(k.id, k.code);
    }
  }

  // ---- request / reply -------------------------------------------------------

  /** Send a request and collect its reply. Requests are strictly one at a time. */
  private exchange(req: Request, { optional = false } = {}): Promise<Uint8Array | null> {
    const run = () => new Promise<Uint8Array | null>((resolve, reject) => {
      const parts: Uint8Array[] = [];
      let got = 0;
      const finish = (v: Uint8Array | null, err?: Error) => {
        off();
        clearTimeout(timer);
        err ? reject(err) : resolve(v);
      };
      const off = this.transport.onReport((data) => {
        if (!parts.length && !this.core.matches(req, data)) return; // unrelated report
        parts.push(data);
        got += data.length;
        if (got >= req.replySize) {
          const all = new Uint8Array(got);
          let o = 0;
          for (const p of parts) { all.set(p, o); o += p.length; }
          finish(all);
        }
      });
      const timer = setTimeout(() => optional ? finish(null)
        : finish(null, new Error(`keyboard didn't answer command 0x${req.cmd.toString(16)}`)),
        optional ? ACK_TIMEOUT_MS : REPLY_TIMEOUT_MS);
      this.transport.send(req.report).catch((e) => finish(null, e));
    });
    const p = this.queue.then(run, run);
    this.queue = p.catch(() => undefined);
    return p;
  }

  private async ask(req: Request): Promise<Uint8Array> {
    return (await this.exchange(req))!;
  }

  // ---- lifecycle ---------------------------------------------------------------

  async open() {
    const sync = this.core.decodeSync(await this.ask(this.core.sync()));
    if (sync.bootloader) throw new Error("Keyboard is in bootloader mode; refusing to touch it.");
    const name = this.core.decodeName(await this.ask(this.core.query(ORDER.name)));
    const protocol = this.core.decodeVersion(await this.ask(this.core.query(ORDER.protocolVersion)));
    const travel = this.core.decodePrecision(await this.ask(this.core.query(ORDER.precision)));

    const where = new Map<number, [number, number]>();
    for (const [a, b] of [[0, 1], [2, 3], [4, 5]]) {
      for (const [row, codes] of this.core.decodeDefkey(await this.ask(this.core.defkey(a, b)))) {
        codes.forEach((c, col) => { if (c) where.set(c, [row, col]); });
      }
    }
    const missing: string[] = [];
    for (const [id, c] of this.code) {
      const p = where.get(c);
      p ? this.pos.set(id, p) : missing.push(id);
    }
    if (missing.length) throw new Error(`this keyboard has no keys matching: ${missing.join(", ")} (wrong definition?)`);

    this.facts = {
      Model: name, Firmware: sync.firmware, Protocol: protocol,
      Travel: `${travel.minUm / 1000}–${travel.maxUm / 1000} mm`, Built: sync.buildDate,
    };
  }

  async close() {
    try {
      if (this.savedLighting) await this.rgbLiveRelease();
    } finally {
      await this.transport.close();
    }
  }

  info() { return this.facts; }

  // ---- per-key settings --------------------------------------------------------

  private async readFields(codes: number[], fields: number[]): Promise<Map<number, Map<number, number>>> {
    const out = new Map<number, Map<number, number>>(codes.map((c) => [c, new Map()]));
    const wanted: KeyRecord[] = fields.flatMap((field) => codes.map((key) => ({ key, field, value: 0 })));
    for (const batch of chunks(wanted, BATCH)) {
      for (const r of this.core.decodeKey(await this.ask(this.core.key(0, batch)))) out.get(r.key)?.set(r.field, r.value);
    }
    return out;
  }

  private async writeFields(records: KeyRecord[]) {
    for (const batch of chunks(records, BATCH)) await this.exchange(this.core.key(1, batch), { optional: true });
  }

  async getKeySettings(): Promise<KeyMap<KeySettings>> {
    const f = await this.readFields([...this.code.values()], [FIELD.mode, FIELD.actuation, FIELD.rtPress, FIELD.rtRelease]);
    const out: KeyMap<KeySettings> = {};
    for (const [id, c] of this.code) {
      const v = f.get(c)!;
      out[id] = {
        actuation: (v.get(FIELD.actuation) ?? 0) / 1000,
        rt: this.core.touchMode(v.get(FIELD.mode) ?? 0) === TOUCH.rapidTrigger,
        rtPress: (v.get(FIELD.rtPress) ?? 0) / 1000,
        rtRelease: (v.get(FIELD.rtRelease) ?? 0) / 1000,
      };
    }
    return out;
  }

  private async modes(codes: number[]) {
    const f = await this.readFields(codes, [FIELD.mode]);
    return new Map(codes.map((c) => [c, f.get(c)?.get(FIELD.mode) ?? 0]));
  }

  async setActuation(keyIds: string[], mm: number) {
    const codes = keyIds.map((id) => this.code.get(id)!);
    const modes = await this.modes(codes);
    const recs: KeyRecord[] = [];
    for (const key of codes) {
      const m = modes.get(key)!;
      // Global mode ignores per-key actuation, so switch those keys to per-key mode.
      if (this.core.touchMode(m) === TOUCH.global) recs.push({ key, field: FIELD.mode, value: this.core.withTouchMode(m, TOUCH.perKey) });
      recs.push({ key, field: FIELD.actuation, value: Math.round(mm * 1000) });
    }
    await this.writeFields(recs);
  }

  async setRapidTrigger(keyIds: string[], { enabled, press, release }: RapidTriggerChange) {
    const codes = keyIds.map((id) => this.code.get(id)!);
    const modes = await this.modes(codes);
    const recs: KeyRecord[] = [];
    for (const key of codes) {
      const touch = enabled ? TOUCH.rapidTrigger : TOUCH.perKey;
      recs.push({ key, field: FIELD.mode, value: this.core.withTouchMode(modes.get(key)!, touch) }); // keeps advanced-key type
      if (enabled && press != null) recs.push({ key, field: FIELD.rtPress, value: Math.round(press * 1000) });
      if (enabled && release != null) recs.push({ key, field: FIELD.rtRelease, value: Math.round(release * 1000) });
    }
    await this.writeFields(recs);
  }

  // ---- live data ---------------------------------------------------------------

  async telemetry(): Promise<KeyMap<number>> {
    const grid: number[] = [];
    for (const half of [1, 2] as const) {
      const t = this.core.decodeTelemetry(await this.ask(this.core.telemetry(TELEMETRY.travelUm, half)));
      if (t.mode !== TELEMETRY.travelUm) throw new Error(`telemetry reply for mode ${t.mode}`);
      grid.push(...t.values);
    }
    const out: KeyMap<number> = {};
    for (const [id, [row, col]] of this.pos) out[id] = grid[this.core.matrixIndex(row, col)] / 1000;
    return out;
  }

  // ---- lighting ----------------------------------------------------------------

  /** Write lighting settings and confirm by reading them back. The keyboard has been
   *  seen to drop a lighting write now and then, so retry before giving up. */
  private async writeLighting(payload: Uint8Array, tries = 3) {
    const same = (a: Uint8Array, b: Uint8Array) => a.length === b.length && a.every((v, i) => i === 0 || v === b[i]);
    for (let i = 0; i < tries; i++) {
      await this.exchange(this.core.prgbWrite(payload), { optional: true });
      if (same(this.core.decodePrgb(await this.ask(this.core.prgbRead())), payload)) return;
      await new Promise((r) => setTimeout(r, 200));
    }
    throw new Error("the keyboard didn't accept the lighting settings");
  }

  async rgbLiveSet(colors: KeyMap<Rgb>) {
    if (!this.savedLighting) {
      // The keyboard's effects repaint live colours; switch to custom mode until release.
      const current = this.core.decodePrgb(await this.ask(this.core.prgbRead()));
      await this.writeLighting(this.core.prgbTakeover(current));
      this.savedLighting = current;
    }
    const entries = Object.entries(colors).flatMap(([id, [r, g, b]]) => {
      const p = this.pos.get(id);
      return p ? [[this.core.matrixIndex(p[0], p[1]), r, g, b] as [number, number, number, number]] : [];
    });
    for (const batch of chunks(entries, BATCH)) await this.exchange(this.core.rgbLiveSet(batch), { optional: true });
  }

  async rgbLiveRelease() {
    if (!this.savedLighting) return;
    await this.writeLighting(this.savedLighting);
    this.savedLighting = null;
  }

  // ---- saved lighting ----------------------------------------------------------

  private toSettings(l: LightingStruct): LightingSettings {
    const direction = !!(l.bitmap & LIGHT.direction);
    return {
      on: !!(l.bitmap & LIGHT.on), direction, option: direction ? 1 : 0, superResponse: !!(l.bitmap & LIGHT.superResponse),
      effect: l.effect, brightness: l.brightness, speed: l.speed, sleepMinutes: l.sleep, staticColor: l.staticColor,
      effectColor: l.effectColor, colors: l.colors,
    };
  }

  async getLighting(): Promise<LightingInfo> {
    const reply = await this.ask(this.core.prgbRead());
    // While live colours are shown, report (and edit) the settings that come back afterwards.
    const settings = this.savedLighting
      ? this.toSettings(this.core.decodeLighting(this.fakePrgbReply(this.savedLighting)))
      : this.toSettings(this.core.decodeLighting(reply));
    return { settings, effects: AULA_EFFECTS, customEffect: LIGHT.customEffect, staticEffect: 0, maxBrightness: 4, maxSpeed: 4,
      sleepOptions: AULA_SLEEP_OPTIONS, effectDirections: AULA_EFFECT_DIRECTIONS };
  }

  /** A lighting reply carrying `payload`, so saved payloads go through the same decoder. */
  private fakePrgbReply(payload: Uint8Array) {
    const r = new Uint8Array(64);
    r.set([0x5c, payload.length, 0x98, 0]);
    r.set(payload, 4);
    return r;
  }

  async setLighting(change: Partial<LightingSettings>) {
    const current = this.savedLighting ?? this.core.decodePrgb(await this.ask(this.core.prgbRead()));
    const s = { ...this.toSettings(this.core.decodeLighting(this.fakePrgbReply(current))), ...change };
    if (s.effect < 0 || s.effect >= AULA_EFFECTS.length || s.brightness < 0 || s.brightness > 4 || s.speed < 0 || s.speed > 4) {
      throw new Error("effect, brightness or speed out of range");
    }
    const direction = change.option != null ? change.option !== 0 : s.direction;
    const payload = this.core.lightingMerge(current, {
      bitmap: (s.on ? LIGHT.on : 0) | (direction ? LIGHT.direction : 0) | (s.superResponse ? LIGHT.superResponse : 0),
      brightness: s.brightness, effect: s.effect, speed: s.speed, sleep: s.sleepMinutes, staticColor: s.staticColor,
      effectColor: s.effectColor, colors: s.colors,
    });
    if (this.savedLighting) this.savedLighting = payload; // applied when live colours stop
    else await this.writeLighting(payload);
  }

  async getKeyColors(): Promise<KeyMap<Rgb>> {
    const byCode = new Map<number, Rgb>();
    for (const batch of chunks([...this.code.values()], BATCH)) {
      const reply = await this.ask(this.core.keyColors(0, batch.map((c) => [c, 0, 0, 0])));
      for (const [k, r, g, b] of this.core.decodeKeyColors(reply)) byCode.set(k, [r, g, b]);
    }
    const out: KeyMap<Rgb> = {};
    for (const [id, c] of this.code) out[id] = byCode.get(c) ?? [0, 0, 0];
    return out;
  }

  async setKeyColors(colors: KeyMap<Rgb>) {
    const entries = Object.entries(colors).map(([id, [r, g, b]]) => [this.codeOf(id), r, g, b] as [number, number, number, number]);
    for (const batch of chunks(entries, BATCH)) await this.ask(this.core.keyColors(1, batch));
  }

  // ---- profiles ----------------------------------------------------------------

  async getProfiles(): Promise<ProfileInfo> {
    const active = this.core.decodeValue(await this.ask(this.core.query(ORDER.profile, PROFILES)), ORDER.profile);
    const names: string[] = [];
    for (let i = 0; i < PROFILES; i++) names.push(this.core.decodeProfileName(await this.ask(this.core.profileName(0, i)), i));
    return { active, names };
  }

  async setActiveProfile(index: number) {
    if (!(index >= 0 && index < PROFILES)) throw new Error(`profile must be 0-${PROFILES - 1}`);
    await this.exchange(this.core.query(ORDER.profile, index), { optional: true });
    await new Promise((r) => setTimeout(r, 400)); // the keyboard reloads every setting
  }

  async renameProfile(index: number, name: string) {
    await this.ask(this.core.profileName(1, index, name));
  }

  // ---- remapping ---------------------------------------------------------------

  private codeOf(id: string) {
    const c = this.code.get(id);
    if (c == null) throw new Error(`unknown key "${id}"`);
    return c;
  }

  async getKeymap(layer: number): Promise<KeyMap<number>> {
    const field = FIELD.layer0 + layer;
    const f = await this.readFields([...this.code.values()], [field]);
    const out: KeyMap<number> = {};
    for (const [id, c] of this.code) out[id] = f.get(c)?.get(field) ?? 0;
    return out;
  }

  async setKeymap(layer: number, changes: KeyMap<number>) {
    if (!(layer >= 0 && layer < this.layers)) throw new Error(`layer must be 0-${this.layers - 1}`);
    await this.writeFields(Object.entries(changes).map(([id, code]) => ({ key: this.codeOf(id), field: FIELD.layer0 + layer, value: code })));
  }

  // ---- advanced keys -------------------------------------------------------------

  async getAdvancedKeys(): Promise<AdvancedKey[]> {
    const modes = await this.modes([...this.code.values()]);
    const used = [...modes].filter(([, m]) => this.core.advType(m)).map(([c]) => c);
    if (!used.length) return [];
    const extra = [FIELD.depth1, FIELD.depth1 + 1, FIELD.depth1 + 2, ...[0, 1, 2, 3, 4, 5, 6, 7].map((i) => FIELD.action1 + i), FIELD.holdTime];
    const f = await this.readFields(used, extra);
    const idOf = new Map([...this.code].map(([id, c]) => [c, id]));
    const out: AdvancedKey[] = [];
    const seen = new Set<number>();
    for (const c of used) {
      const v = f.get(c)!, t = this.core.advType(modes.get(c)!), key = idOf.get(c)!;
      const get = (field: number) => v.get(field) ?? 0;
      const codes = [0, 1, 2, 3].map((i) => get(FIELD.action1 + i));
      if (t === ADV.modTap) out.push({ type: "mod_tap", key, hold: codes[0], tap: codes[1], holdMs: get(FIELD.holdTime) * 10 });
      else if (t === ADV.toggle) out.push({ type: "toggle", key, code: codes[0], holdMs: get(FIELD.holdTime) * 10 });
      else if (t === ADV.release) out.push({ type: "release", key, code: codes[0] });
      else if (t === ADV.dks) out.push({ type: "dks", key, codes, masks: [0, 1, 2, 3].map((i) => get(FIELD.stageMask1 + i)), depth: get(FIELD.depth1) / 1000 });
      else if (t === ADV.multiPoint) out.push({ type: "multi_point", key, codes: codes.slice(0, 3), depths: [0, 1, 2].map((i) => get(FIELD.depth1 + i) / 1000) });
      else if (t === ADV.socd || t === ADV.depthDuel) {
        if (seen.has(c)) continue;
        let a = c, b = codes[0], mode = 0;
        if (t === ADV.socd) {
          const r = this.core.decodeSocd(await this.ask(this.core.socd(0, c, 0, 0, 0)));
          if (r.a) { a = r.a; b = r.b; }
          mode = r.mode;
        }
        seen.add(a); seen.add(b);
        const other = idOf.get(b) ?? "";
        out.push(t === ADV.socd ? { type: "socd", key: idOf.get(a) ?? key, other, mode } : { type: "depth_duel", key: idOf.get(a) ?? key, other });
      } else out.push({ type: t === ADV.macro ? "macro" : "unknown", key });
    }
    return out;
  }

  async setAdvancedKey(item: AdvancedKey) {
    const k = this.codeOf(item.key);
    const um = (mm: number) => Math.round(mm * 1000);
    let req: Request;
    switch (item.type) {
      case "mod_tap": req = this.core.modTap(k, item.hold, item.tap, item.holdMs); break;
      case "toggle": req = this.core.toggle(k, item.code, item.holdMs); break;
      case "release": req = this.core.release(k, item.code); break;
      case "dks": req = this.core.dks(k, item.codes, item.masks, um(item.depth)); break;
      case "multi_point": req = this.core.multiPoint(k, item.codes, item.depths.map(um)); break;
      case "socd": req = this.core.socd(1, k, this.codeOf(item.other), item.mode, 10); break;
      case "depth_duel": req = this.core.depthDuel(k, this.codeOf(item.other)); break;
      default: throw new Error(`can't create a ${item.type} key`);
    }
    await this.clearAdvancedKey(item.key);
    if ("other" in item) await this.clearAdvancedKey(item.other);
    await this.ask(req);
  }

  async clearAdvancedKey(keyId: string) {
    const c = this.codeOf(keyId);
    const f = (await this.readFields([c], [FIELD.mode, FIELD.action1])).get(c)!;
    const mode = f.get(FIELD.mode) ?? 0, t = this.core.advType(mode);
    if (!t) return;
    const keys = [c];
    if (t === ADV.socd) {
      const r = this.core.decodeSocd(await this.ask(this.core.socd(0, c, 0, 0, 0)));
      keys.push(r.a === c ? r.b : r.a);
    } else if (t === ADV.depthDuel) keys.push(f.get(FIELD.action1) ?? 0);
    const all = [...new Set(keys.filter(Boolean))];
    const modes = await this.modes(all);
    await this.writeFields(all.map((key) => ({ key, field: FIELD.mode, value: this.core.withTouchMode(0, this.core.touchMode(modes.get(key)!)) })));
  }

  // ---- device settings ---------------------------------------------------------

  async getDeviceSettings(): Promise<DeviceSettings> {
    const value = async (order: number, arg?: number) => this.core.decodeValue(await this.ask(this.core.query(order, arg)), order);
    return {
      pollingRate: POLLING_HZ[await value(ORDER.polling, 7)], pollingRates: [...POLLING_HZ],
      osMode: (await value(ORDER.isMac)) === 1 ? "mac" : "win",
      winLock: (await value(ORDER.winLock, 0xff)) === 1,
    };
  }

  async setDeviceSettings(change: DeviceSettings) {
    if (change.osMode) {
      const order = change.osMode === "mac" ? ORDER.setMac : ORDER.setWin;
      if (this.core.decodeValue(await this.ask(this.core.query(order)), order) !== 1) throw new Error(`the keyboard refused ${change.osMode} mode`);
    }
    if (change.winLock != null) {
      const now = this.core.decodeValue(await this.ask(this.core.query(ORDER.winLock, 0xff)), ORDER.winLock) === 1;
      if (now !== change.winLock) await this.exchange(this.core.query(ORDER.winLock, 1), { optional: true }); // a toggle; no reply
    }
    if (change.pollingRate != null) {
      const code = POLLING_HZ.indexOf(change.pollingRate as (typeof POLLING_HZ)[number]);
      if (code < 0) throw new Error(`polling rate must be one of ${POLLING_HZ.join(", ")} Hz`);
      await this.exchange(this.core.query(ORDER.polling, code), { optional: true });
      return { reconnects: true }; // the keyboard re-enumerates on USB
    }
  }
}
