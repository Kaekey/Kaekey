# Developing Kaekey

[User guide](../README.md) · [UI guidelines](../DESIGN.md) · [Capture guide](../volunteer_capture_guide.md)

## Run the app

Kaekey uses Svelte 5, TypeScript and Vite for the shared UI, AssemblyScript for the protocol cores and Tauri 2 for desktop. Use Node.js 24 (the [CI version](../.github/workflows/ci.yml)) and npm. Run commands from the repository root. The tests run TypeScript directly in Node.

```sh
npm ci
npm run dev
```

Open <http://127.0.0.1:5173>. Use **Choose a device → Demo devices** to work without hardware. The npm `predev` hook builds the three cores before Vite starts. After editing a core, run `npm run build:wasm` and reload the app to pick up the new binary.

### Optional Python backend

The browser's **Local server (Python)** entry uses [LocalServerDriver](../src/lib/drivers/local-server.ts). Run the external Viber-Drivers server separately. [Vite](../vite.config.ts) forwards `/api/` requests to `http://127.0.0.1:8765` in development and preview. A static deployment needs its own API at the app's base path. GitHub Pages doesn't provide that service. The desktop registry omits this option.

## Build and test

Run the web checks in the same order as CI. These commands work without a keyboard or Python server.

```sh
npm run build:wasm
npm run check
npm run test:core
npm run build
```

- `npm run check` runs Svelte diagnostics and the [platform](../scripts/check-platform.ts) and [architecture](../scripts/check-architecture.ts) checks.
- `npm run test:core` rebuilds all cores, then runs the hardware-free suites. See [package.json](../package.json) for the full list.
- `npm run build` rebuilds the cores and writes the app to `dist/` with relative asset URLs and an offline cache manifest. `npm run preview` serves that build at <http://127.0.0.1:4173>.
- `npm run build:site` builds the app and [assembles](../scripts/build-site.ts) the [homepage](../site/index.html) at `_site/` and the app at `_site/app/`. [Deploy](../.github/workflows/deploy.yml) publishes that directory to GitHub Pages on pushes to `main`.

### Focused tests

| Area | Commands |
| --- | --- |
| Driver contract and connections | `npm run test:conformance`, `npm run test:families`, `npm run test:lifecycle` |
| Shared logic and boundaries | `npm run test:shared`, `npm run test:codecs`, `npm run test:architecture`, `npm run test:wasm-loader` |
| Server and restore | `npm run test:driver:local-server`, `npm run test:backup` |
| State and UI logic | `npm run test:app-state`, `npm run test:live-rgb`, `npm run test:catalog-loading`, `npm run test:demo-catalog` |
| [AULA ABI](../wasm/ABI.md) | `npm run test:core:aula`, `npm run test:driver:aula` |
| [Epomaker ABI](../wasm/EPOMAKER-ABI.md) | `npm run test:core:epomaker`, `npm run test:driver:epomaker` |
| [SayoDevice ABI](../wasm/SAYODEVICE-ABI.md) | `npm run test:core:sayodevice`, `npm run test:driver:sayodevice` |

### Hardware checks

**Back up the test board first.** The Linux [AULA](../wasm/test-driver-hw.ts) (`npm run test:hw`) and [O3C](../wasm/test-sayodevice-hw.ts) (`npm run test:hw:sayodevice`) tests **write settings** via hidraw, read them back and try to restore the originals. An interruption can leave changes behind. Use a disposable profile and check the final settings. For a read-only native AULA query, run `cargo test --manifest-path src-tauri/Cargo.toml aula_list_open_query_close -- --ignored --nocapture` with the board attached. Check the output for a skipped device.

When testing a driver change, record the model, firmware, connection and host. Exercise reconnects, disconnect during a read, and live-lighting cleanup where supported. Test wired and receiver paths separately. Mocked HTTP tests cannot verify a deployed Python server's reconnect or disconnect behavior.

## Architecture

The [page registry](../src/pages/index.ts) and [AppState](../src/lib/state.svelte.ts) use the same [Driver](../src/lib/drivers/base.ts) contract for physical devices, simulations and HTTP. Check `driver.has(feature)` and the driver's constraints and codecs. Firmware can change the capabilities available after `open()`.

| Responsibility | Where it lives |
| --- | --- |
| Choose a device | [DeviceDialog](../src/components/DeviceDialog.svelte) uses the [registry](../src/lib/drivers/registry.ts). [DemoDevicePicker](../src/components/DemoDevicePicker.svelte) filters and previews definitions via the [demo catalog](../src/lib/demo-catalog.ts). |
| Share family defaults | [DRIVER_FAMILIES](../src/lib/drivers/families.ts) holds metadata such as layers, keycode sets, switch defaults and codecs. Keep negotiated state on each driver instance. |
| Connect hardware | [HID_FAMILIES](../src/lib/drivers/hid-devices.ts) matches USB IDs and configuration collections, loads a core and opens the driver through [HidBackend](../src/lib/transport/hid-backend.ts). |
| Move reports | [Transport interfaces](../src/lib/transport/types.ts) separate AULA's 64-byte reports, SayoDevice's numbered reports and Epomaker's feature reports. The [dongle adapter](../src/lib/transport/epomaker-dongle.ts) handles SPI and relay receivers. |
| Encode and decode | [Typed wrappers](../src/lib/core/) load the WebAssembly cores with [ABI checks](../src/lib/core/wasm-loader.ts). The cores perform no I/O. |
| Order requests and close | [DriverSession](../src/lib/drivers/session.ts) separates compound operations from wire traffic. AULA and SayoDevice share `exchange()`. Epomaker handles feature reports in [its context](../src/lib/drivers/epomaker/context.ts). |
| Handle platform differences | [platform.ts](../src/lib/platform.ts) selects the HID backend and handles file saving, prompts and tray integration. [Native capture](../src/lib/native-capture.ts) wraps the desktop screen and audio APIs. |

