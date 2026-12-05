// AULA protocol core, ABI v3 (see ../../ABI.md). AssemblyScript implementation.
//
// Sans-I/O: builds request reports and parses replies. No imports, no allocator:
// everything goes through four fixed buffers, so a Rust (or any) reimplementation can
// expose exactly the same exports and replace this file's .wasm one-for-one.

const BUF: i32 = 256;
const TX: usize = memory.data(BUF);
const RX: usize = memory.data(BUF);
const ARG: usize = memory.data(BUF);
const OUT: usize = memory.data(BUF);

const HEAD: u8 = 0x5c;
const REPORT: i32 = 64;
const MAX_RECORDS: i32 = 14;
const COLS: i32 = 21;

const CMD_GENERIC: i32 = 0x00;
const CMD_SYNC: i32 = 0x01;
const CMD_TELEMETRY: i32 = 0x12;
const CMD_RGB_LIVE_GET: i32 = 0x16;
const CMD_RGB_LIVE_SET: i32 = 0x17;
const CMD_PRGB: i32 = 0x18;
const CMD_KEY: i32 = 0x23;
const CMD_MT: i32 = 0x24;
const CMD_TGL: i32 = 0x25;
const CMD_DKS: i32 = 0x26;
const CMD_MPT: i32 = 0x27;
const CMD_END: i32 = 0x28;
const CMD_KRGB: i32 = 0x2a;
const CMD_DEFKEY: i32 = 0x2b;
const CMD_SOCD: i32 = 0x2c;
const CMD_DUEL: i32 = 0x2d;

const ORDER_PROFILE_NAME: i32 = 70;
const PROFILE_NAME_LEN: i32 = 50;
const ORDER_SWITCH_LIST: i32 = 118;

const PRGB_COLORS: i32 = 5;      // 7 x (B, G, R, 0xFF)
const PRGB_BITMAP: i32 = 37;     // bit0 on, bit1 direction, bit4 super response; other bits kept
const PRGB_MODE: i32 = 39;       // then brightness 38, speed 40, sleep 41, static colour 42, effect colour 43
const LIGHT_BITS: i32 = 0x13;
const LIGHTING_STRUCT: i32 = 128; // ARG offset of the settings struct for lighting_merge
const LIGHT_MODE_CUSTOM: u8 = 21;

const ERR_ARG: i32 = -1;
const ERR_REPLY: i32 = -2;

// ---- buffer access ---------------------------------------------------------

@inline function tx(i: i32, v: i32): void { store<u8>(TX + <usize>i, <u8>v); }
@inline function rx(i: i32): i32 { return <i32>load<u8>(RX + <usize>i); }
@inline function arg(i: i32): i32 { return <i32>load<u8>(ARG + <usize>i); }
@inline function out(i: i32, v: i32): void { store<u8>(OUT + <usize>i, <u8>v); }
@inline function out16(i: i32, v: i32): void { out(i, v & 0xff); out(i + 1, (v >> 8) & 0xff); }
/** Reply payload byte (after the 4-byte header). */
@inline function pl(i: i32): i32 { return rx(4 + i); }

// ---- framing ---------------------------------------------------------------

let len: i32 = 0;

function begin(cmd: i32): void {
  memory.fill(TX, 0, REPORT);
  tx(0, HEAD);
  tx(2, cmd);
  len = 0;
}

@inline function put(v: i32): void { tx(4 + len, v); len++; }

/** Fill in length and checksum; returns the report size. */
function finish(): i32 {
  tx(1, len);
  let sum = 0x35 + <i32>HEAD + len + <i32>load<u8>(TX + 2);
  if (len > 0 && len <= 0xfc) sum += <i32>load<u8>(TX + <usize>(len + 3));
  tx(3, sum & 0xff);
  return REPORT;
}

// ---- meta --------------------------------------------------------------------

export function abi_version(): i32 { return 3; }
export function tx_ptr(): i32 { return <i32>TX; }
export function rx_ptr(): i32 { return <i32>RX; }
export function arg_ptr(): i32 { return <i32>ARG; }
export function out_ptr(): i32 { return <i32>OUT; }
export function buf_size(): i32 { return BUF; }

// ---- encoders ----------------------------------------------------------------

export function enc_sync(): i32 {
  begin(CMD_SYNC);
  put(1); put(2); put(3); put(4); put(0xff); put(0xff);
  return finish();
}

export function enc_query(order: i32, a: i32): i32 {
  if (order < 0 || order > 0xff || a > 0xff) return ERR_ARG;
  begin(CMD_GENERIC);
  put(order);
  if (a >= 0) put(a);
  put(0xff); put(0xff);
  return finish();
}

