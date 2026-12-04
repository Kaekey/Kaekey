// Epomaker RY5088 protocol core, ABI v1 (see ../../EPOMAKER-ABI.md).
// AssemblyScript implementation.
//
// Sans-I/O: builds 64-byte HID feature reports and parses replies for Epomaker
// Hall-effect keyboards (G84 HE JIS, device ID 3703). No imports, no allocator:
// everything goes through four fixed 512-byte buffers, so another language (e.g. Rust)
// can expose the same exports and replace public/wasm/epomaker_core.wasm one-for-one.

const BUF: i32 = 512;
const TX: usize = memory.data(BUF);
const RX: usize = memory.data(BUF);
const ARG: usize = memory.data(BUF);
const OUT: usize = memory.data(BUF);

const REPORT: i32 = 64;
const TOTAL_SLOTS: i32 = 128;
const SYNC_BYTES: i32 = 384; // 128 * 3
const USERPIC_LAST_LEN: i32 = 42; // 378 - 6 * 56
const MAX_KEY_BRIGHTNESS: i32 = 4;
const MAX_KEY_SPEED: i32 = 4;
const MAX_SIDE_BRIGHTNESS: i32 = 4;
const MAX_SIDE_SPEED: i32 = 3;
const MAX_MACRO_SLOTS: i32 = 15;

// Opcodes (safe, reversible & read-only only; destructive opcodes excluded)
const CMD_SET_REPORT_RATE: i32 = 0x03;
const CMD_SET_PROFILE: i32 = 0x04;
const CMD_SET_DEBOUNCE: i32 = 0x06;
const CMD_SET_LEDPARAM: i32 = 0x07;
const CMD_SET_SLEDPARAM: i32 = 0x08;
const CMD_SET_KB_OPTION: i32 = 0x09;
const CMD_SET_KEYMATRIX: i32 = 0x0a;
const CMD_SET_MACRO: i32 = 0x0b;
const CMD_SET_USERPIC: i32 = 0x0c;
const CMD_SYNC_COLOR: i32 = 0x0f;
const CMD_SET_FN: i32 = 0x10;
const CMD_SET_SLEEP_TIME: i32 = 0x11;
const CMD_SET_AUTO_OS: i32 = 0x17;
const CMD_SET_MAGNETIC: i32 = 0x65;
const CMD_GET_RF_VERSION: i32 = 0x80;
const CMD_GET_BATTERY: i32 = 0x82;
const CMD_GET_REPORT_RATE: i32 = 0x83;
const CMD_GET_PROFILE: i32 = 0x84;
const CMD_GET_DEBOUNCE: i32 = 0x86;
const CMD_GET_LEDPARAM: i32 = 0x87;
const CMD_GET_SLEDPARAM: i32 = 0x88;
const CMD_GET_KB_OPTION: i32 = 0x89;
const CMD_GET_KEYMATRIX: i32 = 0x8a;
const CMD_GET_MACRO: i32 = 0x8b;
const CMD_GET_USERPIC: i32 = 0x8c;
const CMD_GET_USB_VERSION: i32 = 0x8f;
const CMD_GET_FN: i32 = 0x90;
const CMD_GET_SLEEP_TIME: i32 = 0x91;
const CMD_GET_AUTO_OS: i32 = 0x97;
const CMD_GET_MAGNETIC: i32 = 0xe5;
const CMD_GET_FEATURE_LIST: i32 = 0xe6;

// Key light modes needing special flags
const MODE_USER_PICTURE: i32 = 13;
const MODE_MUSIC_FOLLOW_3: i32 = 20;
const MODE_SCREEN_COLOR: i32 = 21;
const MODE_MUSIC_FOLLOW_2: i32 = 22;
const SIDE_MODE_NEON: i32 = 3;

const COLOR_FLAG_NORMAL: i32 = 7;
const COLOR_FLAG_DAZZLE: i32 = 8;

const ERR_ARG: i32 = -1;
const ERR_REPLY: i32 = -2;

// ---- buffer access ---------------------------------------------------------

