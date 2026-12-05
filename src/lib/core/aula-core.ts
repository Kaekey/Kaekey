// Typed wrapper around the AULA protocol core (WebAssembly, ABI v3: wasm/ABI.md).
//
// This is the only code that knows the ABI. Swapping the core for another
// implementation (e.g. a Rust build) means replacing public/wasm/aula_core.wasm;
// nothing else changes. Framework-free and Node-compatible (used by the tests).

export const ABI_VERSION = 3;

export const CMD = {
  generic: 0x00, sync: 0x01, telemetry: 0x12, rgbLiveGet: 0x16, rgbLiveSet: 0x17,
  prgb: 0x18, key: 0x23, modTap: 0x24, toggle: 0x25, dks: 0x26, multiPoint: 0x27, release: 0x28,
  keyColors: 0x2a, defkey: 0x2b, socd: 0x2c, depthDuel: 0x2d,
} as const;

/** Generic-query orders (CMD.generic). */
export const ORDER = {
  protocolVersion: 1, precision: 37, name: 38, winLock: 32, isWin: 33, isMac: 34, setWin: 48, setMac: 49,
  profileName: 70, polling: 80, profile: 112, switchList: 118,
} as const;

/** Polling-rate codes (ORDER.polling) -> Hz. */
export const POLLING_HZ = [8000, 4000, 2000, 1000, 500, 250, 125] as const;
export const PROFILES = 4;

/** Per-key field ids (CMD.key). Fields 0-3 are the keymap layers. deadPress / deadRelease are the
 *  top (trigger) and bottom (bottom-out) dead zones in µm; switchIndex is a position in the
 *  ORDER.switchList reply. */
export const FIELD = {
  layer0: 0, actuation: 4, depth1: 5, mode: 8, action1: 9, stageMask1: 13, holdTime: 19, rtPress: 20, rtRelease: 21,
  deadPress: 22, deadRelease: 23, switchIndex: 25,
} as const;

/** Advanced-key types (low nibble of FIELD.mode). */
export const ADV = { none: 0, dks: 1, multiPoint: 2, modTap: 3, toggle: 4, release: 5, macro: 6, socd: 8, depthDuel: 9 } as const;

/** Lighting settings as the core lays them out (dec_lighting / lighting_merge). */
export interface LightingStruct {
  bitmap: number; brightness: number; effect: number; speed: number; sleep: number; staticColor: number;
  effectColor: number; colors: [number, number, number][];
}
export const LIGHT = { on: 0x01, direction: 0x02, superResponse: 0x10, customEffect: 21 } as const;

/** Touch modes (high nibble of FIELD.mode). */
export const TOUCH = { global: 0, perKey: 1, rapidTrigger: 2 } as const;

/** Telemetry streams (CMD.telemetry). */
export const TELEMETRY = { travelUm: 2, adc: 6, baseline: 8 } as const;

export interface Request {
  /** 64-byte report to send with report id 0. */
  report: Uint8Array;
  cmd: number;
  /** Generic-query order (0 for other commands). */
  order: number;
  /** Bytes to collect for the reply. */
  replySize: number;
}

export interface KeyRecord { key: number; field: number; value: number }

export interface SyncInfo {
  boardId: number; keyType: number; layoutId: number; runMode: number;
  bootloader: boolean; serial: string; firmware: string; buildDate: string;
}

type Fn = (...args: number[]) => number;
type Exports = Record<string, Fn> & { memory: WebAssembly.Memory };

const REQUIRED = [
  "abi_version", "tx_ptr", "rx_ptr", "arg_ptr", "out_ptr", "buf_size",
  "enc_sync", "enc_query", "enc_defkey", "enc_key", "enc_telemetry", "enc_prgb_read", "enc_prgb_write",
  "enc_rgb_live_set", "enc_rgb_live_get", "reply_cmd", "reply_size", "rx_match",
  "dec_sync", "dec_name", "dec_version", "dec_precision", "dec_defkey", "dec_key", "dec_telemetry",
  "dec_prgb", "dec_rgb_live_get", "touch_mode", "adv_type", "with_touch_mode", "prgb_takeover", "matrix_index",
  // v2
  "enc_profile_name", "enc_krgb", "enc_adv_mod_tap", "enc_adv_toggle", "enc_adv_release", "enc_adv_dks",
  "enc_adv_multi_point", "enc_socd", "enc_depth_duel", "dec_value", "dec_profile_name", "dec_lighting",
  "lighting_merge", "dec_krgb", "dec_socd",
  // v3
  "dec_switch_list",
];
const LIGHTING_STRUCT = 128;
const u16 = (v: number) => [v & 0xff, (v >> 8) & 0xff];

