# SayoDevice v2 HID protocol (`sayodevice`)

[Device definition](../../public/keyboards/sayodevice-o3c.json) · [Driver](../../src/lib/drivers/sayodevice.ts) · [WebAssembly ABI](../../wasm/SAYODEVICE-ABI.md) · [Test vectors](../../wasm/fixtures/sayodevice-o3c.json)

The O3C driver supports **actuation, rapid trigger and live travel** on the three analog keys. Live travel depends on the firmware's API list. A command observed during connection does not imply that Kaekey can configure the feature.

The evidence below omits unique identifiers. **Verified** means round-tripped on hardware, **observed** means seen in vendor traffic or code, and **inferred** means unconfirmed. Keep inferred writes off the device.

## Devices

| Model | VID:PID | Config interface (usage page / usage) | Reports | Firmware seen |
|---|---|---|---|---|
| SayoDevice O3C | `0x8089:0x0009` | `0xFF12 / 0x02` (High-Speed 1024 B) | Output + Input, Report ID `0x22` (34), 1023 B payload (1024 B with ID) | `0x090c` (`bcdDevice 9.0c`) |

Other vendor collections on the same composite interface (`Interface 1`, EP2 IN / EP3 OUT `wMaxPacketSize 1024`):
- `0xFF11 / 0x02`: Report ID `0x21` (33), 63 B payload (64 B with ID) — unsolicited live waveform push frames (`echo = 0x00`, `cmd = 0xFF`).
- `0xFF00 / 0x01`: Report ID `0x02`, 63 B payload — firmware flashing path ([forbidden](#forbidden)).
- Standard NKRO keyboard (`0x01`), mouse (`0x03`), and consumer control (`0x04`) reports also share Interface 1.

Vendor software: `https://sayodevice.com/` (Flutter web UI + `sayo_lib_rs` Rust/WASM library). Captured on: 2026-12-16.

### Capture references

The IDs below identify the original analysis records. The linked fixture contains the public test vectors.
- `ev_e7626c6d2ae4bce9e06bdcc370293c6ff376852dfa23ad4b328a04e0f0cb55eb` — `list_browser_targets` (`https://sayodevice.com/`)
- `ev_1515b12005881d81220e7e53cf31ec220bd719eabfb71f1d84808d2b19295f50` — `inspect_web_page` (scripts + console logs)
- `ev_0161827df423acb824d8281fd670ad38d2afa64608c88dd0d04905c8c52de5f5` — `export_web_scripts` (`main.dart.js`, `pkg/sayo_lib_rs.js`)
- `ev_e04bc73d63380d75f14e68a38e0c2a3617d84514a5ebad5138249d7729026839` — `analyze_javascript_application` (`pkg/sayo_lib_rs.js`)
- `ev_1da012555ce4ae073425a2b7630de2653d87f984e41edee9095ad7497d4d3281` — `inspect_analysis_view` (console capture showing `get_key_infos`, `Index does not exist` status `0x10`, `key 0..2 stroke 80`)

## Transport and framing

- **Report ID:** `0x22` (34) for all configuration requests and replies.
- **Report size:** 1023 bytes payload (1024 bytes on the wire including the leading report ID byte), zero-padded after the sub-packet.
- **Outer report header (bytes `0..2` of payload, after Report ID):**
  - `byte[0]`: `echo` (`0x12` for request/response exchanges; `0x00` for unsolicited device broadcasts/push frames).
  - `byte[1..2]`: `u16 LE` checksum.
- **Sub-packet header (starting at `byte[3]`):**
  - `byte[3..4]`: `u16 LE` packed length + status/flags:
    - `len = word & 0x03FF` — byte length of the sub-packet starting at `byte[3]` (minimum `4` for header-only reads).
    - `status = word >> 10` — status/encoding bits (`0x00` = OK; `0x03` / `byte[4] = 0x0c` = UTF-16LE string flag; `0x10` / `byte[4] = 0x40` = index does not exist / bad status).
  - `byte[5]`: `cmd` (`u8`) — command ID.
  - `byte[6]`: `index` (`u8`) — element index (e.g., key index `0..2`), or sub-command for `0x15`.
  - `byte[7 .. 3 + len - 1]`: command payload.

### Checksum
16-bit unsigned little-endian word sum (`mod 65536`) over `[reportId, echo, 0x00, 0x00, byte[3], byte[4], ...]` with the checksum field zeroed (and an odd trailing byte zero-padded). Verified across all **170,490** captured reports (`OK = 170490, BAD = 0`).

**Worked example (`save_all`, `cmd 0x0d`):**
- Report ID `0x22`, payload bytes: `12 [csLo csHi] 06 00 0d 00 96 72` (followed by zeros)
- Words: `0x1222` (`22 12`) + `0x0000` + `0x0006` (`06 00`) + `0x000d` (`0d 00`) + `0x7296` (`96 72`)
- Sum: `0x1222 + 0x0006 + 0x000d + 0x7296 = 0x84cb` → bytes `cb 84`
- Wire payload: `12 cb 84 06 00 0d 00 96 72 00 ...` (matches captured `save` mark byte-for-byte).

### Reply matching and persistence

[The driver](../../src/lib/drivers/sayodevice.ts) opens the device only if the model code is nonzero and the API list includes `0x1c` and `0x0d`. It enables telemetry only when `0x15` is present.

The [context](../../src/lib/drivers/sayodevice/context.ts) passes the command and index to [DriverSession](../../src/lib/drivers/session.ts). A queued cancellation sends nothing. After dispatch, cancellation rejects the caller while the session briefly waits for the reply. If that wait expires or a required reply times out, the session blocks that command and index until reconnect.

- Ignore unsolicited packets on Report ID `0x21` or with `echo === 0x00` (e.g., `cmd 0xFF` live waveform).
- Match replies by `reportId === 0x22`, `echo === 0x12`, `cmd`, and `index`.
- Check `status = (byte[4] >> 2)` (with `len = byte[3] | ((byte[4] & 0x03) << 8)`): `status === 0x10` indicates out-of-range index; non-zero status on normal commands is an error.
- **Persistence:** `0x1c` writes take effect immediately in RAM and echo back updated state; sending `cmd 0x0d` (`save_all`) commits RAM changes to flash.

## Commands

Request and reply examples start at payload byte 3, after the echo and checksum. All offsets exclude the report ID.

| Cmd | Name (Kaekey terms) | Dir | Request | Reply | Units / notes | Vendor action | REA evidence | Confidence |
|---|---|---|---|---|---|---|---|---|
| `0x00` | device info & API list | read | `04 00 00 00` | `2b 00 00 00 <model u16> <ver u16> ... <api_list[]>` | `model=0x0004`, `ver=0x090c`, followed by supported command IDs | connect | `ev_1515b120…`, `ev_e04bc73d…` | verified |
| `0x01` | device name | read | `04 0c 01 00` | `34 0c 01 00 <utf16le...>` | UTF-16LE product string (`"SayoDevice O3C"`) | connect | `ev_1515b120…` | verified |
| `0x02` | system info | read | `04 00 02 00` | `30 00 02 00 <lcdW u16> <lcdH u16> <hz u16> ... <vid u16> <pid u16> ...` | `160x80 @ 60 Hz`, `0x8089:0x0009` | connect | `ev_1515b120…`, `ev_e04bc73d…` | verified |
| `0x0d` | save to flash | write | `06 00 0d 00 96 72` | `04 00 0d 00` | Constant `0x7296` (`96 72`) payload commits settings to flash | click Save | `ev_1515b120…`, `ev_0161827d…` | verified |
| `0x15` | live key travel | read | `05 00 15 01 <keyIdx>` | `0a 00 15 01 <k0 u16> <k1 u16> <k2 u16>` | Travel in µm (`0..4000` = `0.000..4.000 mm`) for all 3 keys simultaneously | live waveform / key tester | `ev_1515b120…` | verified |
| `0x1c` | analog key settings (v2) | read | `04 00 1c <keyIdx>` | `1c 00 1c <keyIdx> <24-byte struct>` | `keyIdx` `0..2` (`0x03` returns status `0x10`) | connect / open Analog Key | `ev_1515b120…`, `ev_0161827d…`, `ev_1da01255…` | verified |
| `0x1c` | analog key settings (v2) | write | `1c 00 1c <keyIdx> <24-byte struct>` | `1c 00 1c <keyIdx> <24-byte struct>` | Full 24-byte record; **must read-modify-write** to preserve calibration/polarity/switch bytes | change Trigger, Release, RT Mode, RT Trigger, RT Release, Full Stroke, Speed/Stable, Stroke | `ev_1515b120…`, `ev_0161827d…`, `ev_1da01255…` | verified |

### 0x1c Analog Key (AnalogKeyInfo2) payload layout

The 24-byte record starts at report payload byte 7.

All multi-byte fields are little-endian unsigned integers.

| Report offset | Payload offset | Type | Field | Units / meaning |
|---|---|---|---|---|
| `7..8` | `0..1` | `u16` | `raw_data` | Live Hall ADC sample (read-only; echo back from read on write) |
| `9..10` | `2..3` | `u16` | `raw_um` | Live travel depth in µm (read-only; echo back or `0` on write) |
| `11..12` | `4..5` | `u16` | `zero_pos` | Calibrated rest ADC (**must preserve** on write) |
| `13..14` | `6..7` | `u16` | `max_value` | Calibrated bottom-out ADC (**must preserve** on write) |
| `15` | `8` | `u8` | `stroke` | Total switch travel in `0.05 mm` steps (`80` = `4.000 mm`, `70` = `3.500 mm`) |
| `16` | `9` | `u8` | `rt_mode` | `0` = Normal (RT off); `1` = RT on (Full Stroke off); `2` = RT on + Full Stroke on (default Speed/Stable 2); `3..4+` = higher stability levels |
| `17` | `10` | `u8` | `polar` | Magnet polarity (**must preserve** on write) |
| `18` | `11` | `u8` | `switch_type` | Switch preset/type (**must preserve** on write) |
| `19..20` | `12..13` | `u16` | `trigger_level` | Actuation point in µm (`600` = `0.600 mm`, `1200` = `1.200 mm`, `2000` = `2.000 mm`) |
| `21..22` | `14..15` | `u16` | `release_level` | Independent release point in µm (`300` = `0.300 mm`, `450` = `0.450 mm`, `500` = `0.500 mm`; vendor UI keeps `release_level <= trigger_level`) |
| `23..24` | `16..17` | `u16` | `rapid_trigger_top` | RT upper boundary in µm (preserved on write unless explicitly supported) |
| `25..26` | `18..19` | `u16` | `rapid_trigger_area` | RT lower boundary in µm (`<= stroke * 50`, e.g. `3950` for `4.000 mm` stroke; preserved on write) |
| `27..28` | `20..21` | `u16` | `rapid_trigger_level` | RT press sensitivity in µm (`100` = `0.100 mm`, `300` = `0.300 mm`, `500` = `0.500 mm`) |
| `29..30` | `22..23` | `u16` | `rapid_release_level` | RT release sensitivity in µm (`200` = `0.200 mm`, `400` = `0.400 mm`, `600` = `0.600 mm`) |

### Other commands observed during connection
- `0x03`: Device options (`OptionalBytes` — USB speed / polling rate, sleep/LCD timeout, etc.)
- `0x10`: Key bindings (`KeyInfo`, indices `0..5`: 3 main keys + 3 rotary encoder actions)
- `0x11`: Key LEDs (`LedInfo`, indices `0..2`)
- `0x12`: Color tables (`ColorTable`, indices `0..5`)
- `0x1d`, `0x25`: Screen / LCD elements
- `0x26`: Device status/state record

## Key addressing

The SayoDevice O3C has 3 Hall-effect keys addressed by zero-based `keyIndex` (`0`, `1`, `2`):

| `keyIndex` | Physical position | Default label |
|---|---|---|
| `0` | Left key | Key 1 (`k1`) |
| `1` | Middle key | Key 2 (`k2`) |
| `2` | Right key | Key 3 (`k3`) |

*(Indices `3..5` exist in `cmd 0x10` for the rotary encoder CCW/CW/press, which are non-analog and return status `0x10` on `cmd 0x1c`.)*

## Driver behavior

[Magnetic settings](../../src/lib/drivers/sayodevice/magnetic.ts) validate the requested distances and key IDs before I/O. Each batch reads and updates the full `0x1c` record for each distinct key, then sends one `0x0d` commit. The operation queue keeps multi-key reads and writes from interleaving.

| Operation | Fields and constraints |
| --- | --- |
| Actuation | Set `trigger_level` in µm. Preserve `release_level` unless it exceeds the new trigger, then lower it to match. The driver reads the release value but offers no separate dead-zone or release setter. |
| Rapid trigger | Disable with `rt_mode = 0`. Enabling preserves an existing nonzero mode or selects `2`. Omitted press and release sensitivities retain their current values. Calibration, stroke, polarity, switch type and RT bounds stay intact. |
| Telemetry | Send `0x15` with subcommand `0x01` and key index `0`. One reply contains travel for all three analog keys. Convert µm to mm at the driver boundary. |

## Extending support

For remaps, LEDs, polling rate or new models, first establish the encoding using the [capture guide](../../volunteer_capture_guide.md). Keep raw captures private. Verify the semantics of `rapid_trigger_top` and `rapid_trigger_area` before exposing them as dead zones. A release threshold alone is insufficient.

Follow the [driver guide](../development.md#add-a-driver-or-feature). Update the [ABI reference](../../wasm/SAYODEVICE-ABI.md), add independent vectors to the [core tests](../../wasm/test-sayodevice-core.ts) and exercise the change in the [mock driver tests](../../wasm/test-sayodevice-driver.ts). The [hardware test](../../wasm/test-sayodevice-hw.ts) writes to key 1 and compares the restored state. Read the [hardware precautions](../development.md#hardware-checks) before running it.

## Forbidden

Keep these operations out of both the core and the driver.

| Cmd / Report ID | What | Why forbidden | Evidence |
|---|---|---|---|
| Report ID `0x02` | Firmware flash (`hid_device_send_firmware`) | Flashes MCU firmware; brick risk | `ev_0161827d…` (`sayo_lib_rs_bg.wasm` / `sayo_lib_rs.js`) |
| Bootloader entry (`sayo_device_into_bootloader`) | Enter DFU / bootloader mode | Leaves keyboard in bootloader | `ev_0161827d…` |
| Reboot (`sayo_device_reboot`) | Force MCU reboot | Unnecessary reset / USB disconnect | `ev_0161827d…` |
| Factory recovery (`sayo_device_recovery`) | Wipe user settings / factory reset | Destroys user configuration | `ev_0161827d…` |
| Device lock/unlock (`sayo_device_lock_device` / `unlock_device`) | Security lock state | Could lock out user | `ev_0161827d…` |
| Calibration / `reset_zero_pos` | Hall-effect calibration & zero reset | Corrupts switch calibration | `ev_1515b120…` (`main.dart.js`) |
