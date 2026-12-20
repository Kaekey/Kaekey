// Hardware test: real SayoDeviceDriver + wasm core against a connected SayoDevice O3C.
//   npm run test:hw:sayodevice
//
// Close the vendor web configurator (sayodevice.com) and any other Kaekey tab first so only
// this test holds /dev/hidraw*.
//
// Every change is reversible and restored: actuation and rapid trigger on k1, verified on
// read-back and restored to exact starting values, followed by a whole-device comparison
// confirming no other key or calibration field changed.

import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { SAYO_REPORT_ID, SayoDeviceCore } from "../src/lib/core/sayodevice-core.ts";
import { SayoDeviceDriver } from "../src/lib/drivers/sayodevice.ts";
import type { KeyboardDefinition } from "../src/lib/types.ts";
import { findHidraw, HidrawTransport } from "./hidraw-transport.ts";

const here = dirname(fileURLToPath(import.meta.url));
const def: KeyboardDefinition = JSON.parse(readFileSync(join(here, "../public/keyboards/sayodevice-o3c.json"), "utf8"));
const core = await SayoDeviceCore.load(readFileSync(join(here, "../public/wasm/sayodevice_core.wasm")));
const usagePage = def.usb?.[0]?.usagePage ?? 0xff12;
const path = findHidraw(def.usb ?? [], usagePage);
if (!path) {
  console.log("no SayoDevice O3C found; skipping");
  process.exit(0);
}

let failed = 0;
const check = (name: string, ok: boolean, extra = "") => {
  console.log(`${ok ? "ok  " : "FAIL"} ${name}${extra ? " " + extra : ""}`);
  if (!ok) failed++;
};
const close = (a: number, b: number) => Math.abs(a - b) < 1e-6;

const transport = new HidrawTransport(path, { reportId: SAYO_REPORT_ID, bufSize: 1024 });
const driver = new SayoDeviceDriver(def, transport, core);

try {
  await driver.open();
  const info = driver.info();
  console.log(`keyboard: ${info.Model} · firmware ${info.Firmware} · USB ${info.USB}`);
  check("open: identity read, not in bootloader", info.Model.includes("SayoDevice"));

  const before = await driver.getKeySettings();
  check("settings for every key", Object.keys(before).length === 3, `(${Object.keys(before).join(", ")})`);
  const k1Before = before.k1;

  // No-op write: write exact starting values back and confirm unchanged
  await driver.setActuation(["k1"], k1Before.actuation);
  await driver.setRapidTrigger(["k1"], {
    enabled: k1Before.rt,
    press: k1Before.rtPress,
    release: k1Before.rtRelease,
  });
  check("no-op write leaves k1 unchanged", JSON.stringify((await driver.getKeySettings()).k1) === JSON.stringify(k1Before));

  // Actuation: change k1 -> verify -> restore -> verify
  const probeAct = close(k1Before.actuation, 1.2) ? 1.5 : 1.2;
  await driver.setActuation(["k1"], probeAct);
  const afterAct = (await driver.getKeySettings()).k1;
  await driver.setActuation(["k1"], k1Before.actuation);
  const restoredAct = (await driver.getKeySettings()).k1;
  check(
    `actuation k1 ${k1Before.actuation} → ${probeAct} → restored ${k1Before.actuation}`,
    close(afterAct.actuation, probeAct) && JSON.stringify(restoredAct) === JSON.stringify(k1Before),
  );

  // Rapid Trigger: change press/release and toggle -> verify -> restore -> verify
  const probePress = close(k1Before.rtPress, 0.3) ? 0.35 : 0.3;
  const probeRelease = close(k1Before.rtRelease, 0.4) ? 0.45 : 0.4;
  await driver.setRapidTrigger(["k1"], { enabled: true, press: probePress, release: probeRelease });
  const afterRt = (await driver.getKeySettings()).k1;
  await driver.setRapidTrigger(["k1"], { enabled: !k1Before.rt });
  const afterToggle = (await driver.getKeySettings()).k1;
  await driver.setRapidTrigger(["k1"], {
    enabled: k1Before.rt,
    press: k1Before.rtPress,
    release: k1Before.rtRelease,
  });
  const restoredRt = (await driver.getKeySettings()).k1;
  check(
    `rapid trigger k1 ${k1Before.rtPress}/${k1Before.rtRelease} → ${probePress}/${probeRelease} + toggle → restored`,
    afterRt.rt && close(afterRt.rtPress, probePress) && close(afterRt.rtRelease, probeRelease)
      && afterToggle.rt === !k1Before.rt
      && JSON.stringify(restoredRt) === JSON.stringify(k1Before),
  );

  // Telemetry read
  const t = await driver.telemetry();
  check("telemetry covers every key", Object.keys(t).length === 3, JSON.stringify(t));

  // Whole-device comparison
  const after = await driver.getKeySettings();
  check("no other key changed (whole-device before == after)", JSON.stringify(after) === JSON.stringify(before));
} finally {
  await driver.close();
}

if (failed) process.exit(1);
