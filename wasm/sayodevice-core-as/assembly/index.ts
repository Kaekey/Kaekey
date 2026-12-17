// SayoDevice v2 protocol core, ABI v1 (see ../../SAYODEVICE-ABI.md).
// AssemblyScript implementation.
//
// Sans-I/O: builds 1023-byte HID Report ID 0x22 payloads and parses replies for
// SayoDevice Hall-effect keypads (verified on SayoDevice O3C, 0x8089:0x0009).
// No imports, no allocator: everything goes through four fixed 1024-byte buffers,
// so another language (e.g. Rust) can expose the same exports and replace
// public/wasm/sayodevice_core.wasm one-for-one.

const BUF: i32 = 1024;
const TX: usize = memory.data(BUF);
const RX: usize = memory.data(BUF);
const ARG: usize = memory.data(BUF);
const OUT: usize = memory.data(BUF);

const REPORT: i32 = 1023;
const REPORT_ID: i32 = 0x22;
const ECHO: i32 = 0x12;

// Safe, observed/verified opcodes (docs/protocols/sayodevice.md).
// Forbidden commands (Report ID 0x02 firmware flash, bootloader, reboot,
// factory recovery, lock/unlock, calibration/reset_zero_pos) are intentionally absent.
const CMD_DEVICE_INFO: i32 = 0x00;
const CMD_DEVICE_NAME: i32 = 0x01;
const CMD_SYSTEM_INFO: i32 = 0x02;
const CMD_SAVE_ALL: i32 = 0x0d;
const CMD_HALL_INFO_UM: i32 = 0x15;
const CMD_ANALOG_KEY2: i32 = 0x1c;

const SAVE_ALL_MAGIC_LO: i32 = 0x96;
const SAVE_ALL_MAGIC_HI: i32 = 0x72;
const HALL_SUB_TRAVEL_UM: i32 = 0x01;
const STATUS_UTF16: i32 = 0x03; // encoded in byte[4] as 0x03 << 2 = 0x0c

const ANALOG_KEY2_PAYLOAD: i32 = 24;
const MAX_UM: i32 = 10000;

const ERR_ARG: i32 = -1;
const ERR_REPLY: i32 = -2;

// ---- buffer access ---------------------------------------------------------

@inline function tx(i: i32, v: i32): void { store<u8>(TX + <usize>i, <u8>v); }
@inline function rx(i: i32): i32 { return <i32>load<u8>(RX + <usize>i); }
@inline function arg(i: i32): i32 { return <i32>load<u8>(ARG + <usize>i); }
@inline function out(i: i32, v: i32): void { store<u8>(OUT + <usize>i, <u8>v); }
@inline function clearTx(): void { memory.fill(TX, 0, REPORT); }

@inline function argU16(off: i32): i32 {
  return arg(off) | (arg(off + 1) << 8);
}

/** 16-bit LE word sum of [reportId, buf[0], 0, 0, buf[3], buf[4], ...] mod 65536. */
function checksum(ptr: usize, reportId: i32, byteLen: i32): i32 {
  let sum: i32 = (reportId & 0xff) | ((<i32>load<u8>(ptr) & 0xff) << 8);
  for (let i: i32 = 3; i < byteLen; i += 2) {
    const lo: i32 = <i32>load<u8>(ptr + <usize>i);
    const hi: i32 = i + 1 < byteLen ? <i32>load<u8>(ptr + <usize>(i + 1)) : 0;
    sum = (sum + (lo | (hi << 8))) & 0xffff;
  }
  return sum;
}

function finishTx(subLen: i32, status: i32, cmd: i32, index: i32): i32 {
  tx(0, ECHO);
  tx(1, 0);
  tx(2, 0);
  tx(3, subLen & 0xff);
  tx(4, ((subLen >> 8) & 0x03) | ((status & 0x3f) << 2));
  tx(5, cmd & 0xff);
  tx(6, index & 0xff);
  const cs = checksum(TX, REPORT_ID, 3 + subLen);
  tx(1, cs & 0xff);
  tx(2, (cs >> 8) & 0xff);
  return REPORT;
}