@inline function tx(i: i32, v: i32): void { store<u8>(TX + <usize>i, <u8>v); }
@inline function rx(i: i32): i32 { return <i32>load<u8>(RX + <usize>i); }
@inline function arg(i: i32): i32 { return <i32>load<u8>(ARG + <usize>i); }
@inline function out(i: i32, v: i32): void { store<u8>(OUT + <usize>i, <u8>v); }
@inline function clearTx(): void { memory.fill(TX, 0, REPORT); }

function finishBit7(): i32 {
  let sum: i32 = 0;
  for (let i = 0; i < 7; i++) sum += <i32>load<u8>(TX + <usize>i);
  tx(7, (255 - (sum & 0xff)) & 0xff);
  return REPORT;
}

function finishBit8(): i32 {
  let sum: i32 = 0;
  for (let i = 0; i < 8; i++) sum += <i32>load<u8>(TX + <usize>i);
  tx(8, (255 - (sum & 0xff)) & 0xff);
  return REPORT;
}

@inline function commonR(idx: i32): i32 {
  return idx == 0 || idx == 1 || idx == 2 || idx == 6 ? 255 : 0;
}
@inline function commonG(idx: i32): i32 {
  if (idx == 1) return 128;
  return idx == 2 || idx == 3 || idx == 4 ? 255 : 0;
}
@inline function commonB(idx: i32): i32 {
  return idx == 4 || idx == 5 || idx == 6 ? 255 : 0;
}

// ---- meta ------------------------------------------------------------------

export function abi_version(): i32 { return 1; }
export function tx_ptr(): i32 { return <i32>TX; }
export function rx_ptr(): i32 { return <i32>RX; }
export function arg_ptr(): i32 { return <i32>ARG; }
export function out_ptr(): i32 { return <i32>OUT; }
export function buf_size(): i32 { return BUF; }

// ---- rules -----------------------------------------------------------------

export function mode_rt(modeByte: i32): i32 { return (modeByte & 0x80) != 0 ? 1 : 0; }
export function mode_adv(modeByte: i32): i32 { return modeByte & 0x7f; }
export function with_rt(modeByte: i32, rt: i32): i32 { return (modeByte & 0x7f) | (rt != 0 ? 0x80 : 0); }

export function pack_dks_states(s0: i32, s1: i32, s2: i32, s3: i32): i32 {
  if (s0 < 0 || s0 > 3 || s1 < 0 || s1 > 3 || s2 < 0 || s2 > 3 || s3 < 0 || s3 > 3) return ERR_ARG;
  return (s0 & 3) | ((s1 & 3) << 2) | ((s2 & 3) << 4) | ((s3 & 3) << 6);
}

export function unpack_dks_state(packed: i32, idx: i32): i32 {
  if (idx < 0 || idx > 3) return ERR_ARG;
  return (packed >> (idx * 2)) & 3;
}

export function bulk_pages(subOp: i32): i32 {
  if (subOp == 5 || subOp == 7 || subOp == 9 || subOp == 251 || subOp == 252) return 2;
  if (subOp == 10) return 8;
  return 4;
}

// ---- encoders: diagnostics -------------------------------------------------

export function enc_get_usb_version(): i32 {
  clearTx(); tx(0, CMD_GET_USB_VERSION); return finishBit7();
}

export function enc_get_rf_version(): i32 {
  clearTx(); tx(0, CMD_GET_RF_VERSION); return finishBit7();
}

export function enc_get_battery(): i32 {
  clearTx(); tx(0, CMD_GET_BATTERY); return finishBit7();
}

export function enc_get_feature_list(): i32 {
  clearTx(); tx(0, CMD_GET_FEATURE_LIST); return finishBit7();
}

// ---- encoders: lighting ----------------------------------------------------

export function enc_get_key_light(): i32 {
  clearTx(); tx(0, CMD_GET_LEDPARAM); return finishBit7();
}

