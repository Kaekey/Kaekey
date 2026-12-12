**New in this version:** the desktop app's internal ID changes from `io.github.viber-kb.kaekey` to `io.github.kaekey.kaekey`, to match the project's new home. Your app settings (theme, accent colour, auto-connect and so on) move over automatically the first time you open it. Settings on the keyboard itself aren't affected.

**Kaekey** (変えキー) is a free, open-source configurator for analog (Hall-effect) keyboards. Set actuation, rapid trigger, dead zones, lighting, remaps and advanced keys. Everything is saved on the keyboard itself, so it keeps working without Kaekey.

**Supported keyboards:** AULA WIN 68 HE MAX · Epomaker G84 HE JIS

## Download

| System | File | |
|---|---|---|
| **Windows** 10 / 11 | `Kaekey_0.1.2_x64-setup.exe` | Installer |
| **Linux** | `Kaekey_0.1.2_amd64.AppImage` | Ubuntu 24.04, Fedora 40, Debian 13 or newer |
| **macOS** | `Kaekey_0.1.2_universal.dmg` | **Not tested yet.** Apple Silicon and Intel |

These builds aren't code-signed, so your system warns you the first time you open them.

### Windows
If SmartScreen appears, click **More info → Run anyway**.

### Linux
Make the AppImage executable and run it:

```sh
chmod +x Kaekey_0.1.2_amd64.AppImage
./Kaekey_0.1.2_amd64.AppImage
```

If Kaekey can't open your keyboard, download `70-kaekey.rules` below and run this once, then replug the keyboard:

```sh
sudo cp 70-kaekey.rules /etc/udev/rules.d/
sudo udevadm control --reload && sudo udevadm trigger
```

### macOS
Nobody has tried Kaekey on a Mac with a real keyboard yet, so expect rough edges, and please [report what you find](https://github.com/Kaekey/Kaekey/issues). Screen colour sync and the audio visualizer aren't available on macOS.

Drag Kaekey to Applications and open it. When macOS blocks it, go to **System Settings → Privacy & Security** and click **Open Anyway**.

---
Kaekey is an independent project, not affiliated with AULA, Epomaker or any keyboard maker. Changing keyboard settings is at your own risk; Kaekey never flashes firmware.