/** Verify RX echo, sub-packet bounds, and 16-bit checksum. Returns sub-packet length or ERR_REPLY. */
function validateRx(rxLen: i32, expectedCmd: i32, expectedStatus: i32): i32 {
  if (rxLen < 7 || rxLen > BUF) return ERR_REPLY;
  if (rx(0) != ECHO) return ERR_REPLY;
  const subLen: i32 = rx(3) | ((rx(4) & 0x03) << 8);
  const status: i32 = rx(4) >> 2;
  if (subLen < 4 || 3 + subLen > rxLen) return ERR_REPLY;
  if (rx(5) != expectedCmd || status != expectedStatus) return ERR_REPLY;
  const gotCs: i32 = rx(1) | (rx(2) << 8);
  const expCs: i32 = checksum(RX, REPORT_ID, rxLen);
  if (gotCs != expCs) return ERR_REPLY;
  return subLen;
}

// ---- meta ------------------------------------------------------------------

export function abi_version(): i32 { return 1; }
export function tx_ptr(): i32 { return <i32>TX; }
export function rx_ptr(): i32 { return <i32>RX; }
export function arg_ptr(): i32 { return <i32>ARG; }
export function out_ptr(): i32 { return <i32>OUT; }
export function buf_size(): i32 { return BUF; }
export function report_size(): i32 { return REPORT; }

// ---- rules & matching ------------------------------------------------------

export function rx_match(rxLen: i32, expectedCmd: i32, expectedIndex: i32): i32 {
  if (rxLen < 7 || rxLen > BUF) return 0;
  return rx(0) == ECHO && rx(5) == expectedCmd && rx(6) == expectedIndex ? 1 : 0;
}

export function rt_enabled(rtMode: i32): i32 {
  return rtMode != 0 ? 1 : 0;
}

/** Enable/disable Rapid Trigger while preserving existing non-zero Full Stroke / Speed-Stable level. */
export function with_rt_enabled(rtMode: i32, enabled: i32): i32 {
  if (enabled == 0) return 0;
  return rtMode != 0 ? (rtMode & 0xff) : 2;
}

// ---- encoders (write TX, return 1023 or -1) --------------------------------

export function enc_device_info(): i32 {
  clearTx();
  return finishTx(4, 0, CMD_DEVICE_INFO, 0);
}

export function enc_device_name(): i32 {
  clearTx();
  return finishTx(4, STATUS_UTF16, CMD_DEVICE_NAME, 0);
}

export function enc_system_info(): i32 {
  clearTx();
  return finishTx(4, 0, CMD_SYSTEM_INFO, 0);
}

export function enc_save_all(): i32 {
  clearTx();
  tx(7, SAVE_ALL_MAGIC_LO);
  tx(8, SAVE_ALL_MAGIC_HI);
  return finishTx(6, 0, CMD_SAVE_ALL, 0);
}

export function enc_hall_info_um(keyIndex: i32): i32 {
  if (keyIndex < 0 || keyIndex > 255) return ERR_ARG;
  clearTx();
  tx(7, keyIndex);
  return finishTx(5, 0, CMD_HALL_INFO_UM, HALL_SUB_TRAVEL_UM);
}

export function enc_get_analog_key2(keyIndex: i32): i32 {
  if (keyIndex < 0 || keyIndex > 255) return ERR_ARG;
  clearTx();
  return finishTx(4, 0, CMD_ANALOG_KEY2, keyIndex);
}

/** Encode a 24-byte AnalogKeyInfo2 write from ARG[0..23]. */
export function enc_set_analog_key2(keyIndex: i32): i32 {
  if (keyIndex < 0 || keyIndex > 255) return ERR_ARG;
  const stroke: i32 = arg(8);
  const triggerUm: i32 = argU16(12);
  const releaseUm: i32 = argU16(14);
  const rtTopUm: i32 = argU16(16);
  const rtAreaUm: i32 = argU16(18);
  const rtTriggerUm: i32 = argU16(20);
  const rtReleaseUm: i32 = argU16(22);
  if (stroke <= 0) return ERR_ARG;
  if (triggerUm > MAX_UM || releaseUm > MAX_UM || rtTopUm > MAX_UM || rtAreaUm > MAX_UM
      || rtTriggerUm > MAX_UM || rtReleaseUm > MAX_UM) return ERR_ARG;
  clearTx();
  for (let i: i32 = 0; i < ANALOG_KEY2_PAYLOAD; i++) {
    tx(7 + i, arg(i));
  }
  return finishTx(4 + ANALOG_KEY2_PAYLOAD, 0, CMD_ANALOG_KEY2, keyIndex);
}

