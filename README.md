<p align="center"><img src="public/icons/icon.svg" width="96" height="96" alt="Kaekey logo"></p>

<h1 align="center">Kaekey<br><sub lang="ja">変えキー</sub></h1>

<p align="center">Configure Hall-effect keyboards and keypads in your browser or on your desktop. No account required.</p>

<p align="center"><strong><a href="https://kaekey.github.io/Kaekey/app/">Open the web app</a> · <a href="https://github.com/Kaekey/Kaekey/releases/latest">Download for desktop</a> · <a href="https://kaekey.github.io/Kaekey/">Homepage</a></strong></p>

## Try it or connect a keyboard

Open **Choose a device** in the sidebar. If a keyboard is already connected, click its name.

- **Try a layout** under **Demo devices**. Search by model, filter by brand or size, and select a layout preview. Demo settings reset on reload. Simulated features can differ from the physical board.
- **In the browser**, open **Hardware**, choose the matching **(WebHID)** entry and grant access in the browser picker. Use a WebHID-capable browser such as Chrome or Edge over HTTPS or localhost. Previously granted devices appear under **Paired keyboards**.
- **On desktop**, plug in the keyboard or a supported receiver and select it under **Hardware → Keyboards**. The app uses native HID. Windows and Linux also support screen colour sync and audio visualization on boards with live lighting.

Kaekey tries to reconnect automatically on startup and plug-in. Change this under **Settings → App → Auto-connect keyboard**. A manual disconnect suppresses automatic connection on reload. Selecting the board or plugging it in again can reconnect it.

## Supported keyboards

| Model | Connection | What you can configure |
| --- | --- | --- |
| [AULA WIN 68 HE MAX](public/keyboards/aula-win68-he-max.json) | USB | Actuation, rapid trigger, switch presets, lighting, profiles with onboard names, four remap layers, advanced keys and polling rate. Dead zones require protocol 1.0.1 or later. Switch detection requires 1.0.2 or later. |
| [Epomaker G84 HE JIS](public/keyboards/epomaker-g84-he-jis.json) | USB or supported 2.4 GHz receiver | Actuation, rapid trigger, dead zones, release point, global switch presets, main and side lighting, profiles, remaps, advanced keys, macros and polling rate. |
| [SayoDevice O3C](public/keyboards/sayodevice-o3c.json) | USB, experimental | Actuation and rapid trigger on the three analog keys. Live travel requires firmware support. Encoder, display, lighting and remapping controls are unavailable. |

Use **Key tester** to view live travel on compatible firmware. If your model is missing, [open an issue](https://github.com/Kaekey/Kaekey/issues/new) with the exact model, layout and connection type. Keep USB recordings private. See the [volunteer capture guide](volunteer_capture_guide.md) before recording anything.

## Save and restore settings

Onboard settings stay on the keyboard when the app closes. Appearance preferences and custom Epomaker profile labels stay on this computer. Live lighting needs Kaekey running. On desktop, **Settings → App → Keep running in system tray** can keep effects active with the window closed.

1. Before editing, open **Profiles → Backup & restore (JSON) → Export JSON**. Repeat for each onboard profile you want to keep.
2. To restore, select the destination profile first. **Import JSON…** writes to the **active profile** and can also change shared settings such as macros and polling rate.
3. Read any warnings about skipped settings. A connection failure during a restore can leave earlier changes in place. Reconnect and check the device before retrying.

Use **Ctrl+Z** to undo a supported edit and **Ctrl+Shift+Z** to redo it (Command on macOS). Check the top bar for save errors before disconnecting.

**Clone profile** copies profile settings between onboard slots on supported boards. It leaves global settings such as macros and polling rate alone.

## If the device doesn't appear

- Check the exact model and connection in the table. In a browser, grant access to the device under **Hardware**. If several keyboards are available, choose one manually. The **Local server (Python)** option requires a [separate backend](docs/development.md#optional-python-backend).
- On Linux, the current user needs access to the device's `/dev/hidraw*` node. For an AppImage or browser installation, download `70-kaekey.rules` from the [release assets](https://github.com/Kaekey/Kaekey/releases/latest). From the download directory, run the following commands and replug the keyboard or receiver.

  ```sh
  sudo install -m 644 70-kaekey.rules /etc/udev/rules.d/
  sudo udevadm control --reload
  ```

## Contribute

From a checkout with Node.js 24 and npm, run `npm ci` and `npm run dev`. Open <http://127.0.0.1:5173> and select a demo device.

| Task | Guide |
| --- | --- |
| Build, test, package or deploy | [Development guide](docs/development.md) |
| Add a keyboard, driver or page | [Architecture and extension points](docs/development.md#architecture) |
| Work on the app or homepage UI | [Design guidelines](DESIGN.md) |
| Check a protocol implementation | [AULA ABI](wasm/ABI.md) · [Epomaker ABI](wasm/EPOMAKER-ABI.md) · [SayoDevice ABI](wasm/SAYODEVICE-ABI.md) · [O3C wire format](docs/protocols/sayodevice.md) |

### Add a keyboard

For an existing protocol, start with the [definition checklist](docs/development.md#add-a-keyboard). For a new protocol, collect [device information](volunteer_capture_guide.md) first, then follow the [driver guide](docs/development.md#add-a-driver-or-feature).

## License

Kaekey (変えキー, from 変える, “to change”, and キー, “key”) is free software under the [GNU General Public License v3.0 or later](LICENSE). Copyright (C) 2026 the Kaekey contributors.

Kaekey is independent of the device manufacturers. Changing settings is at your own risk. Kaekey never flashes firmware.
