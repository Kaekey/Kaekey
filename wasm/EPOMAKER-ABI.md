# Epomaker RY5088 protocol core · WebAssembly ABI v1

[Development guide](../docs/development.md) · [AssemblyScript core](epomaker-core-as/assembly/index.ts) · [TypeScript wrapper](../src/lib/core/epomaker-core.ts) · [Golden vectors](fixtures/epomaker-g84-he-jis.json)

Reference device — Epomaker G84 HE JIS, device ID `3703`, firmware `ID3703_V404`.
The module has no host imports. Its functions use `i32` arguments and results,
with four fixed 512-byte buffers in exported linear memory.

Run `npm run test:core:epomaker` to rebuild and test the bundled implementation.
To test a replacement, run `node wasm/test-epomaker-core.ts path/to/new.wasm`
from the repository root.

## Buffers

| Export | Direction | Used for |
|---|---|---|
| `tx_ptr()` | core → host | encoded 64-byte feature report (encoders write here) |
| `rx_ptr()` | host → core | received 64-byte feature report (decoders read here) |
| `arg_ptr()` | host → core | variable-length encoder input (RGB buffers, DKS state bytes, macro buffers) |
| `out_ptr()` | core → host | decoder output |
| `buf_size()` | | size of each buffer: `512` |

Return values `< 0` are errors: `-1` bad argument, `-2` unexpected/invalid reply.

## Wire format (for reference)

The core builds 64-byte feature reports (report ID `0x00`). The
[dongle transport](../src/lib/transport/epomaker-dongle.ts) handles receiver status,
target selection and cached replies outside this ABI. The fixtures come from
the Epomaker generator in Viber-Drivers.

- **Bit7 checksum**: `buf[7] = (255 - (sum(buf[0..6]) & 0xFF)) & 0xFF`
- **Bit8 checksum**: `buf[8] = (255 - (sum(buf[0..7]) & 0xFF)) & 0xFF` (`0x07 SET_LEDPARAM` and `0x08 SET_SLEDPARAM`)
- Destructive opcodes (`0x01`, `0x7F`, `0xAC`, `0xBA`, `0xCC`, `0xF8`) are intentionally omitted.

## Exports

### Meta
`abi_version()` (`1`), `tx_ptr()`, `rx_ptr()`, `arg_ptr()`, `out_ptr()`, `buf_size()` (`512`), `memory`.

### Encoders (write TX, return 64 or -1)
- Diagnostics: `enc_get_usb_version()`, `enc_get_rf_version()`, `enc_get_battery()`, `enc_get_feature_list()`
- Lighting: `enc_get_key_light()`, `enc_set_key_light(mode, brightness, speed, r, g, b, dazzle, option)`,
  `enc_get_side_light()`, `enc_set_side_light(mode, brightness, speed, r, g, b, dazzle, option)`,
  `enc_get_user_picture(slot, page)`, `enc_set_user_picture(slot, pktIdx)` (ARG: 384-byte RGB buffer),
  `enc_sync_color(pktIdx)` (ARG: 384-byte RGB buffer)
- Magnetic (`0x65`/`0xE5`): `enc_get_magnetic_bulk(subOp, page)`, `enc_set_magnetic_u8(subOp, slot, val, save)`,
  `enc_set_magnetic_u16(subOp, slot, val, save)`, `enc_set_magnetic_bytes(subOp, slot, len, save)` (ARG: payload bytes)
- Settings: `enc_get_polling_rate()`, `enc_set_polling_rate(rateCode)`, `enc_get_profile()`, `enc_set_profile(profile)`,
  `enc_get_debounce()`, `enc_set_debounce(level)`, `enc_get_kb_options()`,
  `enc_set_kb_options(osMode, fnIndex, antiGhosting, rtStability, wasdSwap)`,
  `enc_get_auto_os()`, `enc_set_auto_os(enabled)`,
  `enc_get_sleep_time()`, `enc_set_sleep_time(btSleep, rf24Sleep, btDeep, rf24Deep)`
- Keymap / Fn / Macros: `enc_get_key_matrix(profile, layer, page)`,
  `enc_set_key_matrix(profile, slot, layer, save, b0, b1, b2, b3, dataLen)`,
  `enc_get_fn_matrix(sysCode, fnLayer, page)`, `enc_set_fn_key(sysCode, fnLayer, slot, modMask, hidCode)`,
  `enc_set_fn_key_raw(sysCode, fnLayer, slot, b0, b1, b2, b3)`,
  `enc_get_macro_paired256(slot, pktIdx)`, `enc_set_macro_page(slot, page)` (ARG: 256-byte macro buffer)

### Decoders (read RX, write OUT)
- `dec_usb_version()` → 7 bytes (`deviceId u32le`, `usbVersion u16le`, `supportsLightSync u8`)
- `dec_rf_version()` → `u16` (or `-2`)
- `dec_battery()` → `0..100` (or `-2`)
- `dec_feature_list()` → 3 bytes (`supported`, `precisionCode`, `supportsGamepad`)
- `dec_key_light()` / `dec_side_light()` → 8 bytes (`mode, brightness, speed, r, g, b, dazzle, option`)
- `dec_polling_rate()` → `0..6` (or `-2`)
- `dec_profile()` → `0..3` (or `-2`)
- `dec_debounce()` → `u8`
- `dec_kb_options()` → 5 bytes (`osMode, fnIndex, antiGhosting, rtStability, wasdSwap`)
- `dec_auto_os()` → `1` for enabled, `0` otherwise, `-2` for an unexpected command
- `dec_sleep_time()` → 8 bytes (4 × `u16le` seconds)
- `dec_live_travel_page(pageIdx)` → 64 bytes in OUT (zeroed on command echo; returns 64 on live data, 0 on echo)

### Rules
- `mode_rt(modeByte)`, `mode_adv(modeByte)`, `with_rt(modeByte, rt)`
- `pack_dks_states(s0, s1, s2, s3)`, `unpack_dks_state(packed, idx)`
- `bulk_pages(subOp)`