const text = (b: Uint8Array) => new TextDecoder().decode(b.subarray(0, b.indexOf(0) < 0 ? b.length : b.indexOf(0))).trim();

export class CoreError extends Error {}

export class AulaCore {
  private readonly x: Exports;
  private readonly size: number;

  private constructor(exports: Exports) {
    this.x = exports;
    const missing = REQUIRED.filter((n) => typeof exports[n] !== "function");
    if (missing.length || !(exports.memory instanceof WebAssembly.Memory)) {
      throw new CoreError(`protocol core is missing exports: ${missing.join(", ") || "memory"}`);
    }
    const v = exports.abi_version();
    if (v !== ABI_VERSION) throw new CoreError(`protocol core ABI ${v}, expected ${ABI_VERSION}`);
    this.size = exports.buf_size();
  }

  /** Load from a URL (browser) or from bytes (Node / tests). The core needs no imports. */
  static async load(source: string | URL | BufferSource): Promise<AulaCore> {
    const bytes = typeof source === "string" || source instanceof URL
      ? await (await fetch(source)).arrayBuffer()
      : source;
    const { instance } = await WebAssembly.instantiate(bytes, {});
    return new AulaCore(instance.exports as unknown as Exports);
  }

  // ---- buffers -----------------------------------------------------------------
  private buf(ptr: number, len: number) { return new Uint8Array(this.x.memory.buffer, ptr, len); }
  private writeArg(bytes: ArrayLike<number>) {
    if (bytes.length > this.size) throw new CoreError("argument too large");
    this.buf(this.x.arg_ptr(), bytes.length).set(bytes);
  }
  private out(len: number) { return this.buf(this.x.out_ptr(), len).slice(); }
  private loadReply(reply: Uint8Array) {
    const rx = this.buf(this.x.rx_ptr(), this.size);
    rx.fill(0);
    rx.set(reply.subarray(0, this.size));
  }
  private check(n: number, what: string) {
    if (n === -1) throw new CoreError(`${what}: bad argument`);
    if (n === -2) throw new CoreError(`${what}: unexpected reply`);
    if (n < 0) throw new CoreError(`${what}: error ${n}`);
    return n;
  }
  private request(n: number, cmd: number, order = 0): Request {
    this.check(n, `encode 0x${cmd.toString(16)}`);
    return { report: this.buf(this.x.tx_ptr(), n).slice(), cmd, order, replySize: this.x.reply_size(cmd) };
  }

  // ---- encoders ------------------------------------------------------------------
  sync() { return this.request(this.x.enc_sync(), CMD.sync); }
  query(order: number, arg?: number) { return this.request(this.x.enc_query(order, arg ?? -1), CMD.generic, order); }
  defkey(rowA: number, rowB: number) { return this.request(this.x.enc_defkey(rowA, rowB), CMD.defkey); }
  /** op 0 = read, 1 = write; at most 14 records. */
  key(op: 0 | 1, records: KeyRecord[]) {
    this.writeArg(records.flatMap((r) => [r.key, r.field, r.value & 0xff, (r.value >> 8) & 0xff]));
    return this.request(this.x.enc_key(op, records.length), CMD.key);
  }
  telemetry(mode: number, half: 1 | 2) { return this.request(this.x.enc_telemetry(mode, half), CMD.telemetry); }
  prgbRead() { return this.request(this.x.enc_prgb_read(), CMD.prgb); }
  prgbWrite(payload: Uint8Array) {
    this.writeArg(payload);
    return this.request(this.x.enc_prgb_write(payload.length), CMD.prgb);
  }
  /** entries: [matrixIndex, r, g, b], at most 14. */
  rgbLiveSet(entries: [number, number, number, number][]) {
    this.writeArg(entries.flat());
    return this.request(this.x.enc_rgb_live_set(entries.length), CMD.rgbLiveSet);
  }
  rgbLiveGet(indices: number[]) {
    this.writeArg(indices);
    return this.request(this.x.enc_rgb_live_get(indices.length), CMD.rgbLiveGet);
  }

