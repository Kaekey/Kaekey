// Typed wrapper around the SayoDevice v2 protocol core (WebAssembly, ABI v1: wasm/SAYODEVICE-ABI.md).
//
// This is the only code that knows the ABI. Swapping the core for another
// implementation (e.g. a Rust build) means replacing public/wasm/sayodevice_core.wasm;
// nothing else changes. Framework-free and Node-compatible (used by the tests).

export const SAYODEVICE_ABI_VERSION = 1;
export const SAYO_REPORT_ID = 0x22;
export const SAYO_REPORT_SIZE = 1023;
export const SAYO_ANALOG_KEY2_BYTES = 24;

export const CMD = {
  deviceInfo: 0x00,
  deviceName: 0x01,
  systemInfo: 0x02,
  saveAll: 0x0d,
  hallInfoUm: 0x15,
  analogKey2: 0x1c,
} as const;

export const HALL_SUB = {
  travelUm: 0x01,
} as const;

export interface SayoRequest {
  /** 1023-byte report payload to send with Report ID 0x22. */
  report: Uint8Array;
  cmd: number;
  index: number;
}

export interface SayoDeviceInfo {
  modelCode: number;
  firmwareVersion: number;
  apiList: number[];
}

export interface SayoSystemInfo {
  lcdWidth: number;
  lcdHeight: number;
  lcdHz: number;
  vid: number;
  pid: number;
}

/** 24-byte AnalogKeyInfo2 record (docs/protocols/sayodevice.md#0x1c-analog-key-analogkeyinfo2-payload-layout). */
export interface AnalogKeyRecord {
  rawData: number;
  rawUm: number;
  zeroPos: number;
  maxValue: number;
  stroke: number;
  rtMode: number;
  polar: number;
  switchType: number;
  triggerLevel: number;
  releaseLevel: number;
  rapidTriggerTop: number;
  rapidTriggerArea: number;
  rapidTriggerLevel: number;
  rapidReleaseLevel: number;
}

type Fn = (...args: number[]) => number;
type Exports = Record<string, Fn> & { memory: WebAssembly.Memory };

const REQUIRED = [
  "abi_version", "tx_ptr", "rx_ptr", "arg_ptr", "out_ptr", "buf_size", "report_size",
  "rx_match", "rt_enabled", "with_rt_enabled",
  "enc_device_info", "enc_device_name", "enc_system_info", "enc_save_all",
  "enc_hall_info_um", "enc_get_analog_key2", "enc_set_analog_key2",
  "dec_device_info", "dec_device_name", "dec_system_info", "dec_save_all",
  "dec_hall_info_um", "dec_analog_key2",
];

const u16le = (b: Uint8Array, off: number) => b[off] | (b[off + 1] << 8);
const putU16le = (b: Uint8Array, off: number, v: number) => {
  b[off] = v & 0xff;
  b[off + 1] = (v >> 8) & 0xff;
};

export class SayoCoreError extends Error {}

export class SayoDeviceCore {
  private readonly x: Exports;
  private readonly size: number;

  private constructor(exports: Exports) {
    this.x = exports;
    const missing = REQUIRED.filter((n) => typeof exports[n] !== "function");
    if (missing.length || !(exports.memory instanceof WebAssembly.Memory)) {
      throw new SayoCoreError(`sayodevice core is missing exports: ${missing.join(", ") || "memory"}`);
    }
    const v = exports.abi_version();
    if (v !== SAYODEVICE_ABI_VERSION) {
      throw new SayoCoreError(`sayodevice core ABI ${v}, expected ${SAYODEVICE_ABI_VERSION}`);
    }
    this.size = exports.buf_size();
    if (this.size < SAYO_REPORT_SIZE) {
      throw new SayoCoreError(`sayodevice core buf_size ${this.size} < ${SAYO_REPORT_SIZE}`);
    }
  }

  /** Load from a URL (browser) or from bytes (Node / tests). The core needs no imports. */
  static async load(source: string | URL | BufferSource): Promise<SayoDeviceCore> {
    const bytes = typeof source === "string" || source instanceof URL
      ? await (await fetch(source)).arrayBuffer()
      : source;
    const { instance } = await WebAssembly.instantiate(bytes, {});
    return new SayoDeviceCore(instance.exports as unknown as Exports);
  }

  // ---- buffers -------------------------------------------------------------

  private buf(ptr: number, len: number) { return new Uint8Array(this.x.memory.buffer, ptr, len); }
  private writeArg(bytes: ArrayLike<number>) {
    if (bytes.length > this.size) throw new SayoCoreError("argument too large");
    this.buf(this.x.arg_ptr(), bytes.length).set(bytes);
  }
  private tx(len: number) { return this.buf(this.x.tx_ptr(), len).slice(); }
  private out(len: number) { return this.buf(this.x.out_ptr(), len).slice(); }
  private loadReply(reply: Uint8Array) {
    if (reply.length > this.size) throw new SayoCoreError(`reply too large (${reply.length} B)`);
    this.buf(this.x.rx_ptr(), reply.length).set(reply);
    return reply.length;
  }
  private check(r: number, what: string): number {
    if (r >= 0) return r;
    throw new SayoCoreError(r === -1 ? `${what}: bad argument` : `${what}: invalid reply`);
  }

  // ---- matching & rules ----------------------------------------------------

  matches(req: SayoRequest, report: Uint8Array): boolean {
    if (report.length > this.size) return false;
    const n = this.loadReply(report);
    return this.x.rx_match(n, req.cmd, req.index) === 1;
  }

  rtEnabled(rtMode: number): boolean {
    return this.x.rt_enabled(rtMode) === 1;
  }

