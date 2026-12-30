# Help add a keyboard to Kaekey

[Supported models](README.md#supported-keyboards) · [Open an issue](https://github.com/Kaekey/Kaekey/issues/new) · [Report template](#step-4-share-a-summary)

**Start with the model and layout.** Check the supported list and send the [summary](#step-4-share-a-summary) first. Include the revision, firmware and whether you use USB or a receiver. A rebranded board or a device with a public protocol may only need a definition. Mention VIA or QMK support if you know about it.

If a maintainer needs a recording, agree on the feature to capture and a private transfer method. You will use the manufacturer's configurator to change settings. Kaekey does not need to be open.

> [!IMPORTANT]
> Back up your settings or write down the original values. Use a spare profile if possible. Decline firmware updates. Never enter bootloader or DFU mode, reset the board, restore factory defaults or run calibration. Skip any change you cannot undo.

> [!WARNING]
> **Keep raw files private.** USB captures can include keystrokes and traffic from other devices on the bus. The browser logger can see other HID devices granted to the same site. Close unrelated apps and disconnect unnecessary devices. Never type passwords or private text while recording. Remove serials, MAC or Bluetooth addresses, usernames and identifying paths from reports and screenshots before sharing. Never attach captures to public issues.

## Step 1. Identify the USB interfaces

If your keyboard also has a **2.4 GHz wireless dongle**, do this once **wired** and once **through the dongle**. The two connections often use different USB IDs and packet framing. Save the results in separate folders.

### Windows
1. Download and run [USBTreeView](https://www.uwe-sieber.de/usbtreeview_e.html). It's portable, no installer.
2. In the left tree, click your keyboard. You may see several entries under a *USB Composite Device*. Select the parent device.
3. Use **File → Save Selected Report** and save it as `descriptors-wired.txt` (and `descriptors-dongle.txt` for the dongle).
4. **Remove the serial number:**
   1. Open the file in Notepad and find `iSerialNumber`. The text next to it is your serial.
   2. Replace it with `XXXX` throughout the file. Check the device paths separately for other identifiers.

### Linux
Find your keyboard's `VID:PID` (two four-digit hex ids, e.g. `8089:0009`) with `lsusb`, then run:
```bash
# Replace VID:PID with your keyboard's ids (e.g. 8089:0009)
lsusb -v -d VID:PID | grep -vi serial > descriptors-lsusb.txt
sudo usbhid-dump -e descriptor -m VID:PID > descriptors-hid.txt
```
`usbhid-dump` briefly detaches the keyboard, so it may stop typing for a second. That's normal.

### macOS
Use your keyboard's product name exactly as it appears in **System Information → USB**:
```bash
ioreg -p IOUSB -l -w 0 -n "Product Name Here" | grep -vi serial > descriptors-ioreg.txt
# Optional, if you have hidapitester installed (replace VID/PID):
hidapitester --vidpid VID/PID --list-detail | grep -vi serial > descriptors-hid.txt
```

Before sending, open each file and check that no serial number is left.

## Step 2. Choose a recording method

| Your manufacturer has… | Use |
|---|---|
| A **web configurator** that works in Chrome (WebHID) | [Option A](#option-a-webhid) in a browser with WebHID |
| Only a **desktop app**, on Windows or Linux | [Option B](#option-b-wireshark) |
| Only a **desktop app**, on macOS | USB capture isn't practical on macOS. Use a Windows PC or a Windows VM with USB passthrough and Option B, or tell us the app's name and version in your issue |

### Option A. WebHID

Use a browser with WebHID, such as Chrome or Edge. This script temporarily wraps HID methods in the configurator tab. It keeps events in memory until you download a JSON file. Download before reloading or closing the page.

1. Open the official web configurator. Wait to connect until the logger is running.
2. Open the DevTools Console with `F12` (Windows/Linux) or `Cmd + Option + I` (macOS).
3. Review the script below. Run it only if you understand what it does. If the console blocks it or you are unsure, stop and share the model summary instead.

<details>
<summary>Show the WebHID logger</summary>

```js
(() => {
  if (window.kaekeyLog?.active) {
    console.warn("[kaekeyLog] Already running.");
    return;
  }

  const start = performance.now();
  const now = () => Math.round((performance.now() - start) * 10) / 10;
  const entries = [];
  const devices = [];
  // One id per HIDDevice: a keyboard exposes several interfaces with the same VID:PID,
  // and each one is a separate HIDDevice. "#n" keeps their traffic apart.
  const ids = new WeakMap();
  const listeners = new Map();
  let mark = null;

  const hex2 = (n) => n.toString(16).padStart(2, "0");
  const hex4 = (n) => "0x" + n.toString(16).padStart(4, "0");
  const toHex = (data) => {
    if (!data) return "";
    const bytes = data instanceof ArrayBuffer
      ? new Uint8Array(data)
      : ArrayBuffer.isView(data)
        ? new Uint8Array(data.buffer, data.byteOffset, data.byteLength)
        : new Uint8Array(data);
    return Array.from(bytes, hex2).join("");
  };

  const devId = (d) => {
    if (ids.has(d)) return ids.get(d);
    const id = `${d.vendorId.toString(16).padStart(4, "0")}:${d.productId.toString(16).padStart(4, "0")}#${devices.length}`;
    ids.set(d, id);
    devices.push({
      id,
      vid: hex4(d.vendorId),
      pid: hex4(d.productId),
      productName: d.productName || "",
      collections: (d.collections || []).map((c) => ({
        usagePage: hex4(c.usagePage),
        usage: hex4(c.usage),
        inputReports: (c.inputReports || []).map((r) => r.reportId),
        outputReports: (c.outputReports || []).map((r) => r.reportId),
        featureReports: (c.featureReports || []).map((r) => r.reportId),
      })),
    });
    return id;
  };

  const push = (dir, device, reportId, data) => {
    if (!window.kaekeyLog?.active) return;
    entries.push({ t: now(), mark, dir, dev: devId(device), reportId, hex: toHex(data) });
  };

  const attachInput = (d) => {
    if (!d || listeners.has(d)) return;
    devId(d);
    const fn = (ev) => push("in", ev.device, ev.reportId, ev.data);
    listeners.set(d, fn);
    d.addEventListener("inputreport", fn);
  };

  const P = HIDDevice.prototype;
  const orig = {
    open: P.open,
    sendReport: P.sendReport,
    sendFeatureReport: P.sendFeatureReport,
    receiveFeatureReport: P.receiveFeatureReport,
    requestDevice: navigator.hid.requestDevice,
    getDevices: navigator.hid.getDevices,
  };

  P.open = async function (...args) {
    const res = await orig.open.apply(this, args);
    attachInput(this);
    return res;
  };
  P.sendReport = function (reportId, data) {
    attachInput(this);
    push("out", this, reportId, data);
    return orig.sendReport.call(this, reportId, data);
  };
  P.sendFeatureReport = function (reportId, data) {
    attachInput(this);
    push("feature-set", this, reportId, data);
    return orig.sendFeatureReport.call(this, reportId, data);
  };
  P.receiveFeatureReport = async function (reportId) {
    attachInput(this);
    const res = await orig.receiveFeatureReport.call(this, reportId);
    push("feature-get", this, reportId, res);
    return res;
  };
  navigator.hid.requestDevice = async function (...args) {
    const devs = await orig.requestDevice.apply(this, args);
    devs.forEach(attachInput);
    return devs;
  };
  navigator.hid.getDevices = async function (...args) {
    const devs = await orig.getDevices.apply(this, args);
    devs.forEach(attachInput);
    return devs;
  };

  // Also hook devices the page already has permission for.
  orig.getDevices.call(navigator.hid).then((devs) => devs.forEach(attachInput));

  window.kaekeyLog = {
    active: true,
    mark(label) {
      mark = String(label);
      entries.push({ t: now(), mark, dir: "mark" });
      console.log(`[kaekeyLog] MARK @ ${now()}ms: ${mark}`);
    },
    stats() {
      console.log(`[kaekeyLog] ${entries.length} events across ${devices.length} interface(s)`);
      return { events: entries.length, devices };
    },
    download(filename = "kaekey-webhid-capture.json") {
      const payload = {
        format: "kaekey-webhid-capture",
        version: 1,
        capturedAt: new Date().toISOString(),
        origin: location.origin,
        devices,
        entries,
      };
      const blob = new Blob([JSON.stringify(payload, null, 1)], { type: "application/json" });
      const a = document.createElement("a");
      a.href = URL.createObjectURL(blob);
      a.download = filename;
      a.click();
      setTimeout(() => URL.revokeObjectURL(a.href), 1000);
      console.log(`[kaekeyLog] Downloaded ${filename} (${entries.length} entries)`);
    },
    stop() {
      Object.assign(P, {
        open: orig.open,
        sendReport: orig.sendReport,
        sendFeatureReport: orig.sendFeatureReport,
        receiveFeatureReport: orig.receiveFeatureReport,
      });
      navigator.hid.requestDevice = orig.requestDevice;
      navigator.hid.getDevices = orig.getDevices;
      for (const [d, fn] of listeners) d.removeEventListener("inputreport", fn);
      listeners.clear();
      this.active = false;
      console.log("[kaekeyLog] Stopped. Run kaekeyLog.download() if you haven't yet.");
    },
  };

  console.log("[kaekeyLog] Ready! Use kaekeyLog.mark('step name') before each step and kaekeyLog.download() when done.");
})();
```

</details>

4. Run `kaekeyLog.mark("01 connect")` **before** clicking **Connect**. After the device loads, run `kaekeyLog.stats()` to confirm events are arriving.
5. Follow the [checklist](#step-3-record-one-change-at-a-time) from row 2. If you use different keys or values, change the marker text to match.
6. Once you have restored your settings, run `kaekeyLog.stop()`, then `kaekeyLog.download("my-keyboard-capture.json")`. Reload the tab to clear the in-memory log.

### Option B. Wireshark

Note the official app's name, version and operating system. Capture only for the duration of the [checklist](#step-3-record-one-change-at-a-time). If the keyboard reconnects, stop and verify its USB address again before continuing. A display filter hides unrelated traffic but leaves it in the original capture. Share only the filtered export, privately.

#### Windows (Wireshark + USBPcap)
1. Install [Wireshark](https://www.wireshark.org/) and make sure **USBPcap** is checked during setup. Reboot if asked.
2. Find which `USBPcapX` interface your keyboard is on: unplug and replug it while watching the USBPcap interfaces in Wireshark.
3. Start capturing on that `USBPcapX` interface, follow the **checklist** in Step 3, then stop.
4. **Keep only your keyboard's traffic.** Find its address (e.g. `usb.device_address == 5`) and type that in the display filter. Then use **File → Export Specified Packets → All displayed** and save as `.pcapng`. Don't replug the keyboard during the capture: its address can change.

#### Linux (`usbmon`)
1. Find your keyboard's bus and device numbers with `lsusb` (e.g. `Bus 001 Device 007`).
2. Load `usbmon`, then capture in Wireshark on the matching bus (`usbmon1` for bus 001):
   ```bash
   sudo modprobe usbmon
   ```
3. Follow the **checklist** in Step 3, filter to your keyboard (`usb.bus_id == 1 && usb.device_address == 7`), and use **File → Export Specified Packets → All displayed** to save as `.pcapng`.

## Step 3. Record one change at a time

Pause about **2 seconds** between steps so the packets stay separated. With Option A, run the marker line right before each action. With Wireshark, write down the order and roughly when you did each step.

Record only the requested features. Skip unsupported steps. Restore each setting before moving on. Leave polling rate changes for a separate recording if requested, since they can disconnect the device.

| # | Action in the official software | Marker (Option A) |
|---|---|---|
| 1 | Connect the keyboard in the official app and let it finish loading | `kaekeyLog.mark("01 connect")` |
| 2 | Change **one key's** actuation (e.g. `Esc` or Key 1): `2.0 mm` → `1.0 mm` → `0.5 mm` | `kaekeyLog.mark("02 act esc 2.0->1.0->0.5")` |
| 3 | Change a **second key's** actuation (e.g. `W` or Key 2) to `1.5 mm` | `kaekeyLog.mark("03 act w 1.5")` |
| 4 | Turn on **Rapid Trigger** for `W` (e.g. `0.20 mm` press / `0.30 mm` release), then turn it off | `kaekeyLog.mark("04 rt w 0.20/0.30 on/off")` |
| 5 | Change the **deadzones** (top/bottom), and toggle **Continuous RT** if there is one | `kaekeyLog.mark("05 deadzones & crt")` |
| 6 | Open the **live key tester / actuation graph**, press **every key once in order** (top row left→right, then each row down), then close it | `kaekeyLog.mark("06 telemetry sweep")` |
| 7 | **RGB effects:** switch between 2–3 built-in effects and change the brightness | `kaekeyLog.mark("07 rgb effects")` |
| 8 | **Per-key RGB:** paint **one key** (`Esc` or Key 1) pure red `#FF0000`, then green `#00FF00`, then blue `#0000FF` | `kaekeyLog.mark("08 rgb esc R/G/B")` |
| 9 | **Keymap:** remap `Caps Lock` (or Key 1) to `Esc`, then change it back. If there's an Fn layer, remap and restore one Fn key too | `kaekeyLog.mark("09 remap")` |
| 10 | **Advanced keys:** add, then remove, one SOCD pair (`A`+`D`), one mod-tap, one toggle and/or one DKS | `kaekeyLog.mark("10 advanced keys")` |
| 11 | **Switch type:** pick 2 different switch types from the app's *list* on one key, then set it back. **Don't** run any calibration | `kaekeyLog.mark("11 switch presets")` |
| 12 | **Board settings:** switch Profile 1 → 2 → 1. Toggle Win/Mac mode and back | `kaekeyLog.mark("12 profiles os")` |
| 13 | **Restore** anything that isn't back to how it was (or import the backup you made) | `kaekeyLog.mark("13 restore")` |

> [!TIP]
> The key sweep in row 6 helps map physical positions to telemetry. Keep unrelated typing out of the recording.

## Step 4. Share a summary

Paste the template below into a [GitHub issue](https://github.com/Kaekey/Kaekey/issues/new). Fill in what you know. Include redacted screenshots of relevant controls if useful. Arrange any file transfer privately with a maintainer.

```markdown
- **Keyboard model & revision:** (e.g. SayoDevice O3C v2)
- **Physical layout:** (e.g. 3-key + knob / 65% ANSI / 75% JIS)
- **Connection type:** Wired USB / 2.4 GHz dongle / Both
- **Firmware version:** (shown in the official app)
- **Official software:** web (URL) or desktop (name, version, OS)
- **VIA/QMK compatible?** Yes / No / Don't know
- **Stock switches installed:** (e.g. Outemu Pink Magnetic)
- **Switch types offered in the official app (in order):** (list or screenshot)
- **Min/max actuation & RT shown in the official app:** (e.g. 0.10–3.80 mm, RT 0.01–2.00 mm)
- **Feature requested:** (which setting, keys and values?)
- **Everything restored at the end?** Yes / No / No changes made
- **Recordings available privately:** None / Redacted descriptors / WebHID JSON / Filtered USB capture
```