export function enc_set_key_light(
  mode: i32, brightness: i32, speed: i32, r: i32, g: i32, b: i32, dazzle: i32, option: i32,
): i32 {
  if (mode < 0 || mode > 25 || brightness < 0 || brightness > MAX_KEY_BRIGHTNESS
      || speed < 0 || speed > MAX_KEY_SPEED || option < 0 || option > 15
      || r < 0 || r > 255 || g < 0 || g > 255 || b < 0 || b > 255) return ERR_ARG;

  let wr = r, wg = g, wb = b;
  if (wr == 255 && wg == 255 && wb == 255) { wr = 250; wg = 255; wb = 250; }

  let flags: i32;
  if (mode == MODE_USER_PICTURE) {
    flags = (option << 4) & 0xff;
    wr = 0; wg = 200; wb = 200;
  } else if (mode == MODE_MUSIC_FOLLOW_2 || mode == MODE_MUSIC_FOLLOW_3) {
    flags = ((option << 4) | (dazzle != 0 ? 0 : 4)) & 0xff;
  } else if (mode == MODE_SCREEN_COLOR) {
    flags = 0;
  } else {
    flags = ((option << 4) | (dazzle != 0 ? COLOR_FLAG_DAZZLE : COLOR_FLAG_NORMAL)) & 0xff;
  }

  clearTx();
  tx(0, CMD_SET_LEDPARAM);
  tx(1, mode);
  tx(2, MAX_KEY_SPEED - speed);
  tx(3, brightness);
  tx(4, flags);
  tx(5, wr);
  tx(6, wg);
  tx(7, wb);
  return finishBit8();
}

export function enc_get_side_light(): i32 {
  clearTx(); tx(0, CMD_GET_SLEDPARAM); return finishBit7();
}

export function enc_set_side_light(
  mode: i32, brightness: i32, speed: i32, r: i32, g: i32, b: i32, dazzle: i32, option: i32,
): i32 {
  if (mode < 0 || mode > 5 || brightness < 0 || brightness > MAX_SIDE_BRIGHTNESS
      || speed < 0 || speed > MAX_SIDE_SPEED || option < 0 || option > 15
      || r < 0 || r > 255 || g < 0 || g > 255 || b < 0 || b > 255) return ERR_ARG;

  let wr = r, wg = g, wb = b;
  if (wr == 255 && wg == 255 && wb == 255) { wr = 250; wg = 255; wb = 250; }

  const flags = mode == SIDE_MODE_NEON
    ? COLOR_FLAG_DAZZLE
    : ((option << 4) | (dazzle != 0 ? COLOR_FLAG_DAZZLE : COLOR_FLAG_NORMAL)) & 0xff;

  clearTx();
  tx(0, CMD_SET_SLEDPARAM);
  tx(1, mode);
  tx(2, speed); // side light speed is NOT inverted
  tx(3, brightness);
  tx(4, flags);
  tx(5, wr);
  tx(6, wg);
  tx(7, wb);
  return finishBit8();
}

export function enc_get_user_picture(slot: i32, page: i32): i32 {
  if (slot < 0 || slot > 4 || page < 0 || page > 5) return ERR_ARG;
  clearTx();
  tx(0, CMD_GET_USERPIC);
  tx(1, slot);
  tx(2, 0xff);
  tx(3, page);
  return finishBit7();
}

/** ARG[0..384) = flat RGB buffer (128 slots x 3). Encodes packet `pktIdx` (0..6). */
export function enc_set_user_picture(slot: i32, pktIdx: i32): i32 {
  if (slot < 0 || slot > 4 || pktIdx < 0 || pktIdx > 6) return ERR_ARG;
  clearTx();
  tx(0, CMD_SET_USERPIC);
  tx(1, slot);
  tx(2, 0xff);
  tx(3, pktIdx);
  tx(4, pktIdx == 6 ? USERPIC_LAST_LEN : 56);
  tx(5, pktIdx == 6 ? 1 : 0);
  const start = pktIdx * 56;
  let avail = SYNC_BYTES - start;
  if (avail > 56) avail = 56;
  for (let i = 0; i < avail; i++) tx(8 + i, arg(start + i));
  return finishBit7();
}