### Backup and restore

Use the [backup entry point](../src/lib/backup.ts) from app code. Exports use `kaekey-backup` version 1. The reader still accepts the legacy `viber-backup` tag. [Schema validation](../src/lib/backup/schema.ts) checks the file structure. [Preparation](../src/lib/backup/prepare.ts) reads the target, checks capabilities and builds an ordered plan before any writes. [Execution](../src/lib/backup/execute.ts) applies it, preserves reconnect signals and reports the failed step and completed steps on error. There is no automatic rollback. Profile cloning uses the same steps with a profile-only export.

### Add a keyboard

1. Start with a [definition](../public/keyboards/) for the same protocol. Follow [KeyboardDefinition](../src/lib/types.ts). Give each key a unique `id` and a `label`. Use `w` and `h` for dimensions and `x` for a gap. Specify actuation and rapid-trigger limits separately in millimetres.
2. Set `driver` to the family ID. Match the physical layout and addressing to the device. AULA uses `code`, Epomaker uses `slot`, `sync` and `code`, and SayoDevice uses `index`. Only add verified USB IDs and configuration usages. A similar layout alone doesn't establish protocol compatibility.
3. Add the filename to [index.json](../public/keyboards/index.json). Check search, filters and layout in **Demo devices**. For hardware, add matching VID/PID pairs to [70-kaekey.rules](../src-tauri/udev/70-kaekey.rules), including any supported receivers.
4. Add [fixtures](../wasm/fixtures/) and driver tests. Verify the actual board before updating the [support table](../README.md#supported-keyboards). For an unknown protocol, start with the [capture guide](../volunteer_capture_guide.md).

### Add a driver or feature

- Extend `Driver` and advertise only implemented features with `setCapabilities()`. Keep vendor logic in the driver and protocol core. Use [family metadata](../src/lib/drivers/families.ts) for shared defaults and [keycode catalogs](../public/keycodes/) where applicable.
- Register a new HID family in `HID_FAMILIES`. The registry builds its browser and desktop entries automatically. Close any opened transport if setup fails. Add a non-HID connection method directly to `DRIVERS`.
- Validate a whole batch before writing. Serialize read-modify-write operations once. Pass cancellation signals through reads and test delayed replies. With `DriverSession.exchange()`, a required reply timeout or expired cancellation drain blocks the ambiguous request identity until a fresh session. Make `close()` safe to repeat.
- Test unsupported capabilities, invalid input with zero writes, concurrent operations and reconnects. Pair independent protocol vectors with a mock transport and the shared conformance tests. See the [O3C protocol notes](protocols/sayodevice.md) for an example.

### Replace a protocol core

The host contract is the family ABI linked in [Focused tests](#focused-tests). Keep the function signatures, memory layout, error codes and ABI version in sync with the typed wrapper. The host instantiates the module with no imports. Use the direct `node` command in the corresponding ABI guide to test a candidate file against the fixtures. Once it passes, update the family build script to emit that binary under `public/wasm/` and run the full suite. Manually replacing the file there only lasts until the next build.

### Add a page

Create a Svelte component in [src/pages](../src/pages/) and register it in [PAGES](../src/pages/index.ts). Set its navigation group and keyboard mode (`select`, `view` or `hidden`). Use `live` for polling, `overlay` for per-key annotations and `visible` for conditional navigation. Follow the [design guidelines](../DESIGN.md).

## Desktop and releases

Install stable Rust and the [Tauri prerequisites](https://tauri.app/start/prerequisites/). For the Linux build dependencies, see the Ubuntu steps in [CI](../.github/workflows/ci.yml) and the [release workflow](../.github/workflows/release.yml). Run `npm run desktop:dev` for a native window or `npm run desktop:build` for local bundles. [Tauri](../src-tauri/tauri.conf.json) starts Vite or builds `dist/` automatically. The homepage is separate. Its social preview image [og.png](../site/og.png) comes from [og-image.html](../assets/og-image.html).

[Native HID](../src-tauri/src/hid.rs) uses hidapi. Linux deb and rpm bundles include the udev rule. For AppImage permissions see [Linux setup](../README.md#if-the-device-doesnt-appear). [Screen and audio capture](../src-tauri/src/capture/) use the desktop portal and PipeWire on Linux, and GDI and WASAPI on Windows. These effects are unavailable on macOS.

For a Windows capture smoke test from Linux, use Wine, MinGW and the `x86_64-pc-windows-gnu` Rust target. In `src-tauri/`, run `cargo test --target x86_64-pc-windows-gnu --lib --no-run` and use `wine <test-executable.exe> capture --ignored --nocapture` with the emitted test binary. These [tests](../src-tauri/src/capture/windows.rs) need a display and working audio devices.

To prepare a release, align versions in [package.json](../package.json) and [Cargo.toml](../src-tauri/Cargo.toml), refresh the lockfiles and edit the [release notes](../.github/release-notes.md). A push to `release/**` or manual dispatch builds and launch-tests the installers, then creates or replaces a **draft** with the udev rule and checksums. Review and publish it manually. Launch tests do not exercise a keyboard.

## Keep the guides current

Update the [support table](../README.md#supported-keyboards) when device definitions or negotiated features change. Keep packet layouts and signatures in the family references. For build or release changes, compare the commands here with [npm scripts](../package.json) and [workflows](../.github/workflows/). Keep version-specific test counts in the PR or release record.
