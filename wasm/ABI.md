# AULA protocol core: WebAssembly ABI v3

The protocol core is a **sans-I/O** WebAssembly module. It builds request reports and
parses reply reports for AULA HE keyboards, and holds the AULA-specific rules. It does
no I/O and has **no imports**: the host (TypeScript today) moves bytes over WebHID and
calls the core to encode and decode them.

The ABI is deliberately language-neutral, so the core can be reimplemented in any
language that compiles to WebAssembly (it's AssemblyScript today; Rust is planned) and
dropped in as the same `public/wasm/aula_core.wasm`:

- every export takes and returns **`i32` only**;
- data moves through **four fixed 256-byte buffers** in the module's exported
  `memory`, whose addresses the module reports;
- no allocator, no strings, no exceptions, no host imports, no wasm-bindgen.

A replacement is correct when `npm run test:core -- path/to/new.wasm` passes. It runs
the golden vectors in `fixtures/` (requests from the device-verified Python `aula` package in Viber-Drivers,
replies captured from a real keyboard).

## Buffers

| Export | Direction | Used for |
|---|---|---|
| `tx_ptr()` | core → host | encoded request report (encoders write here) |
| `rx_ptr()` | host → core | received reply bytes, reports concatenated (decoders read here) |
| `arg_ptr()` | host → core | variable-length encoder input (records, colours, payloads) |
| `out_ptr()` | core → host | decoder output |
| `buf_size()` | | size of each buffer: 256 |

Multi-byte values in buffers are **little-endian**. Return values `< 0` are errors:
`-1` bad argument, `-2` the reply doesn't match or is too short.

## Wire format (for reference)

```
report = 5C len cmd chk payload[len] (zero-padded to 64 bytes; host sends report id 0)
chk    = (0x35 + b0 + b1 + b2 + (len ? b[len+3] : 0)) & 0xFF   // only the LAST payload byte
reply  = same shape, cmd | 0x80
```

## Exports

### Meta
| Export | Returns |
|---|---|
| `abi_version()` | `3` (v2 = v1 + the exports under "Added in v2"; v3 = v2 + "Added in v3") |
| `memory` | the module's linear memory (exported) |

### Encoders: write one report to TX and return its length (64)
| Export | Request |
|---|---|
| `enc_sync()` | device info (cmd 0x01) |
| `enc_query(order, arg)` | generic query/command (cmd 0x00). `arg < 0` means no argument. Orders: 1 protocol version, 37 precision/travel, 38 name, 33/34 Win/Mac query, 48/49 Win/Mac switch, 80 polling rate, 112 profile, 118 switch list |
| `enc_defkey(row_a, row_b)` | key matrix rows (cmd 0x2B) |
| `enc_key(op, count)` | per-key fields (cmd 0x23). `op` 0 = read, 1 = write. ARG: `count` (≤ 14) records of 4 bytes `[keycode u8, field u8, value u16]`. Unused slots are padded `FF FF FF 00` for reads, `00 00 00 00` for writes |
| `enc_telemetry(mode, half)` | live sensor data (cmd 0x12). `half` 1 = rows 0–2, 2 = rows 3–5 |
| `enc_prgb_read()` | main lighting settings (cmd 0x18) |
| `enc_prgb_write(len)` | write lighting settings. ARG: a payload previously returned by `dec_prgb` (`len` bytes). The core sets payload[0] = 1 (write) |
| `enc_rgb_live_set(count)` | live per-key colours (cmd 0x17, RAM only). ARG: `count` (≤ 14) × `[matrix_index, r, g, b]`; padding `FF 00 00 00` |
| `enc_rgb_live_get(count)` | read live colours (cmd 0x16). ARG: `count` (≤ 14) matrix indices; padding `FF` |

### Reply framing
| Export | Returns |
|---|---|
| `reply_cmd(request_cmd)` | the reply's command byte (`request_cmd \| 0x80`) |
| `reply_size(request_cmd)` | bytes the host must collect before decoding: 192 (3 reports) for telemetry, else 64 |
| `rx_match(request_cmd, order)` | `1` if RX starts with a reply to that request (and for cmd 0, to that `order`), else `0`. The host calls it on each incoming first report |

### Decoders: read RX, write OUT
| Export | OUT layout | Returns |
|---|---|---|
| `dec_sync()` | `[0..3]` board id u32 · `[4]` key type · `[5]` layout id · `[6]` run mode (255 = bootloader) · `[8..23]` serial · `[24..33]` firmware string · `[34..44]` build date string (strings NUL-padded) | 45 |
| `dec_name()` | name bytes (UTF-8, NULs removed) | length |
| `dec_version()` | — | `major << 16 \| minor << 8 \| patch` |
| `dec_precision()` | u16 × 3: precision µm, min travel µm, max travel µm | 3 |
| `dec_defkey()` | `[row_a, 21 keycodes, row_b, 21 keycodes]` (0 = no key) | 44 |
| `dec_key()` | records × 4 bytes `[keycode, field, value u16]`, up to the first keycode 0 | record count |
| `dec_telemetry()` | 63 × u16 (row-major, 21 per row) | the echoed mode |
| `dec_prgb()` | the lighting payload | its length |
| `dec_rgb_live_get(count)` | `count` × `[matrix_index, r, g, b]` | `count` |

### AULA rules
| Export | Returns |
|---|---|
| `touch_mode(mode)` | high nibble of a key's mode field: 0 global, 1 per-key, 2 rapid trigger |
| `adv_type(mode)` | low nibble: advanced-key type (keep it when changing the touch mode) |
| `with_touch_mode(mode, touch)` | `mode` with its touch mode replaced |
| `prgb_takeover(len)` | rewrites the lighting payload in ARG in place for live drawing: lighting on, mode 21 (custom, which doesn't repaint live colours). Returns `len`, or `-1` if too short |
| `matrix_index(row, col)` | `row * 21 + col` (address for live colours) |

Per-key field ids for `enc_key`/`dec_key` (`field` byte): 0–3 Fn-layer keycodes,
4 actuation (µm), 8 mode, 20 RT press (µm), 21 RT release (µm), 22/23 top/bottom dead zones (µm),
25 switch (a position in the `dec_switch_list` list). A field the firmware doesn't keep reads back
as keycode, field and value `FF`. The full list is in `docs/AULA-WIN68HEMAX-protocol.md`.

## Added in v2

Encoders (write TX, return 64; -1 on bad arguments):

| Export | Request |
|---|---|
| `enc_profile_name(op, profile, n)` | order 70. op 0 reads (`70 0 p FF FF`); op 1 writes ARG[0..n) as the name: `70 1 p 50 name[50]` (n < 50) |
| `enc_krgb(op, count)` | CMD 0x2A saved per-key colours. ARG = count × (keycode, R, G, B), rest padded with FF |
| `enc_adv_mod_tap(key, hold, tap, hold_ms)` | CMD 0x24 `1 key hold16 tap16 hold_ms/10` |
| `enc_adv_toggle(key, code, hold_ms)` | CMD 0x25 `1 key code16 hold_ms/10` |
| `enc_adv_release(key, code)` | CMD 0x28 `1 key code16` |
| `enc_adv_dks(key, depth_um)` | CMD 0x26 `1 key code16×4 mask×4 depth16`. ARG = 4 × u16 action + 4 masks |
| `enc_adv_multi_point(key)` | CMD 0x27 `1 key code16×3 depth16×3`. ARG = 3 × u16 action + 3 × u16 depth |
| `enc_socd(op, a, b, mode, delay)` | CMD 0x2C (v4): `op a b 0000 0000 0 mode delay16`. op 0 reads key `a`'s pair |
| `enc_depth_duel(a, b)` | CMD 0x2D `1 a b b a` |

`ms/10` rounds half up and clamps to 0..255. u16 values are little-endian.

Decoders (read RX, write OUT, return a count; -2 if RX isn't the expected reply):

| Export | OUT |
|---|---|
| `dec_value(order)` | returns the value byte of a generic reply (polling code, Win/Mac flag, profile, Win-lock) |
| `dec_profile_name(profile)` | the name's UTF-8 bytes (reply `status 70 op p 50 name`); returns its length |
| `dec_lighting()` | 28 bytes: bitmap, brightness, effect, speed, sleep, static colour, effect colour, 7 × (R, G, B) |
| `dec_krgb()` | (keycode, R, G, B) for every real key in the reply; returns the entry count |
| `dec_socd()` | 10 bytes: a, b, value_a16, value_b16, kind, mode, delay16 |

Rule:

| Export | Does |
|---|---|
| `lighting_merge(n)` | ARG[0..n) = current lighting payload, ARG[128..156) = settings in the `dec_lighting` layout. OUT = the payload to write (op 1): bitmap bits 0, 1, 4 from the settings, every other bit kept |

## Added in v3

| Export | OUT | Returns |
|---|---|---|
| `dec_switch_list()` | switch ids as u16le, in the keyboard's order (per-key field 25 indexes this list). The reply to `enc_query(118, -1)` holds big-endian u16 ids from payload[2], ended by 0 or 0xFFFF | the count; -2 if RX isn't an order-118 reply |

## Rust sketch

A Rust core implements the same exports with `#[no_mangle] pub extern "C" fn` and
`static mut` buffers. Build it with `cargo build --target wasm32-unknown-unknown --release`
(no wasm-bindgen), then point `npm run test:core` at the `.wasm`:

```rust
const BUF: usize = 256;
static mut TX: [u8; BUF] = [0; BUF];
#[no_mangle] pub extern "C" fn abi_version() -> i32 { 3 }
#[no_mangle] pub extern "C" fn tx_ptr() -> i32 { unsafe { TX.as_ptr() as i32 } }
#[no_mangle] pub extern "C" fn enc_sync() -> i32 { /* fill TX, return 64 */ 64 }
```
