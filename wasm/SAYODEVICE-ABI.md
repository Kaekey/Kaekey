# SayoDevice v2 protocol core: WebAssembly ABI v1

The protocol core is a **sans-I/O** WebAssembly module mirroring `wasm/ABI.md` (AULA) and
`wasm/EPOMAKER-ABI.md` (Epomaker). It builds 1023-byte HID Report ID `0x22` payloads and parses
replies for SayoDevice Hall-effect keypads (verified on the **SayoDevice O3C**, `0x8089:0x0009`,
firmware `0x090c`). It performs no I/O and has **no host imports**:

- every export takes and returns **`i32` only**;
- data moves through **four fixed 1024-byte buffers** in exported linear `memory`;
- no allocator, no strings, no exceptions, no host imports, no wasm-bindgen.

A replacement is correct when `npm run test:core:sayodevice` (or
`node wasm/test-sayodevice-core.ts path/to/new.wasm`) passes against the golden vectors in
`wasm/fixtures/sayodevice-o3c.json`.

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

All configuration exchanges use USB HID Output/Input Reports on **Report ID `0x22` (34)**
(1023-byte payload, zero-padded):

- **Header (`byte[0..2]`):** `echo = 0x12`, `checksum = u16 LE`
- **Checksum:** 16-bit unsigned little-endian word sum (`mod 65536`) over
  `[0x22, echo, 0x00, 0x00, byte[3], byte[4], ...]` (odd trailing byte zero-padded)
- **Sub-packet header (`byte[3..6]`):**
  - `len = (byte[3] | ((byte[4] & 0x03) << 8))` (length starting at `byte[3]`)
  - `status = byte[4] >> 2` (`0x00` = OK, `0x03` = UTF-16LE string, `0x10` = invalid index)
  - `cmd = byte[5]`, `index = byte[6]`
- **Intentionally omitted (K6):** Report ID `0x02` firmware flashing, bootloader entry, reboot,
  factory recovery, device lock/unlock, and calibration/zero-reset commands are never defined or
  encodable.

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