/** ARG[0..384) = flat RGB buffer (128 slots x 3). Encodes live sync packet `pktIdx` (0..6). */
export function enc_sync_color(pktIdx: i32): i32 {
  if (pktIdx < 0 || pktIdx > 6) return ERR_ARG;
  clearTx();
  tx(0, CMD_SYNC_COLOR);
  tx(1, 1);
  tx(2, pktIdx);
  tx(3, 56);
  tx(4, pktIdx == 6 ? 1 : 0);
  const start = pktIdx * 56;
  let avail = SYNC_BYTES - start;
  if (avail > 56) avail = 56;
  for (let i = 0; i < avail; i++) tx(8 + i, arg(start + i));
  return finishBit7();
}

// ---- encoders: magnetic / Hall-effect --------------------------------------

export function enc_get_magnetic_bulk(subOp: i32, page: i32): i32 {
  const maxPages = bulk_pages(subOp);
  if (subOp < 0 || subOp > 255 || page < 0 || page >= maxPages) return ERR_ARG;
  clearTx();
  tx(0, CMD_GET_MAGNETIC);
  tx(1, subOp);
  tx(2, 1);
  tx(3, page);
  return finishBit7();
}

export function enc_set_magnetic_u8(subOp: i32, slot: i32, val: i32, save: i32): i32 {
  if (subOp < 0 || subOp > 255 || slot < 0 || slot >= TOTAL_SLOTS || val < 0 || val > 255) return ERR_ARG;
  clearTx();
  tx(0, CMD_SET_MAGNETIC);
  tx(1, subOp);
  tx(2, 0);
  tx(3, slot);
  tx(4, save != 0 ? 1 : 0);
  tx(8, val);
  return finishBit7();
}

export function enc_set_magnetic_u16(subOp: i32, slot: i32, val: i32, save: i32): i32 {
  if (subOp < 0 || subOp > 255 || slot < 0 || slot >= TOTAL_SLOTS || val < 0 || val > 0xffff) return ERR_ARG;
  clearTx();
  tx(0, CMD_SET_MAGNETIC);
  tx(1, subOp);
  tx(2, 0);
  tx(3, slot);
  tx(4, save != 0 ? 1 : 0);
  tx(8, val & 0xff);
  tx(9, (val >> 8) & 0xff);
  return finishBit7();
}

/** ARG[0..len) = payload bytes (1..56) placed at TX[8..8+len). */
export function enc_set_magnetic_bytes(subOp: i32, slot: i32, len: i32, save: i32): i32 {
  if (subOp < 0 || subOp > 255 || slot < 0 || slot >= TOTAL_SLOTS || len < 1 || len > REPORT - 8) return ERR_ARG;
  clearTx();
  tx(0, CMD_SET_MAGNETIC);
  tx(1, subOp);
  tx(2, 0);
  tx(3, slot);
  tx(4, save != 0 ? 1 : 0);
  for (let i = 0; i < len; i++) tx(8 + i, arg(i));
  return finishBit7();
}

// ---- encoders: device settings ---------------------------------------------

export function enc_get_polling_rate(): i32 {
  clearTx(); tx(0, CMD_GET_REPORT_RATE); return finishBit7();
}

export function enc_set_polling_rate(rateCode: i32): i32 {
  if (rateCode < 0 || rateCode > 6) return ERR_ARG;
  clearTx();
  tx(0, CMD_SET_REPORT_RATE);
  tx(2, rateCode);
  return finishBit7();
}

export function enc_get_profile(): i32 {
  clearTx(); tx(0, CMD_GET_PROFILE); return finishBit7();
}

export function enc_set_profile(profile: i32): i32 {
  if (profile < 0 || profile > 3) return ERR_ARG;
  clearTx();
  tx(0, CMD_SET_PROFILE);
  tx(1, profile);
  return finishBit7();
}

export function enc_get_debounce(): i32 {
  clearTx(); tx(0, CMD_GET_DEBOUNCE); return finishBit7();
}

export function enc_set_debounce(level: i32): i32 {
  if (level < 1 || level > 10) return ERR_ARG;
  clearTx();
  tx(0, CMD_SET_DEBOUNCE);
  tx(1, level);
  return finishBit7();
}

export function enc_get_kb_options(): i32 {
  clearTx(); tx(0, CMD_GET_KB_OPTION); return finishBit7();
}