export function enc_defkey(rowA: i32, rowB: i32): i32 {
  begin(CMD_DEFKEY);
  put(0); put(rowA); put(rowB);
  return finish();
}

export function enc_key(op: i32, count: i32): i32 {
  if ((op != 0 && op != 1) || count < 0 || count > MAX_RECORDS) return ERR_ARG;
  begin(CMD_KEY);
  put(op);
  for (let i = 0; i < MAX_RECORDS; i++) {
    if (i < count) {
      for (let j = 0; j < 4; j++) put(arg(i * 4 + j));
    } else if (op == 0) {
      put(0xff); put(0xff); put(0xff); put(0);
    } else {
      put(0); put(0); put(0); put(0);
    }
  }
  return finish();
}

export function enc_telemetry(mode: i32, half: i32): i32 {
  if (half != 1 && half != 2) return ERR_ARG;
  begin(CMD_TELEMETRY);
  put(mode); put(half); put(0xff); put(0xff);
  return finish();
}

export function enc_prgb_read(): i32 {
  begin(CMD_PRGB);
  for (let i = 0; i < 5; i++) put(0);
  for (let i = 0; i < 7; i++) { put(0); put(0); put(0); put(0xff); }
  for (let i = 0; i < 11; i++) put(0);
  return finish();
}

export function enc_prgb_write(n: i32): i32 {
  if (n < 1 || n > REPORT - 4) return ERR_ARG;
  begin(CMD_PRGB);
  put(1);
  for (let i = 1; i < n; i++) put(arg(i));
  return finish();
}

export function enc_rgb_live_set(count: i32): i32 {
  if (count < 0 || count > MAX_RECORDS) return ERR_ARG;
  begin(CMD_RGB_LIVE_SET);
  for (let i = 0; i < MAX_RECORDS; i++) {
    if (i < count) {
      for (let j = 0; j < 4; j++) put(arg(i * 4 + j));
    } else {
      put(0xff); put(0); put(0); put(0);
    }
  }
  return finish();
}

export function enc_rgb_live_get(count: i32): i32 {
  if (count < 0 || count > MAX_RECORDS) return ERR_ARG;
  begin(CMD_RGB_LIVE_GET);
  for (let i = 0; i < MAX_RECORDS; i++) put(i < count ? arg(i) : 0xff);
  return finish();
}

export function enc_profile_name(op: i32, profile: i32, n: i32): i32 {
  if ((op != 0 && op != 1) || profile < 0 || profile > 3 || n < 0 || n >= PROFILE_NAME_LEN) return ERR_ARG;
  begin(CMD_GENERIC);
  put(ORDER_PROFILE_NAME); put(op); put(profile);
  if (op == 0) { put(0xff); put(0xff); return finish(); }
  put(PROFILE_NAME_LEN);
  for (let i = 0; i < PROFILE_NAME_LEN; i++) put(i < n ? arg(i) : 0);
  return finish();
}

/** Saved per-key colours: ARG = count x (keycode, R, G, B). */
export function enc_krgb(op: i32, count: i32): i32 {
  if ((op != 0 && op != 1) || count < 0 || count > MAX_RECORDS) return ERR_ARG;
  begin(CMD_KRGB);
  put(op);
  for (let i = 0; i < MAX_RECORDS; i++) {
    for (let j = 0; j < 4; j++) put(i < count ? arg(i * 4 + j) : 0xff);
  }
  return finish();
}

@inline function put16(v: i32): void { put(v & 0xff); put((v >> 8) & 0xff); }
@inline function arg16(i: i32): i32 { return arg(i) | (arg(i + 1) << 8); }
@inline function delay10(ms: i32): i32 { const d = (ms + 5) / 10; return d < 0 ? 0 : d > 255 ? 255 : d; }

export function enc_adv_mod_tap(key: i32, hold: i32, tap: i32, holdMs: i32): i32 {
  begin(CMD_MT); put(1); put(key); put16(hold); put16(tap); put(delay10(holdMs));
  return finish();
}

export function enc_adv_toggle(key: i32, code: i32, holdMs: i32): i32 {
  begin(CMD_TGL); put(1); put(key); put16(code); put(delay10(holdMs));
  return finish();
}

export function enc_adv_release(key: i32, code: i32): i32 {
  begin(CMD_END); put(1); put(key); put16(code);
  return finish();
}

/** Dynamic keystroke: ARG = 4 x u16le action, then 4 stage masks. */
export function enc_adv_dks(key: i32, depthUm: i32): i32 {
  begin(CMD_DKS); put(1); put(key);
  for (let i = 0; i < 4; i++) put16(arg16(i * 2));
  for (let i = 0; i < 4; i++) put(arg(8 + i));
  put16(depthUm);
  return finish();
}

