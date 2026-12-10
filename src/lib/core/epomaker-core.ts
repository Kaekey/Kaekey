// Typed wrapper around the Epomaker RY5088 protocol core (WebAssembly, ABI v1: wasm/EPOMAKER-ABI.md).
//
// This is the only code that knows the ABI. Swapping the core for another
// implementation (e.g. a Rust build) means replacing public/wasm/epomaker_core.wasm;
// nothing else changes. Framework-free and Node-compatible (used by the tests).

import type { Rgb } from "../types.ts";

export const EPOMAKER_ABI_VERSION = 1;

export const TOTAL_MATRIX_SLOTS = 128;
export const STROKE_SCALE = 100; // 0.01 mm per raw unit
export const PROFILES = 4;
export const POLLING_HZ = [8000, 4000, 2000, 1000, 500, 250, 125] as const;

export const SUBOP = {
  actuation: 0,
  release: 1,
  rtPress: 2,
  rtRelease: 3,
  dksStartTravel: 4,
  mtHoldTime: 5,
  bottomDeadzone: 6,
  keyMode: 7,
  dksTriggerModes: 8,
  socdPartner: 9,
  dksBulkModes: 10,
  topDeadzone: 251,
  switchType: 252,
  liveTravel: 254,
} as const;

export const MAG_MODE = {
  normal: 0,
  dks: 2,
  mt: 3,
  tglHold: 4,
  tglTap: 5,
  snap: 7,
} as const;

export const KEY_LIGHT_MODE = {
  off: 0,
  alwaysOn: 1,
  breath: 2,
  neon: 3,
  wave: 4,
  ripple: 5,
  raindrop: 6,
  snake: 7,
  pressAction: 8,
  converge: 9,
  sineWave: 10,
  kaleidoscope: 11,
  lineWave: 12,
  userPicture: 13,
  laser: 14,
  circleWave: 15,
  dazzling: 16,
  rainDown: 17,
  meteor: 18,
  pressActionOff: 19,
  musicFollow3: 20,
  screenColor: 21,
  musicFollow2: 22,
  train: 23,
  fireworks: 24,
  userColor: 25,
} as const;

export const SIDE_LIGHT_MODE = {
  off: 0,
  alwaysOn: 1,
  breath: 2,
  neon: 3,
  wave: 4,
  snake: 5,
} as const;

export const OS_MODE = { win: 0, mac: 1, ios: 2, android: 3 } as const;

export const COMMON_COLORS: readonly Rgb[] = [
  [255, 0, 0],
  [255, 128, 0],
  [255, 255, 0],
  [0, 255, 0],
  [0, 255, 255],
  [0, 0, 255],
  [255, 0, 255],
];

export interface UsbIdentity {
  deviceId: number;
  usbVersion: number;
  supportsLightSync: boolean;
}

export interface FeatureListInfo {
  supported: boolean;
  precisionMm: string;
  supportsGamepad: boolean;
}

export interface EpomakerLightSetting {
  mode: number;
  brightness: number;
  speed: number;
  rgb: Rgb;
  dazzle: boolean;
  option: number;
}

export interface KeyboardOptions {
  osMode: number;
  fnIndex: number;
  antiGhosting: boolean;
  rtStability: number;
  wasdSwap: boolean;
}

export interface SleepTimeSettings {
  btSleepS: number;
  rf24SleepS: number;
  btDeepSleepS: number;
  rf24DeepSleepS: number;
}

type Fn = (...args: number[]) => number;
type Exports = Record<string, Fn> & { memory: WebAssembly.Memory };

