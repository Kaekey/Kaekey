**Kaekey 0.2.1** fixes the Devices dialog collapsing to an empty horizontal bar in the Linux desktop AppImage and older WebKit engines.

## Changelog since 0.2.0

- Fixed the **Devices** dialog collapsing to a 2 px bar when opened on WebKitGTK 2.52 (used by the Linux AppImage) and older WebKit versions, preventing users from selecting a keyboard or demo device.
- Preserved dialog header sizing and inner scroll containment for both the **Hardware** and **Demo devices** tabs when content overflows the viewport.

[Full changelog](https://github.com/Kaekey/Kaekey/compare/v0.2.0...v0.2.1)

## Before updating

Export each profile you want to keep under **Profiles → Backup & restore (JSON) → Export JSON**. An import writes to the active profile and can also change shared settings such as macros and polling rate.

## Install

Choose the asset for your platform below. `SHA256SUMS.txt` lists the checksums for the installers and Linux device rule.

| Platform | Asset | Installation |
| --- | --- | --- |
| Windows x64 | `Kaekey_0.2.1_x64-setup.exe` | Run the installer. |
| Linux x86-64 | `Kaekey_0.2.1_amd64.AppImage` | Make the downloaded file executable and launch it. |
| macOS, Apple Silicon and Intel | `Kaekey_0.2.1_universal.dmg` | Drag Kaekey to Applications. Hardware support on macOS is unverified. |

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