// ---- decoders (read RX, write OUT, return byte count or -2) ----------------

/** OUT: modelCode(u16le), ver(u16le), apiCount(u8), apiIds[apiCount]. */
export function dec_device_info(rxLen: i32): i32 {
  const subLen = validateRx(rxLen, CMD_DEVICE_INFO, 0);
  if (subLen < 16) return ERR_REPLY;
  // Report payload starts at byte 7:
  //   7..8: model_code (u16le)
  //   9..10: firmware version (u16le)
  //   11..18: runtime status / cpu load
  //   19..3+subLen-1: supported command ID list
  out(0, rx(7));
  out(1, rx(8));
  out(2, rx(9));
  out(3, rx(10));
  const apiStart: i32 = 19;
  const end: i32 = 3 + subLen;
  const apiCount: i32 = end > apiStart ? end - apiStart : 0;
  if (apiCount > 255 || 5 + apiCount > BUF) return ERR_REPLY;
  out(4, apiCount);
  for (let i: i32 = 0; i < apiCount; i++) {
    out(5 + i, rx(apiStart + i));
  }
  return 5 + apiCount;
}

/** OUT: raw UTF-16LE bytes of the device name. */
export function dec_device_name(rxLen: i32): i32 {
  const subLen = validateRx(rxLen, CMD_DEVICE_NAME, STATUS_UTF16);
  if (subLen < 4) return ERR_REPLY;
  const n: i32 = subLen - 4;
  if (n > BUF) return ERR_REPLY;
  for (let i: i32 = 0; i < n; i++) out(i, rx(7 + i));
  return n;
}

/** OUT: lcdWidth(u16le), lcdHeight(u16le), lcdHz(u16le), vid(u16le), pid(u16le). */
export function dec_system_info(rxLen: i32): i32 {
  const subLen = validateRx(rxLen, CMD_SYSTEM_INFO, 0);
  if (subLen < 20) return ERR_REPLY;
  // bytes 7..12: lcd_width, lcd_height, lcd_refresh_rate
  for (let i: i32 = 0; i < 6; i++) out(i, rx(7 + i));
  // bytes 19..22: vid, pid
  for (let i: i32 = 0; i < 4; i++) out(6 + i, rx(19 + i));
  return 10;
}

/** Returns 1 on valid save ack, -2 otherwise. */
export function dec_save_all(rxLen: i32): i32 {
  const subLen = validateRx(rxLen, CMD_SAVE_ALL, 0);
  if (subLen < 4) return ERR_REPLY;
  return 1;
}

/** OUT: live key travel values as packed u16le micrometers (2 bytes per key). */
export function dec_hall_info_um(rxLen: i32): i32 {
  const subLen = validateRx(rxLen, CMD_HALL_INFO_UM, 0);
  if (subLen < 6 || rx(6) != HALL_SUB_TRAVEL_UM) return ERR_REPLY;
  const n: i32 = subLen - 4;
  if ((n & 1) != 0 || n > BUF) return ERR_REPLY;
  for (let i: i32 = 0; i < n; i++) out(i, rx(7 + i));
  return n;
}

/** OUT: 24-byte AnalogKeyInfo2 record for `expectedIndex`. */
export function dec_analog_key2(rxLen: i32, expectedIndex: i32): i32 {
  if (expectedIndex < 0 || expectedIndex > 255) return ERR_ARG;
  const subLen = validateRx(rxLen, CMD_ANALOG_KEY2, 0);
  if (subLen < 4 + ANALOG_KEY2_PAYLOAD || rx(6) != expectedIndex) return ERR_REPLY;
  for (let i: i32 = 0; i < ANALOG_KEY2_PAYLOAD; i++) out(i, rx(7 + i));
  return ANALOG_KEY2_PAYLOAD;
}