export function enc_set_kb_options(
  osMode: i32, fnIndex: i32, antiGhosting: i32, rtStability: i32, wasdSwap: i32,
): i32 {
  if (osMode < 0 || osMode > 3 || fnIndex < 0 || fnIndex > 255 || rtStability < 0 || rtStability > 255) return ERR_ARG;
  clearTx();
  tx(0, CMD_SET_KB_OPTION);
  tx(1, osMode);
  tx(2, fnIndex);
  tx(3, antiGhosting != 0 ? 1 : 0);
  tx(4, rtStability);
  tx(5, wasdSwap != 0 ? 1 : 0);
  return finishBit7();
}

export function enc_get_sleep_time(): i32 {
  clearTx(); tx(0, CMD_GET_SLEEP_TIME); return finishBit7();
}

export function enc_set_sleep_time(btSleep: i32, rf24Sleep: i32, btDeep: i32, rf24Deep: i32): i32 {
  const maxS = 18 * 3600;
  if (btSleep < 0 || btSleep > maxS || rf24Sleep < 0 || rf24Sleep > maxS
      || btDeep < 0 || btDeep > maxS || rf24Deep < 0 || rf24Deep > maxS) return ERR_ARG;
  clearTx();
  tx(0, CMD_SET_SLEEP_TIME);
  tx(8, btSleep & 0xff); tx(9, (btSleep >> 8) & 0xff);
  tx(10, rf24Sleep & 0xff); tx(11, (rf24Sleep >> 8) & 0xff);
  tx(12, btDeep & 0xff); tx(13, (btDeep >> 8) & 0xff);
  tx(14, rf24Deep & 0xff); tx(15, (rf24Deep >> 8) & 0xff);
  return finishBit7();
}

export function enc_get_auto_os(): i32 {
  clearTx(); tx(0, CMD_GET_AUTO_OS); return finishBit7();
}

export function enc_set_auto_os(enabled: i32): i32 {
  clearTx();
  tx(0, CMD_SET_AUTO_OS);
  tx(1, enabled != 0 ? 1 : 0);
  return finishBit7();
}

// ---- encoders: keymap, Fn layers & macros ----------------------------------

export function enc_get_key_matrix(profile: i32, layer: i32, page: i32): i32 {
  if (profile < 0 || profile > 3 || layer < 0 || layer > 3 || page < 0 || page > 7) return ERR_ARG;
  clearTx();
  tx(0, CMD_GET_KEYMATRIX);
  tx(1, profile);
  tx(2, 0xff);
  tx(3, page);
  tx(4, layer);
  return finishBit7();
}

export function enc_set_key_matrix(
  profile: i32, slot: i32, layer: i32, save: i32,
  b0: i32, b1: i32, b2: i32, b3: i32, dataLen: i32,
): i32 {
  if (profile < 0 || profile > 3 || slot < 0 || slot >= TOTAL_SLOTS || layer < 0 || layer > 3
      || dataLen < 0 || dataLen > 56) return ERR_ARG;
  clearTx();
  tx(0, CMD_SET_KEYMATRIX);
  tx(1, profile);
  tx(2, slot);
  tx(3, 0);
  tx(4, dataLen);
  tx(5, save != 0 ? 1 : 0);
  tx(6, layer);
  tx(8, b0 & 0xff);
  tx(9, b1 & 0xff);
  tx(10, b2 & 0xff);
  tx(11, b3 & 0xff);
  return finishBit7();
}

export function enc_get_fn_matrix(sysCode: i32, fnLayer: i32, page: i32): i32 {
  if (sysCode < 0 || sysCode > 3 || fnLayer < 0 || fnLayer > 3 || page < 0 || page > 7) return ERR_ARG;
  clearTx();
  tx(0, CMD_GET_FN);
  tx(1, sysCode);
  tx(2, fnLayer);
  tx(3, 0xff);
  tx(4, page);
  return finishBit7();
}

export function enc_set_fn_key(sysCode: i32, fnLayer: i32, slot: i32, modMask: i32, hidCode: i32): i32 {
  return enc_set_fn_key_raw(sysCode, fnLayer, slot, 0, modMask, hidCode, 0);
}

