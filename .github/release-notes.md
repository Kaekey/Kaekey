**Kaekey 0.2.0** adds experimental SayoDevice O3C support, lets you preview switches and live lighting on the keyboard, and checks backups against the connected device before writing settings.

## Changelog since 0.1.2

### Devices and demos

- **SayoDevice O3C** owners can set actuation and rapid trigger on all three analog keys over USB. Open **Key tester** to see live travel on compatible firmware. The encoder, display, lighting and remapping controls are still unavailable.
- Native HID and WebHID now handle numbered reports up to 1,024 bytes. The Linux device rule includes the O3C. If you installed an older rule, replace it using the steps below.
- **Demo devices** now offers search, brand and size filters, sorting, recent models, grid and list views, and layout previews. Switching devices clears stale keycodes and copied settings. Demos hide remapping, advanced keys and macros when the required keycodes are unavailable.

### Keyboard view and appearance

- Toggle per-key switch graphics, hover over a key to inspect it, and watch live RGB change through the switch diffusers on the keyboard preview.
- Settings now has tabs. Choose a solid or gradient accent, customize the colours and select Sharp, Crisp or Rounded corners. The default look uses Studio Blue and Crisp corners.
- Simplified the Switches page and lighting controls, improved labels and fixed sliders and panels that overflowed on narrow windows. The full switch database now loads on demand.
- Updated the desktop, tray and web icons and the Windows installer artwork to match the blue 変 mark.

### Backups and profiles

- Import now checks the entire file against the target keyboard before the first write. Invalid advanced key combinations, oversized lighting palettes and malformed settings are caught before they can overwrite existing bindings.
- Backups with zero sensitivity distances now restore correctly when rapid trigger is off. Paste, undo, export and restore respect whether the board supports an independent release point.
- Restore and clone report skipped settings and partial failures. If the connection drops during a write, earlier changes may remain. Reconnect and check the device before retrying.

### Reliability and driver changes

- AULA now validates settings before applying changes. Overlapping lighting, rapid trigger and device updates no longer lose changes or toggle the same setting twice.
- AULA and SayoDevice keep multi-key reads consistent during edits. SayoDevice saves related changes together. Late replies after cancellation or timeout can no longer supply stale values to the next request. Reconnect if a timed-out command is blocked.
- Disconnecting cancels pending reads, including per-key colours. AULA and Epomaker restore saved lighting at most once during shutdown, even after a failed release.
- The optional local server connection checks responses, preserves cancellation and reports when a settings change requires reconnecting.
- All five drivers share a common contract for features and keycodes. The hardware drivers reuse session handling, validation and WebAssembly loading. New conformance, lifecycle and architecture tests cover these boundaries.
- Updated the device and protocol guides, added a volunteer capture guide and refreshed the homepage screenshots and contributor documentation.

Thanks to [codeleux](https://github.com/codeleux) for numbered HID reports and O3C support. [Full changelog](https://github.com/Kaekey/Kaekey/compare/v0.1.2...v0.2.0)

## Before updating

Export each profile you want to keep under **Profiles → Backup & restore (JSON) → Export JSON**. An import writes to the active profile and can also change shared settings such as macros and polling rate.

## Install

Choose the asset for your platform below. `SHA256SUMS.txt` lists the checksums for the installers and Linux device rule.

| Platform | Asset | Installation |
| --- | --- | --- |
| Windows x64 | `Kaekey_0.2.0_x64-setup.exe` | Run the installer. |
| Linux x86-64 | `Kaekey_0.2.0_amd64.AppImage` | Make the downloaded file executable and launch it. |
| macOS, Apple Silicon and Intel | `Kaekey_0.2.0_universal.dmg` | Drag Kaekey to Applications. Hardware support on macOS is unverified. |

Windows or macOS may warn about an unrecognized publisher. The macOS build uses an ad hoc signature. Screen colour sync and audio visualization are available on Windows and Linux.

### Linux device access

If the app cannot open your keyboard, download `70-kaekey.rules` from this release. In its download directory, run the commands below, then unplug and reconnect the keyboard or receiver.

```sh
sudo install -m 644 70-kaekey.rules /etc/udev/rules.d/
sudo udevadm control --reload
```

### Upgrading from 0.1.0 or 0.1.1

Kaekey tries to move local preferences from the old app ID on first launch. It leaves an existing destination folder intact. This migration does not change onboard settings.

[Report a problem](https://github.com/Kaekey/Kaekey/issues/new) with your OS, model, firmware and connection type. Keep raw USB captures private.

Kaekey is independent of the device manufacturers and never flashes firmware.