const REQUIRED = [
  "abi_version", "tx_ptr", "rx_ptr", "arg_ptr", "out_ptr", "buf_size",
  "mode_rt", "mode_adv", "with_rt", "pack_dks_states", "unpack_dks_state", "bulk_pages",
  "enc_get_usb_version", "enc_get_rf_version", "enc_get_battery", "enc_get_feature_list",
  "enc_get_key_light", "enc_set_key_light", "enc_get_side_light", "enc_set_side_light",
  "enc_get_user_picture", "enc_set_user_picture", "enc_sync_color",
  "enc_get_magnetic_bulk", "enc_set_magnetic_u8", "enc_set_magnetic_u16", "enc_set_magnetic_bytes",
  "enc_get_polling_rate", "enc_set_polling_rate", "enc_get_profile", "enc_set_profile",
  "enc_get_debounce", "enc_set_debounce", "enc_get_kb_options", "enc_set_kb_options",
  "enc_get_sleep_time", "enc_set_sleep_time", "enc_get_auto_os", "enc_set_auto_os",
  "enc_get_key_matrix", "enc_set_key_matrix", "enc_get_fn_matrix", "enc_set_fn_key", "enc_set_fn_key_raw",
  "enc_get_macro_paired256", "enc_set_macro_page",
  "dec_usb_version", "dec_rf_version", "dec_battery", "dec_feature_list",
  "dec_key_light", "dec_side_light", "dec_polling_rate", "dec_profile", "dec_debounce",
  "dec_kb_options", "dec_sleep_time", "dec_auto_os", "dec_live_travel_page",
];

const PRECISION_MAP: Record<number, string> = { 0: "0.01mm", 1: "0.005mm", 2: "0.001mm" };

export class EpomakerCoreError extends Error {}

export class EpomakerCore {
  private readonly x: Exports;
  private readonly size: number;

  private constructor(exports: Exports) {
    this.x = exports;
    const missing = REQUIRED.filter((n) => typeof exports[n] !== "function");
    if (missing.length || !(exports.memory instanceof WebAssembly.Memory)) {
      throw new EpomakerCoreError(`epomaker core is missing exports: ${missing.join(", ") || "memory"}`);
    }
    const v = exports.abi_version();
    if (v !== EPOMAKER_ABI_VERSION) throw new EpomakerCoreError(`epomaker core ABI ${v}, expected ${EPOMAKER_ABI_VERSION}`);
    this.size = exports.buf_size();
  }

  /** Load from a URL (browser) or from bytes (Node / tests). The core needs no imports. */
  static async load(source: string | URL | BufferSource): Promise<EpomakerCore> {
    const bytes = typeof source === "string" || source instanceof URL
      ? await (await fetch(source)).arrayBuffer()
      : source;
    const { instance } = await WebAssembly.instantiate(bytes, {});
    return new EpomakerCore(instance.exports as unknown as Exports);
  }

  // ---- buffers -------------------------------------------------------------
  private buf(ptr: number, len: number) { return new Uint8Array(this.x.memory.buffer, ptr, len); }
  private writeArg(bytes: ArrayLike<number>) {
    if (bytes.length > this.size) throw new EpomakerCoreError("argument too large");
    const dst = this.buf(this.x.arg_ptr(), this.size);
    dst.fill(0);
    dst.set(bytes);
  }
  private out(len: number) { return this.buf(this.x.out_ptr(), len).slice(); }
  private loadReply(reply: Uint8Array) {
    const rx = this.buf(this.x.rx_ptr(), this.size);
    rx.fill(0);
    rx.set(reply.subarray(0, this.size));
  }
  private check(n: number, what: string) {
    if (n === -1) throw new EpomakerCoreError(`${what}: bad argument`);
    if (n === -2) throw new EpomakerCoreError(`${what}: unexpected reply`);
    if (n < 0) throw new EpomakerCoreError(`${what}: error ${n}`);
    return n;
  }
  private takeTx(n: number, what: string): Uint8Array {
    this.check(n, what);
    return this.buf(this.x.tx_ptr(), n).slice();
  }

  // ---- encoders ------------------------------------------------------------
  getUsbVersion() { return this.takeTx(this.x.enc_get_usb_version(), "getUsbVersion"); }
  getRfVersion() { return this.takeTx(this.x.enc_get_rf_version(), "getRfVersion"); }
  getBattery() { return this.takeTx(this.x.enc_get_battery(), "getBattery"); }
  getFeatureList() { return this.takeTx(this.x.enc_get_feature_list(), "getFeatureList"); }