  withRtEnabled(rtMode: number, enabled: boolean): number {
    return this.x.with_rt_enabled(rtMode, enabled ? 1 : 0);
  }

  // ---- encoders ------------------------------------------------------------

  deviceInfo(): SayoRequest {
    const n = this.check(this.x.enc_device_info(), "enc_device_info");
    return { report: this.tx(n), cmd: CMD.deviceInfo, index: 0 };
  }

  deviceName(): SayoRequest {
    const n = this.check(this.x.enc_device_name(), "enc_device_name");
    return { report: this.tx(n), cmd: CMD.deviceName, index: 0 };
  }

  systemInfo(): SayoRequest {
    const n = this.check(this.x.enc_system_info(), "enc_system_info");
    return { report: this.tx(n), cmd: CMD.systemInfo, index: 0 };
  }

  saveAll(): SayoRequest {
    const n = this.check(this.x.enc_save_all(), "enc_save_all");
    return { report: this.tx(n), cmd: CMD.saveAll, index: 0 };
  }

  hallInfoUm(keyIndex = 0): SayoRequest {
    const n = this.check(this.x.enc_hall_info_um(keyIndex), "enc_hall_info_um");
    return { report: this.tx(n), cmd: CMD.hallInfoUm, index: HALL_SUB.travelUm };
  }

  getAnalogKey2(keyIndex: number): SayoRequest {
    const n = this.check(this.x.enc_get_analog_key2(keyIndex), "enc_get_analog_key2");
    return { report: this.tx(n), cmd: CMD.analogKey2, index: keyIndex };
  }

  setAnalogKey2(keyIndex: number, rec: AnalogKeyRecord): SayoRequest {
    const arg = new Uint8Array(SAYO_ANALOG_KEY2_BYTES);
    putU16le(arg, 0, rec.rawData);
    putU16le(arg, 2, rec.rawUm);
    putU16le(arg, 4, rec.zeroPos);
    putU16le(arg, 6, rec.maxValue);
    arg[8] = rec.stroke & 0xff;
    arg[9] = rec.rtMode & 0xff;
    arg[10] = rec.polar & 0xff;
    arg[11] = rec.switchType & 0xff;
    putU16le(arg, 12, rec.triggerLevel);
    putU16le(arg, 14, rec.releaseLevel);
    putU16le(arg, 16, rec.rapidTriggerTop);
    putU16le(arg, 18, rec.rapidTriggerArea);
    putU16le(arg, 20, rec.rapidTriggerLevel);
    putU16le(arg, 22, rec.rapidReleaseLevel);
    this.writeArg(arg);
    const n = this.check(this.x.enc_set_analog_key2(keyIndex), "enc_set_analog_key2");
    return { report: this.tx(n), cmd: CMD.analogKey2, index: keyIndex };
  }

  // ---- decoders ------------------------------------------------------------

  decodeDeviceInfo(reply: Uint8Array): SayoDeviceInfo {
    const n = this.check(this.x.dec_device_info(this.loadReply(reply)), "dec_device_info");
    const b = this.out(n);
    const apiCount = b[4];
    const apiList: number[] = [];
    for (let i = 0; i < apiCount; i++) apiList.push(b[5 + i]);
    return {
      modelCode: u16le(b, 0),
      firmwareVersion: u16le(b, 2),
      apiList,
    };
  }

  decodeDeviceName(reply: Uint8Array): string {
    const n = this.check(this.x.dec_device_name(this.loadReply(reply)), "dec_device_name");
    const b = this.out(n);
    let end = b.length;
    for (let i = 0; i + 1 < b.length; i += 2) {
      if (b[i] === 0 && b[i + 1] === 0) { end = i; break; }
    }
    return new TextDecoder("utf-16le").decode(b.subarray(0, end)).trim();
  }

  decodeSystemInfo(reply: Uint8Array): SayoSystemInfo {
    const n = this.check(this.x.dec_system_info(this.loadReply(reply)), "dec_system_info");
    const b = this.out(n);
    return {
      lcdWidth: u16le(b, 0),
      lcdHeight: u16le(b, 2),
      lcdHz: u16le(b, 4),
      vid: u16le(b, 6),
      pid: u16le(b, 8),
    };
  }

  decodeSaveAll(reply: Uint8Array): void {
    this.check(this.x.dec_save_all(this.loadReply(reply)), "dec_save_all");
  }

  /** Live key travel in micrometers for each analog key (index 0, 1, 2, ...). */
  decodeHallInfoUm(reply: Uint8Array): number[] {
    const n = this.check(this.x.dec_hall_info_um(this.loadReply(reply)), "dec_hall_info_um");
    const b = this.out(n);
    const vals: number[] = [];
    for (let i = 0; i + 1 < b.length; i += 2) vals.push(u16le(b, i));
    return vals;
  }

  decodeAnalogKey2(reply: Uint8Array, expectedIndex: number): AnalogKeyRecord {
    const n = this.check(this.x.dec_analog_key2(this.loadReply(reply), expectedIndex), "dec_analog_key2");
    const b = this.out(n);
    return {
      rawData: u16le(b, 0),
      rawUm: u16le(b, 2),
      zeroPos: u16le(b, 4),
      maxValue: u16le(b, 6),
      stroke: b[8],
      rtMode: b[9],
      polar: b[10],
      switchType: b[11],
      triggerLevel: u16le(b, 12),
      releaseLevel: u16le(b, 14),
      rapidTriggerTop: u16le(b, 16),
      rapidTriggerArea: u16le(b, 18),
      rapidTriggerLevel: u16le(b, 20),
      rapidReleaseLevel: u16le(b, 22),
    };
  }
}