/** Multi-point: ARG = 3 x u16le action, then 3 x u16le depth (um). */
export function enc_adv_multi_point(key: i32): i32 {
  begin(CMD_MPT); put(1); put(key);
  for (let i = 0; i < 6; i++) put16(arg16(i * 2));
  return finish();
}

/** SOCD (v4) pairing two physical keys. op 0 = read the pair of key `a`. */
export function enc_socd(op: i32, a: i32, b: i32, mode: i32, delay: i32): i32 {
  if ((op != 0 && op != 1) || mode < 0 || mode > 3) return ERR_ARG;
  begin(CMD_SOCD); put(op); put(a); put(b); put16(0); put16(0); put(0); put(mode); put16(delay);
  return finish();
}

export function enc_depth_duel(a: i32, b: i32): i32 {
  begin(CMD_DUEL); put(1); put(a); put(b); put(b); put(a);
  return finish();
}

// ---- reply framing -----------------------------------------------------------

export function reply_cmd(cmd: i32): i32 { return (cmd | 0x80) & 0xff; }

export function reply_size(cmd: i32): i32 { return cmd == CMD_TELEMETRY ? 192 : REPORT; }

export function rx_match(cmd: i32, order: i32): i32 {
  if (rx(0) != <i32>HEAD || rx(2) != reply_cmd(cmd)) return 0;
  if (cmd == CMD_GENERIC && pl(1) != order) return 0;
  return 1;
}

// ---- decoders ----------------------------------------------------------------

export function dec_sync(): i32 {
  if (rx_match(CMD_SYNC, 0) == 0) return ERR_REPLY;
  for (let i = 0; i < 4; i++) out(i, pl(1 + i));    // board id u32le
  out(4, pl(3));                                    // key type
  out(5, pl(4));                                    // layout id
  out(6, pl(7));                                    // run mode
  out(7, 0);
  for (let i = 0; i < 16; i++) out(8 + i, pl(9 + i));   // serial
  for (let i = 0; i < 10; i++) out(24 + i, pl(26 + i)); // firmware
  for (let i = 0; i < 11; i++) out(34 + i, pl(43 + i)); // build date
  return 45;
}

export function dec_name(): i32 {
  if (rx_match(CMD_GENERIC, 38) == 0) return ERR_REPLY;
  let n = 0;
  for (let i = 2; i < 34; i++) {
    const b = pl(i);
    if (b != 0) { out(n, b); n++; }
  }
  return n;
}

export function dec_version(): i32 {
  if (rx_match(CMD_GENERIC, 1) == 0) return ERR_REPLY;
  return ((pl(3) & 15) << 16) | (((pl(2) >> 4) & 15) << 8) | (pl(2) & 15);
}

export function dec_precision(): i32 {
  if (rx_match(CMD_GENERIC, 37) == 0) return ERR_REPLY;
  out16(0, pl(2));
  out16(2, pl(3) | (pl(4) << 8));
  out16(4, pl(5) | (pl(6) << 8));
  return 3;
}

export function dec_defkey(): i32 {
  if (rx_match(CMD_DEFKEY, 0) == 0) return ERR_REPLY;
  out(0, pl(1));
  for (let i = 0; i < COLS; i++) out(1 + i, pl(2 + i));
  out(22, pl(23));
  for (let i = 0; i < COLS; i++) out(23 + i, pl(24 + i));
  return 44;
}

export function dec_key(): i32 {
  if (rx_match(CMD_KEY, 0) == 0) return ERR_REPLY;
  let n = 0;
  for (let i = 0; i < MAX_RECORDS; i++) {
    const key = pl(1 + 4 * i);
    if (key == 0) break;
    for (let j = 0; j < 4; j++) out(n * 4 + j, pl(1 + 4 * i + j));
    n++;
  }
  return n;
}

export function dec_telemetry(): i32 {
  if (rx_match(CMD_TELEMETRY, 0) == 0) return ERR_REPLY;
  for (let i = 0; i < 126; i++) out(i, pl(2 + i));
  return pl(1);
}

export function dec_prgb(): i32 {
  if (rx_match(CMD_PRGB, 0) == 0) return ERR_REPLY;
  const n = rx(1);
  if (n > REPORT - 4) return ERR_REPLY;
  for (let i = 0; i < n; i++) out(i, pl(i));
  return n;
}

export function dec_rgb_live_get(count: i32): i32 {
  if (count < 0 || count > MAX_RECORDS) return ERR_ARG;
  if (rx_match(CMD_RGB_LIVE_GET, 0) == 0) return ERR_REPLY;
  for (let i = 0; i < count * 4; i++) out(i, pl(1 + i));
  return count;
}