  /** op 0 reads profile `profile`'s name, op 1 writes `name` (UTF-8, at most 49 bytes). */
  profileName(op: 0 | 1, profile: number, name = "") {
    const raw = new TextEncoder().encode(name).slice(0, 49);
    this.writeArg(raw);
    return this.request(this.x.enc_profile_name(op, profile, op ? raw.length : 0), CMD.generic, ORDER.profileName);
  }
  /** Saved per-key colours. entries: [keycode, r, g, b], at most 14 (colours ignored when reading). */
  keyColors(op: 0 | 1, entries: [number, number, number, number][]) {
    this.writeArg(entries.flat());
    return this.request(this.x.enc_krgb(op, entries.length), CMD.keyColors);
  }
  modTap(key: number, hold: number, tap: number, holdMs: number) { return this.request(this.x.enc_adv_mod_tap(key, hold, tap, holdMs), CMD.modTap); }
  toggle(key: number, code: number, holdMs: number) { return this.request(this.x.enc_adv_toggle(key, code, holdMs), CMD.toggle); }
  release(key: number, code: number) { return this.request(this.x.enc_adv_release(key, code), CMD.release); }
  dks(key: number, codes: number[], masks: number[], depthUm: number) {
    this.writeArg([...[0, 1, 2, 3].flatMap((i) => u16(codes[i] ?? 0)), ...[0, 1, 2, 3].map((i) => masks[i] ?? 0)]);
    return this.request(this.x.enc_adv_dks(key, depthUm), CMD.dks);
  }
  multiPoint(key: number, codes: number[], depthsUm: number[]) {
    this.writeArg([0, 1, 2].flatMap((i) => u16(codes[i] ?? 0)).concat([0, 1, 2].flatMap((i) => u16(depthsUm[i] ?? 0))));
    return this.request(this.x.enc_adv_multi_point(key), CMD.multiPoint);
  }
  socd(op: 0 | 1, a: number, b: number, mode: number, delay: number) { return this.request(this.x.enc_socd(op, a, b, mode, delay), CMD.socd); }
  depthDuel(a: number, b: number) { return this.request(this.x.enc_depth_duel(a, b), CMD.depthDuel); }

  // ---- replies -------------------------------------------------------------------
  /** Does this incoming report start the reply to `req`? */
  matches(req: Request, report: Uint8Array): boolean {
    this.loadReply(report);
    return this.x.rx_match(req.cmd, req.order) === 1;
  }

  decodeSync(reply: Uint8Array): SyncInfo {
    this.loadReply(reply);
    const o = this.out(this.check(this.x.dec_sync(), "sync"));
    const v = new DataView(o.buffer);
    return {
      boardId: v.getUint32(0, true), keyType: o[4], layoutId: o[5], runMode: o[6], bootloader: o[6] === 0xff,
      serial: text(o.subarray(8, 24)), firmware: text(o.subarray(24, 34)), buildDate: text(o.subarray(34, 45)),
    };
  }
  decodeName(reply: Uint8Array): string {
    this.loadReply(reply);
    return new TextDecoder().decode(this.out(this.check(this.x.dec_name(), "name")));
  }
  decodeVersion(reply: Uint8Array): string {
    this.loadReply(reply);
    const v = this.check(this.x.dec_version(), "version");
    return `${v >> 16}.${(v >> 8) & 0xff}.${v & 0xff}`;
  }
  decodePrecision(reply: Uint8Array) {
    this.loadReply(reply);
    this.check(this.x.dec_precision(), "precision");
    const v = new DataView(this.out(6).buffer);
    return { precisionUm: v.getUint16(0, true), minUm: v.getUint16(2, true), maxUm: v.getUint16(4, true) };
  }
  /** Two matrix rows: [rowIndex, 21 keycodes (0 = none)]. */
  decodeDefkey(reply: Uint8Array): [number, number[]][] {
    this.loadReply(reply);
    const o = this.out(this.check(this.x.dec_defkey(), "defkey"));
    return [[o[0], [...o.subarray(1, 22)]], [o[22], [...o.subarray(23, 44)]]];
  }
  decodeKey(reply: Uint8Array): KeyRecord[] {
    this.loadReply(reply);
    const n = this.check(this.x.dec_key(), "key");
    const o = this.out(n * 4);
    return Array.from({ length: n }, (_, i) => ({ key: o[i * 4], field: o[i * 4 + 1], value: o[i * 4 + 2] | (o[i * 4 + 3] << 8) }));
  }
  /** 63 values (3 rows x 21), row-major. */
  decodeTelemetry(reply: Uint8Array): { mode: number; values: number[] } {
    this.loadReply(reply);
    const mode = this.check(this.x.dec_telemetry(), "telemetry");
    const v = new DataView(this.out(126).buffer);
    return { mode, values: Array.from({ length: 63 }, (_, i) => v.getUint16(i * 2, true)) };
  }
  decodePrgb(reply: Uint8Array): Uint8Array {
    this.loadReply(reply);
    return this.out(this.check(this.x.dec_prgb(), "lighting"));
  }
  decodeRgbLiveGet(reply: Uint8Array, count: number): [number, number, number, number][] {
    this.loadReply(reply);
    const o = this.out(this.check(this.x.dec_rgb_live_get(count), "live colours") * 4);
    return Array.from({ length: count }, (_, i) => [o[i * 4], o[i * 4 + 1], o[i * 4 + 2], o[i * 4 + 3]]);
  }