export function enc_set_fn_key_raw(
  sysCode: i32, fnLayer: i32, slot: i32,
  b0: i32, b1: i32, b2: i32, b3: i32,
): i32 {
  if (sysCode < 0 || sysCode > 3 || fnLayer < 0 || fnLayer > 3 || slot < 0 || slot >= TOTAL_SLOTS) return ERR_ARG;
  clearTx();
  tx(0, CMD_SET_FN);
  tx(1, sysCode);
  tx(2, fnLayer);
  tx(3, slot);
  tx(8, b0 & 0xff);
  tx(9, b1 & 0xff);
  tx(10, b2 & 0xff);
  tx(11, b3 & 0xff);
  return finishBit7();
}

export function enc_get_macro_paired256(slot: i32, pktIdx: i32): i32 {
  if (slot < 0 || slot >= MAX_MACRO_SLOTS || pktIdx < 0 || pktIdx > 3) return ERR_ARG;
  clearTx();
  tx(0, CMD_GET_MACRO);
  tx(1, slot >> 1);
  tx(2, (slot & 1) * 4 + pktIdx);
  return finishBit7();
}

/** ARG[0..256) = encoded 256-byte macro buffer. Encodes page `page` (0..4). */
export function enc_set_macro_page(slot: i32, page: i32): i32 {
  if (slot < 0 || slot >= MAX_MACRO_SLOTS || page < 0 || page > 4) return ERR_ARG;
  const chunkLen = page == 4 ? 32 : 56;
  const start = page * 56;
  clearTx();
  tx(0, CMD_SET_MACRO);
  tx(1, slot);
  tx(2, page);
  tx(3, chunkLen);
  tx(4, page == 4 ? 1 : 0);
  for (let i = 0; i < chunkLen; i++) tx(8 + i, arg(start + i));
  return finishBit7();
}

// ---- decoders --------------------------------------------------------------

/** OUT: [0..3] deviceId u32le, [4..5] usbVersion u16le, [6] supportsLightSync. */
export function dec_usb_version(): i32 {
  if (rx(0) != CMD_GET_USB_VERSION) return ERR_REPLY;
  for (let i = 0; i < 4; i++) out(i, rx(1 + i));
  out(4, rx(7));
  out(5, rx(8));
  out(6, rx(11) == 1 ? 1 : 0);
  return 7;
}

export function dec_rf_version(): i32 {
  if (rx(0) != CMD_GET_RF_VERSION) return ERR_REPLY;
  return rx(1) | (rx(2) << 8);
}

export function dec_battery(): i32 {
  if (rx(0) != CMD_GET_BATTERY) return ERR_REPLY;
  const pct = rx(1);
  return pct <= 100 ? pct : ERR_REPLY;
}

/** OUT: [0] supported (0/1), [1] precisionCode (0/1/2), [2] supportsGamepad (0/1). */
export function dec_feature_list(): i32 {
  if (rx(0) != CMD_GET_FEATURE_LIST) return ERR_REPLY;
  if (rx(1) != 0xaa) {
    out(0, 0); out(1, 0); out(2, 0);
    return 3;
  }
  out(0, 1);
  out(1, rx(2));
  out(2, rx(3) == 1 ? 1 : 0);
  return 3;
}

/** OUT: [0] mode, [1] brightness, [2] speed, [3] r, [4] g, [5] b, [6] dazzle, [7] option. */
export function dec_key_light(): i32 {
  if (rx(0) != CMD_GET_LEDPARAM && rx(0) != CMD_SET_LEDPARAM) return ERR_REPLY;
  const mode = rx(1);
  if (mode > 25) return ERR_REPLY;
  const speed = MAX_KEY_SPEED - rx(2);
  const brightness = rx(3);
  const flags = rx(4);
  const option = (flags >> 4) & 0x0f;
  const low = flags & 0x0f;
  let r = rx(5), g = rx(6), b = rx(7);
  if (r == 250 && g == 255 && b == 250) { r = 255; g = 255; b = 255; }
  if (mode != MODE_MUSIC_FOLLOW_2 && mode != MODE_MUSIC_FOLLOW_3 && mode != MODE_SCREEN_COLOR && low <= 6) {
    r = commonR(low); g = commonG(low); b = commonB(low);
  }
  const dazzle = (mode == MODE_MUSIC_FOLLOW_2 || mode == MODE_MUSIC_FOLLOW_3)
    ? (low == 0 ? 1 : 0)
    : (low == COLOR_FLAG_DAZZLE ? 1 : 0);
  out(0, mode);
  out(1, brightness);
  out(2, speed < 0 ? 0 : speed);
  out(3, r);
  out(4, g);
  out(5, b);
  out(6, dazzle);
  out(7, option);
  return 8;
}

