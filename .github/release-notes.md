**Kaekey** (変えキー) configures Hall-effect keyboards and keypads. Use the desktop app with native USB access, or [try the web app](https://kaekey.github.io/Kaekey/app/) without installing anything.

## Device support

- **AULA WIN 68 HE MAX** over USB and **Epomaker G84 HE JIS** over USB or a supported 2.4 GHz receiver. Both support per-key actuation, rapid trigger, lighting, remaps and profiles. Features vary by model and firmware.
- **SayoDevice O3C** has experimental USB support for actuation, rapid trigger and live travel on its three analog keys. Live travel requires compatible firmware.
- **Demo devices** let you search by model and preview layouts without hardware.

Before making changes, use **Profiles → Export JSON** to back up the active profile. Onboard settings persist after you quit. Live lighting requires Kaekey to stay running.

## Install

Choose the asset for your platform below. `SHA256SUMS.txt` lists the checksums for the installers and Linux device rule.

| Platform | Asset | Installation |
| --- | --- | --- |
| Windows x64 | `-setup.exe` | Run the installer. |
| Linux x86-64 | `.AppImage` | Make the downloaded file executable and launch it. |
| macOS, Apple Silicon and Intel | `.dmg` | Drag Kaekey to Applications. Hardware support on macOS is unverified. |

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
