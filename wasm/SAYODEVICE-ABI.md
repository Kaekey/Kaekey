# SayoDevice v2 protocol core · WebAssembly ABI v1

[Development guide](../docs/development.md) · [AssemblyScript core](sayodevice-core-as/assembly/index.ts) · [TypeScript wrapper](../src/lib/core/sayodevice-core.ts) · [Golden vectors](fixtures/sayodevice-o3c.json)

Reference device — SayoDevice O3C, USB `8089:0009`, firmware `0x090c`.
The module has no host imports. Its functions use `i32` arguments and results,
with four fixed 1024-byte buffers in exported linear memory.

Run `npm run test:core:sayodevice` to rebuild and test the bundled implementation.
To test a replacement, run `node wasm/test-sayodevice-core.ts path/to/new.wasm`
from the repository root.

## Buffers

| Export | Direction | Used for |
|---|---|---|
| `tx_ptr()` | core → host | encoded 1023-byte Report ID `0x22` payload (encoders write here) |
| `rx_ptr()` | host → core | received 1023-byte Report ID `0x22` payload (decoders read here) |
| `arg_ptr()` | host → core | variable-length encoder input (24-byte `AnalogKeyInfo2` struct) |
| `out_ptr()` | core → host | decoder output |
| `buf_size()` | | size of each buffer: `1024` |
| `report_size()` | | HID report payload length without report ID: `1023` |

Return values `< 0` are errors: `-1` bad argument, `-2` unexpected/invalid reply or checksum mismatch.

## Wire format (for reference)

The transport handles report ID `0x22` separately. The core sees the 1023-byte
payload starting at the echo byte. `rx_match` identifies a candidate reply.
Decoders check its framing, status and checksum. See the [O3C protocol notes](../docs/protocols/sayodevice.md#transport-and-framing)
for the header, checksum calculation and analog record layout. The core excludes
[firmware, recovery, lock and calibration commands](../docs/protocols/sayodevice.md#forbidden).

## Exports

### Meta
`abi_version()` (`1`), `tx_ptr()`, `rx_ptr()`, `arg_ptr()`, `out_ptr()`, `buf_size()` (`1024`),
`report_size()` (`1023`), `memory`.

### Matching & rules
- `rx_match(rxLen, expectedCmd, expectedIndex)` → `1` if `RX` matches echo/cmd/index, else `0`
- `rt_enabled(rtMode)` → `1` if `rtMode != 0`, else `0`
- `with_rt_enabled(rtMode, enabled)` → `0` when disabling; preserves existing non-zero `rtMode` when
  enabling, or defaults to `2` (Full Stroke RT default) when transitioning from `0`

### Encoders (write TX, return 1023 or -1)
- `enc_device_info()` (`cmd 0x00`)
- `enc_device_name()` (`cmd 0x01`, `status 0x03`)
- `enc_system_info()` (`cmd 0x02`)
- `enc_save_all()` (`cmd 0x0d`, payload `0x7296`)
- `enc_hall_info_um(keyIndex)` (`cmd 0x15`, `sub 0x01`)
- `enc_get_analog_key2(keyIndex)` (`cmd 0x1c`, read)
- `enc_set_analog_key2(keyIndex)` (`cmd 0x1c`, write; reads 24-byte `AnalogKeyInfo2` from `ARG[0..23]`)

### Decoders (read RX, verify checksum & status, write OUT)
- `dec_device_info(rxLen)` → `5 + apiCount` bytes (`modelCode u16le`, `ver u16le`, `apiCount u8`, `apiIds[]`)
- `dec_device_name(rxLen)` → raw UTF-16LE bytes
- `dec_system_info(rxLen)` → 10 bytes (`lcdWidth u16le`, `lcdHeight u16le`, `lcdHz u16le`, `vid u16le`, `pid u16le`)
- `dec_save_all(rxLen)` → `1` on OK, `-2` on error
- `dec_hall_info_um(rxLen)` → `2 * keyCount` bytes (packed `u16le` travel in µm per key)
- `dec_analog_key2(rxLen, expectedIndex)` → 24-byte `AnalogKeyInfo2` struct in `OUT[0..23]`