/** OUT: [0] mode, [1] brightness, [2] speed, [3] r, [4] g, [5] b, [6] dazzle, [7] option. */
export function dec_side_light(): i32 {
  if (rx(0) != CMD_GET_SLEDPARAM && rx(0) != CMD_SET_SLEDPARAM) return ERR_REPLY;
  const mode = rx(1);
  if (mode > 5) return ERR_REPLY;
  const speed = rx(2);
  const brightness = rx(3);
  const flags = rx(4);
  const option = (flags >> 4) & 0x0f;
  const low = flags & 0x0f;
  let r = rx(5), g = rx(6), b = rx(7);
  if (r == 250 && g == 255 && b == 250) { r = 255; g = 255; b = 255; }
  if (low <= 6) { r = commonR(low); g = commonG(low); b = commonB(low); }
  out(0, mode);
  out(1, brightness);
  out(2, speed);
  out(3, r);
  out(4, g);
  out(5, b);
  out(6, low == COLOR_FLAG_DAZZLE ? 1 : 0);
  out(7, option);
  return 8;
}

export function dec_polling_rate(): i32 {
  if (rx(0) != CMD_GET_REPORT_RATE) return ERR_REPLY;
  const code = rx(2);
  return code <= 6 ? code : ERR_REPLY;
}

export function dec_profile(): i32 {
  if (rx(0) != CMD_GET_PROFILE) return ERR_REPLY;
  const p = rx(1);
  return p <= 3 ? p : ERR_REPLY;
}

export function dec_debounce(): i32 {
  if (rx(0) != CMD_GET_DEBOUNCE) return ERR_REPLY;
  return rx(1);
}

/** OUT: [0] osMode, [1] fnIndex, [2] antiGhosting, [3] rtStability, [4] wasdSwap. */
export function dec_kb_options(): i32 {
  if (rx(0) != CMD_GET_KB_OPTION) return ERR_REPLY;
  const os = rx(1);
  out(0, os <= 3 ? os : 0);
  out(1, rx(2));
  out(2, rx(3) != 0 ? 1 : 0);
  out(3, rx(4));
  out(4, rx(5) == 1 ? 1 : 0);
  return 5;
}

/** OUT: [0..7] = 4 x u16le seconds (btSleep, rf24Sleep, btDeep, rf24Deep). */
export function dec_sleep_time(): i32 {
  if (rx(0) != CMD_GET_SLEEP_TIME) return ERR_REPLY;
  for (let i = 0; i < 8; i++) out(i, rx(8 + i));
  return 8;
}

export function dec_auto_os(): i32 {
  if (rx(0) != CMD_GET_AUTO_OS) return ERR_REPLY;
  return rx(1) == 1 ? 1 : 0;
}

/** Suppresses command-echo pages `[0xE5, 254, 1, pageIdx]`.
 *  Writes 64 bytes to OUT (zeroed on echo) and returns 64 on live data or 0 on echo. */
export function dec_live_travel_page(pageIdx: i32): i32 {
  if (pageIdx < 0 || pageIdx > 3) return ERR_ARG;
  if (rx(0) == CMD_GET_MAGNETIC && rx(1) == 254 && rx(2) == 1 && rx(3) == pageIdx) {
    memory.fill(OUT, 0, REPORT);
    return 0;
  }
  for (let i = 0; i < REPORT; i++) out(i, rx(i));
  return REPORT;
}
