<p align="center"><img src="assets/logo.svg" width="96" height="96" alt="Kaekey logo"></p>

<h1 align="center">Kaekey <sub>変えキー</sub></h1>

<p align="center">A web configurator for analog (Hall-effect) keyboards. No install, no account: open it in your browser and plug in your keyboard.</p>

<p align="center"><em>Kaekey</em> (変えキー, said <em>ka-e kī</em>) comes from 変える, "to change", and キー, "key": it changes how your keys behave.</p>

<p align="center"><strong><a href="https://kaekey.github.io/Kaekey/">Homepage</a> · <a href="https://kaekey.github.io/Kaekey/app/">Open the app</a> · <a href="https://github.com/Kaekey/Kaekey/releases/latest">Download</a></strong></p>

Kaekey is built with **Svelte 5 + TypeScript + Vite**. It runs entirely in the browser and talks to
keyboards over **WebHID** (Chrome, Edge and other Chromium browsers, over HTTPS or localhost). The
keyboard protocol lives in a small **WebAssembly** core.

## Supported keyboards

| Keyboard | Status |
|---|---|
| AULA WIN 68 HE MAX | Full support |
| Epomaker G84 HE JIS | Full support |
| SayoDevice O3C | Experimental |

More can be added with a JSON definition and a driver (see below). **Demo devices** let you try
every page without hardware.

## Features

- **Per-key performance:** actuation point, rapid trigger, top/bottom dead zones and switch type,
  with a live key-travel view.
- **Lighting:** saved effect, brightness, speed, direction, sleep timer and colour slots; live
  painting; saving painted keys as per-key colours.
- **Profiles:** switch and (where supported) rename the onboard profiles.
- **Remapping:** 4 layers (base + Fn1–3) with a searchable key picker; Win/Mac mode and Win-lock.
- **Advanced keys:** mod-tap, toggle, release trigger, dynamic keystroke (experimental),
  multi-point, SOCD and depth duel (of two keys, the deeper-pressed one wins).
- **Device:** polling rate (125 Hz–8 kHz). The keyboard reconnects over USB and Kaekey follows it.
- **Undo / redo** for every change (Ctrl+Z / Ctrl+Shift+Z).
- **Key tester** with live analog travel.

Everything is saved on the keyboard itself, so it keeps working without Kaekey.

## Run it

```bash
npm install
npm run dev        # http://127.0.0.1:5173 with hot reload
npm run check      # type-check (svelte-check)
npm run build      # the app as static files in dist/
npm run build:site # homepage + app, as published, in _site/
npm run preview    # serve the build at http://127.0.0.1:4173

npm run test:core  # protocol cores vs golden vectors + Epomaker driver tests
npm run test:hw    # real driver + core against a plugged-in keyboard (Linux hidraw)
```

`dev`, `build` and the tests compile the AssemblyScript cores first (`npm run build:wasm`).
`dist/` is plain static files with relative paths, so it can go on any static host. WebHID needs
HTTPS or `localhost`.

Every push to `main` publishes `_site/` to GitHub Pages (`.github/workflows/deploy.yml`): the
homepage from `site/` at <https://kaekey.github.io/Kaekey/>, and the app at
<https://kaekey.github.io/Kaekey/app/>. The homepage is plain HTML, CSS and JS, and isn't part of the desktop
app. Its link preview image, `site/og.png`, is rendered from `assets/og-image.html`.

Open **Devices → AULA (WebHID)** or **Devices → Epomaker (WebHID)** and pick your keyboard. After
the first time it appears under **Paired keyboards** and reconnects automatically on reload.

On Linux, Chromium needs read/write access to the keyboard's `/dev/hidraw*` node (usually a udev
`uaccess` rule; it already works if the vendor's web driver works).

## Desktop app (Tauri)

The same UI also ships as a desktop app. Desktop webviews have no WebHID, so there HID runs in
Rust (`src-tauri/src/hid.rs`, via hidapi) and everything else (pages, drivers, wasm cores) is
shared code.

```bash
npm run desktop:dev     # app window with hot reload (starts Vite)
npm run desktop:build   # installers in src-tauri/target/release/bundle/
```