  getKeyLight() { return this.takeTx(this.x.enc_get_key_light(), "getKeyLight"); }
  setKeyLight(s: EpomakerLightSetting) {
    return this.takeTx(
      this.x.enc_set_key_light(s.mode, s.brightness, s.speed, s.rgb[0], s.rgb[1], s.rgb[2], s.dazzle ? 1 : 0, s.option),
      "setKeyLight",
    );
  }
  getSideLight() { return this.takeTx(this.x.enc_get_side_light(), "getSideLight"); }
  setSideLight(s: EpomakerLightSetting) {
    return this.takeTx(
      this.x.enc_set_side_light(s.mode, s.brightness, s.speed, s.rgb[0], s.rgb[1], s.rgb[2], s.dazzle ? 1 : 0, s.option),
      "setSideLight",
    );
  }

  getUserPicture(slot: number, page: number) {
    return this.takeTx(this.x.enc_get_user_picture(slot, page), "getUserPicture");
  }
  /** Encode all 7 SET_USERPIC (0x0C) packets from a 384-byte RGB buffer (128 slots x 3). */
  setUserPicturePackets(rgbBuf: Uint8Array, slot = 0): Uint8Array[] {
    this.writeArg(rgbBuf.subarray(0, TOTAL_MATRIX_SLOTS * 3));
    return Array.from({ length: 7 }, (_, i) => this.takeTx(this.x.enc_set_user_picture(slot, i), "setUserPicture"));
  }
  /** Encode all 7 SYNC_COLOR (0x0F) packets from a 384-byte RGB buffer (128 slots x 3). */
  syncColorPackets(rgbBuf: Uint8Array): Uint8Array[] {
    this.writeArg(rgbBuf.subarray(0, TOTAL_MATRIX_SLOTS * 3));
    return Array.from({ length: 7 }, (_, i) => this.takeTx(this.x.enc_sync_color(i), "syncColor"));
  }

  getMagneticBulk(subOp: number, page: number) {
    return this.takeTx(this.x.enc_get_magnetic_bulk(subOp, page), "getMagneticBulk");
  }
  setMagneticU8(subOp: number, slot: number, val: number, save = false) {
    return this.takeTx(this.x.enc_set_magnetic_u8(subOp, slot, val, save ? 1 : 0), "setMagneticU8");
  }
  setMagneticU16(subOp: number, slot: number, val: number, save = false) {
    return this.takeTx(this.x.enc_set_magnetic_u16(subOp, slot, val, save ? 1 : 0), "setMagneticU16");
  }
  setMagneticBytes(subOp: number, slot: number, bytes: ArrayLike<number>, save = false) {
    this.writeArg(bytes);
    return this.takeTx(this.x.enc_set_magnetic_bytes(subOp, slot, bytes.length, save ? 1 : 0), "setMagneticBytes");
  }

  getPollingRate() { return this.takeTx(this.x.enc_get_polling_rate(), "getPollingRate"); }
  setPollingRate(rateCode: number) { return this.takeTx(this.x.enc_set_polling_rate(rateCode), "setPollingRate"); }
  getProfile() { return this.takeTx(this.x.enc_get_profile(), "getProfile"); }
  setProfile(profile: number) { return this.takeTx(this.x.enc_set_profile(profile), "setProfile"); }
  getDebounce() { return this.takeTx(this.x.enc_get_debounce(), "getDebounce"); }
  setDebounce(level: number) { return this.takeTx(this.x.enc_set_debounce(level), "setDebounce"); }
  getKbOptions() { return this.takeTx(this.x.enc_get_kb_options(), "getKbOptions"); }
  setKbOptions(opts: KeyboardOptions) {
    return this.takeTx(
      this.x.enc_set_kb_options(opts.osMode, opts.fnIndex, opts.antiGhosting ? 1 : 0, opts.rtStability, opts.wasdSwap ? 1 : 0),
      "setKbOptions",
    );
  }
  getSleepTime() { return this.takeTx(this.x.enc_get_sleep_time(), "getSleepTime"); }
  setSleepTime(s: SleepTimeSettings) {
    return this.takeTx(
      this.x.enc_set_sleep_time(s.btSleepS, s.rf24SleepS, s.btDeepSleepS, s.rf24DeepSleepS),
      "setSleepTime",
    );
  }
  getAutoOs() { return this.takeTx(this.x.enc_get_auto_os(), "getAutoOs"); }
  setAutoOs(enabled: boolean) { return this.takeTx(this.x.enc_set_auto_os(enabled ? 1 : 0), "setAutoOs"); }