/** Value byte of a generic-order reply (polling code, OS flag, profile, ...). */
export function dec_value(order: i32): i32 {
  if (rx_match(CMD_GENERIC, order) == 0) return ERR_REPLY;
  return pl(2);
}

export function dec_profile_name(profile: i32): i32 {
  if (rx_match(CMD_GENERIC, ORDER_PROFILE_NAME) == 0 || pl(3) != profile) return ERR_REPLY;
  let n = 0;
  while (n < PROFILE_NAME_LEN && pl(5 + n) != 0) { out(n, pl(5 + n)); n++; }
  return n;
}

/** Lighting reply -> OUT: bitmap, brightness, effect, speed, sleep, static colour, effect colour, 7 x (R, G, B). */
export function dec_lighting(): i32 {
  if (rx_match(CMD_PRGB, 0) == 0 || rx(1) <= PRGB_MODE + 4) return ERR_REPLY;
  for (let i = 0; i < 7; i++) out(i, pl(PRGB_BITMAP + i));
  for (let i = 0; i < 7; i++) {
    const c = PRGB_COLORS + i * 4;
    out(7 + i * 3, pl(c + 2)); out(8 + i * 3, pl(c + 1)); out(9 + i * 3, pl(c));
  }
  return 28;
}

/** ARG[0..n) = current lighting payload, ARG[128..156) = settings (dec_lighting layout).
 *  OUT = new payload (op = 1) keeping bitmap bits outside on/direction/super-response. */
export function lighting_merge(n: i32): i32 {
  if (n <= PRGB_MODE + 4 || n > LIGHTING_STRUCT) return ERR_ARG;
  for (let i = 0; i < n; i++) out(i, arg(i));
  out(0, 1);
  const s = LIGHTING_STRUCT;
  out(PRGB_BITMAP, (arg(PRGB_BITMAP) & ~LIGHT_BITS & 0xff) | (arg(s) & LIGHT_BITS));
  for (let i = 1; i < 7; i++) out(PRGB_BITMAP + i, arg(s + i));
  for (let i = 0; i < 7; i++) {
    const c = PRGB_COLORS + i * 4;
    out(c, arg(s + 9 + i * 3)); out(c + 1, arg(s + 8 + i * 3)); out(c + 2, arg(s + 7 + i * 3)); out(c + 3, 0xff);
  }
  return n;
}

/** Saved per-key colours reply -> OUT: entries (keycode, R, G, B) for real keys. */
export function dec_krgb(): i32 {
  if (rx_match(CMD_KRGB, 0) == 0) return ERR_REPLY;
  let n = 0;
  for (let i = 0; i < MAX_RECORDS; i++) {
    const k = pl(1 + i * 4);
    if (k == 0 || k == 0xff) continue;
    for (let j = 0; j < 4; j++) out(n * 4 + j, pl(1 + i * 4 + j));
    n++;
  }
  return n;
}

/** SOCD reply -> OUT: a, b, value_a u16, value_b u16, kind, mode, delay u16. */
export function dec_socd(): i32 {
  if (rx_match(CMD_SOCD, 0) == 0) return ERR_REPLY;
  for (let i = 0; i < 10; i++) out(i, pl(1 + i));
  return 10;
}

/** Switch list reply (order 118) -> OUT: switch ids as u16le, in the keyboard's order (per-key
 *  field 25 stores a position in this list). The reply holds big-endian u16 ids from payload[2],
 *  ended by 0 or 0xFFFF. Returns the count. */
export function dec_switch_list(): i32 {
  if (rx_match(CMD_GENERIC, ORDER_SWITCH_LIST) == 0) return ERR_REPLY;
  let n = 0;
  for (let at = 2; at + 1 < REPORT - 4; at += 2) {
    const id = (pl(at) << 8) | pl(at + 1);
    if (id == 0 || id == 0xffff) break;
    out16(n * 2, id);
    n++;
  }
  return n;
}

// ---- AULA rules --------------------------------------------------------------

export function touch_mode(mode: i32): i32 { return (mode >> 4) & 0x0f; }
export function adv_type(mode: i32): i32 { return mode & 0x0f; }
export function with_touch_mode(mode: i32, touch: i32): i32 { return ((touch & 0x0f) << 4) | (mode & 0x0f); }

export function prgb_takeover(n: i32): i32 {
  if (n <= PRGB_MODE || n > BUF) return ERR_ARG;
  store<u8>(ARG + <usize>PRGB_MODE, LIGHT_MODE_CUSTOM);
  store<u8>(ARG + <usize>PRGB_BITMAP, load<u8>(ARG + <usize>PRGB_BITMAP) | 1);
  return n;
}

export function matrix_index(row: i32, col: i32): i32 { return row * COLS + col; }