Ready-made installers (Windows, Linux AppImage, and an untested macOS build) are on the
[releases page](https://github.com/Kaekey/Kaekey/releases). Pushing to a `release/*` branch builds
them into a draft release; see `.github/workflows/release.yml`.

Needs Rust and the [Tauri prerequisites](https://tauri.app/start/prerequisites/). On Fedora:
`webkit2gtk4.1-devel libsoup3-devel gtk3-devel librsvg2-devel openssl-devel systemd-devel pipewire-devel clang-devel`
(on Atomic/Bazzite, use a toolbox or distrobox). `cargo test -- --ignored` in `src-tauri/` runs a
read-only HID check against a plugged-in AULA keyboard.

On Linux the app needs access to the keyboard's `/dev/hidraw*` node: the .deb and .rpm install
`src-tauri/udev/70-kaekey.rules`; otherwise copy it to `/etc/udev/rules.d/`. Add new keyboards'
VID/PID there too.

**Desktop-only features.** Screen colour sync and the audio visualizer capture natively
(`src-tauri/src/capture/`, used through `src/lib/native-capture.ts`) and are hidden in the web app.
On Linux the screen comes from the xdg-desktop-portal ScreenCast (PipeWire) and audio from PipeWire
(default output's monitor, or the default mic). On Windows audio is WASAPI (loopback of the default
output, or the default mic) and the screen is the primary display via GDI. The FFT matches the Web
Audio analyser. macOS shows them as not available yet.

The Windows backends can be tried under Wine from Linux: with `mingw64-gcc`, Wine (`wine-core`,
`wine-common`, `wine-pulseaudio`) and the `x86_64-pc-windows-gnu` Rust target, build with
`cargo test --target x86_64-pc-windows-gnu --lib --no-run` and run the test `.exe` with
`wine <exe> capture --ignored --nocapture`.

**Keeping web and desktop in step.** Shared code never calls platform APIs directly:

- HID goes through `HidBackend` (`src/lib/transport/hid-backend.ts`); device glue for every
  family is in `src/lib/drivers/hid-devices.ts` and works over WebHID and native HID alike.
  A new keyboard family is one `HidFamily` entry there.
- Saving files, OK/Cancel prompts and "is this the desktop app" live in `src/lib/platform.ts`
  (`saveFile`, `confirmDialog`, `desktop`, `here`).
- `npm run check` (and CI) runs `check:platform`, which fails if `navigator.hid`, `@tauri-apps/*`,
  downloads, `confirm()`/`alert()` or `navigator.mediaDevices` appear outside those wrappers.

## Architecture

```
UI (Svelte)  →  Driver interface (base.ts)  →  AulaDriver (aula.ts) · EpomakerDriver (epomaker.ts)
                                                 ├─ protocol cores: public/wasm/{aula,epomaker}_core.wasm
                                                 └─ Transport: WebHID (browser) · Rust/hidapi (desktop) · hidraw/mock (tests)
```

- **Protocol core (WebAssembly):** builds and parses the keyboard's reports, plus rules such as
  keeping the advanced-key type when switching modes. It is sans-I/O with zero imports, and its
  ABI is plain `i32`s and fixed buffers, so another language can replace it file-for-file.
- **Transport:** moves 64-byte reports. WebHID in the browser, native HID in the desktop app;
  Linux hidraw for Node tests.
- **Driver:** turns UI actions into core requests and transport exchanges. It knows no bytes and
  no WebHID.

The **Local server (Python)** device option talks to an optional local backend instead of WebHID.
It's used to prototype new protocol features before they're ported to the core; the app doesn't
need it.

### Replacing the core (e.g. with Rust)

1. Implement the exports in `wasm/ABI.md` as `#[no_mangle] extern "C"` functions with
   `static mut` buffers (no wasm-bindgen), and build for `wasm32-unknown-unknown`.
2. `npm run test:core -- path/to/core.wasm` must pass (golden vectors checked against real
   keyboard replies).
3. Make `build:wasm` in `package.json` produce `public/wasm/aula_core.wasm` from the new
   implementation. Nothing else changes.

## Layout

```
public/keyboards/        one JSON per keyboard + index.json listing them
public/keycodes/         keycode catalogues for the remap picker
src/App.svelte           shell: rail, sidebar, top bar, keyboard, page, polling
src/pages/index.ts       page registry: nav, keyboard mode, live polling, key overlays
src/pages/*.svelte       one component per page
src/components/          keyboard view, cards, sliders, pickers, dialogs, ...
src/lib/types.ts         keyboard definition + settings types
src/lib/drivers/         driver interface (base.ts), demo, AULA and Epomaker drivers, HID glue, registry
src/lib/platform.ts      web/desktop differences (HID backend, saving files, confirm)
src/lib/core/            typed wrapper around the wasm protocol core (only place that knows the ABI)
src/lib/transport/       ReportTransport interface, HidBackend, WebHID and native (Tauri) implementations
src-tauri/               desktop app: native HID, dialogs, packaging, udev rule
src/lib/state.svelte.ts  app state (runes) and actions (connect, apply, undo, ...)
src/app.css              global styles and theme tokens (dark / light)
site/                    the homepage (plain static files; og.png is the link preview image)
wasm/ABI.md              protocol core ABI (the contract for any implementation)
wasm/aula-core-as/       AssemblyScript implementation of the core
wasm/fixtures/           golden vectors; wasm/test-core.ts, wasm/test-driver-hw.ts
```

`src/lib/{core,transport,drivers}` and `src/lib/types.ts` never import Svelte and use explicit
`.ts` import paths, so Node runs them directly (that's how `test:hw` works).

## Add a keyboard

1. Create `public/keyboards/<id>.json` (the shape is `KeyboardDefinition` in `src/lib/types.ts`):
   ```json
   {
     "id": "vendor-model", "name": "Vendor Model", "vendor": "Vendor", "driver": "aula",
     "usb": [{ "vid": 7330, "pid": 6401, "usagePage": 65440 }],
     "travel": { "min": 0.1, "max": 3.4, "step": 0.01, "rtMin": 0.01, "rtMax": 3.4 },
     "layout": [
       [ { "id": "esc", "label": "Esc", "code": 41 }, { "id": "bksp", "label": "Backspace", "w": 2 } ]
     ]
   }
   ```
   - `layout` is a list of rows. `w` is the key width in key units (default 1), and `x` is an
     optional gap before the key.
   - `name` is an optional long name ("Left Shift") used in lists and tooltips.
   - Other per-key fields (like `code`) are for the driver; the UI ignores them.
2. Add the filename to `public/keyboards/index.json`.

It shows up under **Demo devices** right away. Talking to the real hardware also needs a driver.

## Add a driver

Extend `Driver` in `src/lib/drivers/<name>.ts` and implement the methods for the features it
supports. List those features in `capabilities`. For a HID keyboard, add a `HidFamily` to
`HID_FAMILIES` in `hid-devices.ts` (it then works in the browser and the desktop app); other
drivers go in `DRIVERS` in `registry.ts`. Pages enable a feature only when the connected driver
lists it; the rest show as not available.

The AULA and Epomaker drivers share one layout: `<name>.ts` is a thin class (capabilities, `open`,
one-line delegations), and `<name>/` holds the work: `constants.ts` (tables and limits),
`context.ts` (serialized I/O and key maps), `magnetic.ts` (actuation, rapid trigger, dead zones,
switches, telemetry, advanced keys), `lighting.ts` (a controller that owns the live-lighting
takeover) and `settings.ts` (profiles, keymaps, device settings).

## Add a page

Create `src/pages/<Name>.svelte` and add an entry to `PAGES` in `src/pages/index.ts` (title, icon,
sidebar group, keyboard mode, optional `live` telemetry and per-key `overlay`).

## License

Kaekey is free software under the [GNU General Public License v3.0 or later](LICENSE): you can
use, study, modify and share it, and versions you distribute must stay open under the same
license.

Copyright (C) 2026 the Kaekey contributors.

## Disclaimer

Kaekey is an independent project, not affiliated with or endorsed by AULA or any keyboard maker.
Product names are used only to say which keyboards it works with. Changing keyboard settings is at
your own risk; Kaekey never updates or flashes firmware.