  getKeyMatrix(profile: number, layer: number, page: number) {
    return this.takeTx(this.x.enc_get_key_matrix(profile, layer, page), "getKeyMatrix");
  }
  setKeyMatrix(
    profile: number, slot: number, layer: number, save: boolean,
    b0: number, b1: number, b2: number, b3: number, dataLen = 0,
  ) {
    return this.takeTx(
      this.x.enc_set_key_matrix(profile, slot, layer, save ? 1 : 0, b0, b1, b2, b3, dataLen),
      "setKeyMatrix",
    );
  }
  getFnMatrix(sysCode: number, fnLayer: number, page: number) {
    return this.takeTx(this.x.enc_get_fn_matrix(sysCode, fnLayer, page), "getFnMatrix");
  }
  setFnKey(sysCode: number, fnLayer: number, slot: number, modMask: number, hidCode: number) {
    return this.takeTx(this.x.enc_set_fn_key(sysCode, fnLayer, slot, modMask, hidCode), "setFnKey");
  }
  setFnKeyRaw(sysCode: number, fnLayer: number, slot: number, b0: number, b1: number, b2: number, b3: number) {
    return this.takeTx(this.x.enc_set_fn_key_raw(sysCode, fnLayer, slot, b0, b1, b2, b3), "setFnKeyRaw");
  }
  getMacroPaired256(slot: number, pktIdx: number) {
    return this.takeTx(this.x.enc_get_macro_paired256(slot, pktIdx), "getMacroPaired256");
  }
  setMacroPackets(slot: number, raw256: Uint8Array): Uint8Array[] {
    this.writeArg(raw256.subarray(0, 256));
    return Array.from({ length: 5 }, (_, p) => this.takeTx(this.x.enc_set_macro_page(slot, p), "setMacroPage"));
  }