  /** Value byte of a generic-order reply. */
  decodeValue(reply: Uint8Array, order: number): number {
    this.loadReply(reply);
    return this.check(this.x.dec_value(order), "value");
  }
  decodeProfileName(reply: Uint8Array, profile: number): string {
    this.loadReply(reply);
    return new TextDecoder().decode(this.out(this.check(this.x.dec_profile_name(profile), "profile name")));
  }
  decodeLighting(reply: Uint8Array): LightingStruct {
    this.loadReply(reply);
    const o = this.out(this.check(this.x.dec_lighting(), "lighting"));
    return {
      bitmap: o[0], brightness: o[1], effect: o[2], speed: o[3], sleep: o[4], staticColor: o[5], effectColor: o[6],
      colors: Array.from({ length: 7 }, (_, i) => [o[7 + i * 3], o[8 + i * 3], o[9 + i * 3]] as [number, number, number]),
    };
  }
  /** New lighting payload: `current` (decodePrgb) with `s` applied; unknown flag bits kept. */
  lightingMerge(current: Uint8Array, s: LightingStruct): Uint8Array {
    const a = new Uint8Array(LIGHTING_STRUCT + 28);
    a.set(current.subarray(0, LIGHTING_STRUCT));
    a.set([s.bitmap, s.brightness, s.effect, s.speed, s.sleep, s.staticColor, s.effectColor, ...s.colors.flat()], LIGHTING_STRUCT);
    this.writeArg(a);
    return this.out(this.check(this.x.lighting_merge(current.length), "lighting"));
  }
  decodeKeyColors(reply: Uint8Array): [number, number, number, number][] {
    this.loadReply(reply);
    const n = this.check(this.x.dec_krgb(), "key colours");
    const o = this.out(n * 4);
    return Array.from({ length: n }, (_, i) => [o[i * 4], o[i * 4 + 1], o[i * 4 + 2], o[i * 4 + 3]]);
  }
  /** Switch ids the keyboard supports (order 118), in the order per-key switchIndex refers to. */
  decodeSwitchList(reply: Uint8Array): number[] {
    this.loadReply(reply);
    const n = this.check(this.x.dec_switch_list(), "switch list");
    const v = new DataView(this.out(n * 2).buffer);
    return Array.from({ length: n }, (_, i) => v.getUint16(i * 2, true));
  }
  decodeSocd(reply: Uint8Array) {
    this.loadReply(reply);
    const o = this.out(this.check(this.x.dec_socd(), "socd"));
    return { a: o[0], b: o[1], kind: o[6], mode: o[7], delay: o[8] | (o[9] << 8) };
  }

  // ---- AULA rules ----------------------------------------------------------------
  touchMode(mode: number) { return this.x.touch_mode(mode); }
  advType(mode: number) { return this.x.adv_type(mode); }
  withTouchMode(mode: number, touch: number) { return this.x.with_touch_mode(mode, touch); }
  /** Lighting payload rewritten for live drawing (custom mode, lighting on). */
  prgbTakeover(payload: Uint8Array): Uint8Array {
    this.writeArg(payload);
    this.check(this.x.prgb_takeover(payload.length), "takeover");
    return this.buf(this.x.arg_ptr(), payload.length).slice();
  }
  matrixIndex(row: number, col: number) { return this.x.matrix_index(row, col); }
}