  // ---- decoders ------------------------------------------------------------
  decodeUsbVersion(reply: Uint8Array): UsbIdentity {
    this.loadReply(reply);
    const o = this.out(this.check(this.x.dec_usb_version(), "usbVersion"));
    const v = new DataView(o.buffer);
    return { deviceId: v.getUint32(0, true), usbVersion: v.getUint16(4, true), supportsLightSync: o[6] === 1 };
  }
  decodeRfVersion(reply: Uint8Array): number | null {
    this.loadReply(reply);
    const ver = this.x.dec_rf_version();
    return ver > 0 ? ver : null;
  }
  decodeBattery(reply: Uint8Array): number | null {
    this.loadReply(reply);
    const pct = this.x.dec_battery();
    return pct >= 0 ? pct : null;
  }
  decodeFeatureList(reply: Uint8Array): FeatureListInfo {
    this.loadReply(reply);
    const o = this.out(this.check(this.x.dec_feature_list(), "featureList"));
    return {
      supported: o[0] === 1,
      precisionMm: o[0] === 1 ? (PRECISION_MAP[o[1]] ?? "unknown") : "0.01mm",
      supportsGamepad: o[2] === 1,
    };
  }
  decodeKeyLight(reply: Uint8Array): EpomakerLightSetting {
    this.loadReply(reply);
    const o = this.out(this.check(this.x.dec_key_light(), "keyLight"));
    return { mode: o[0], brightness: o[1], speed: o[2], rgb: [o[3], o[4], o[5]], dazzle: o[6] === 1, option: o[7] };
  }
  decodeSideLight(reply: Uint8Array): EpomakerLightSetting {
    this.loadReply(reply);
    const o = this.out(this.check(this.x.dec_side_light(), "sideLight"));
    return { mode: o[0], brightness: o[1], speed: o[2], rgb: [o[3], o[4], o[5]], dazzle: o[6] === 1, option: o[7] };
  }
  decodePollingRate(reply: Uint8Array): number | null {
    this.loadReply(reply);
    const code = this.x.dec_polling_rate();
    return code >= 0 && code < POLLING_HZ.length ? POLLING_HZ[code] : null;
  }
  decodeProfile(reply: Uint8Array): number {
    this.loadReply(reply);
    return this.check(this.x.dec_profile(), "profile");
  }
  decodeDebounce(reply: Uint8Array): number {
    this.loadReply(reply);
    return this.check(this.x.dec_debounce(), "debounce");
  }
  decodeKbOptions(reply: Uint8Array): KeyboardOptions {
    this.loadReply(reply);
    const o = this.out(this.check(this.x.dec_kb_options(), "kbOptions"));
    return { osMode: o[0], fnIndex: o[1], antiGhosting: o[2] === 1, rtStability: o[3], wasdSwap: o[4] === 1 };
  }
  decodeSleepTime(reply: Uint8Array): SleepTimeSettings {
    this.loadReply(reply);
    const o = this.out(this.check(this.x.dec_sleep_time(), "sleepTime"));
    const v = new DataView(o.buffer);
    return {
      btSleepS: v.getUint16(0, true),
      rf24SleepS: v.getUint16(2, true),
      btDeepSleepS: v.getUint16(4, true),
      rf24DeepSleepS: v.getUint16(6, true),
    };
  }
  decodeAutoOs(reply: Uint8Array): boolean | null {
    this.loadReply(reply);
    const v = this.x.dec_auto_os();
    return v >= 0 ? v === 1 : null;
  }
  /** Decode one 64-byte live-travel page; returns 64 zero bytes if the reply was a command echo. */
  decodeLiveTravelPage(reply: Uint8Array, pageIdx: number): Uint8Array {
    this.loadReply(reply);
    this.check(this.x.dec_live_travel_page(pageIdx), "liveTravelPage");
    return this.out(64);
  }
  /** Decode one 64-byte live-travel page, returning null on command echoes or out-of-range/corrupt packets
   *  so callers skip the missed frame rather than fabricating 0.00 mm key releases. */
  decodeLiveTravelPageSafe(reply: Uint8Array, pageIdx: number): Uint8Array | null {
    if (reply.length < 64) return null;
    this.loadReply(reply);
    const n = this.check(this.x.dec_live_travel_page(pageIdx), "liveTravelPage");
    if (n === 0) return null;
    const out = this.out(64);
    for (let i = 0; i < 64; i += 2) {
      const raw = out[i] | (out[i + 1] << 8);
      if (raw > 600) return null; // >6.00 mm is physically impossible -> stray/echo/corrupt report
    }
    return out;
  }

  // ---- rules ---------------------------------------------------------------
  modeRt(modeByte: number): boolean { return this.x.mode_rt(modeByte) === 1; }
  modeAdv(modeByte: number): number { return this.x.mode_adv(modeByte); }
  withRt(modeByte: number, rt: boolean): number { return this.x.with_rt(modeByte, rt ? 1 : 0); }
  packDksStates(states: [number, number, number, number]): number {
    return this.check(this.x.pack_dks_states(states[0], states[1], states[2], states[3]), "packDksStates");
  }
  unpackDksStates(packed: number): [number, number, number, number] {
    return [
      this.x.unpack_dks_state(packed, 0),
      this.x.unpack_dks_state(packed, 1),
      this.x.unpack_dks_state(packed, 2),
      this.x.unpack_dks_state(packed, 3),
    ];
  }
  bulkPages(subOp: number): number { return this.x.bulk_pages(subOp); }
}
