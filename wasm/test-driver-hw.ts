// Hardware test: real AulaDriver + wasm core against a connected AULA keyboard.
//   npm run test:hw
// Every change is reversible and restored: an RT change, dead zones and the switch type on S, live colours, saved
// lighting, saved per-key colours, a profile name, Win-lock, Win/Mac mode, a profile
// switch, a remap of Insert and each advanced-key type on Insert / Delete. The polling
// rate isn't changed here (the keyboard re-enumerates); aula_device.py covers it.

import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { AulaCore } from "../src/lib/core/aula-core.ts";
import { AulaDriver } from "../src/lib/drivers/aula.ts";
import type { KeyboardDefinition } from "../src/lib/types.ts";
import { findHidraw, HidrawTransport } from "./hidraw-transport.ts";

const here = dirname(fileURLToPath(import.meta.url));
const def: KeyboardDefinition = JSON.parse(readFileSync(join(here, "../public/keyboards/aula-win68-he-max.json"), "utf8"));
const core = await AulaCore.load(readFileSync(join(here, "../public/wasm/aula_core.wasm")));
const path = findHidraw(def.usb ?? []);
if (!path) { console.log("no keyboard found; skipping"); process.exit(0); }

let failed = 0;
const check = (name: string, ok: boolean, extra = "") => { console.log(`${ok ? "ok  " : "FAIL"} ${name} ${extra}`); if (!ok) failed++; };
const close = (a: number, b: number) => Math.abs(a - b) < 1e-6;

const transport = new HidrawTransport(path);
const driver = new AulaDriver(def, transport, core);
try {
  await driver.open();
  console.log(`connected ${path}:`, driver.info());
  check("model name", driver.info().Model === "WIN 68 HE MAX");

  const before = await driver.getKeySettings();
  check("settings for every key", Object.keys(before).length === 68);
  const s0 = before.s;
  console.log("S before:", s0);

  // no-op write: same values back
  await driver.setRapidTrigger(["s"], { enabled: s0.rt, press: s0.rtPress, release: s0.rtRelease });
  const s1 = (await driver.getKeySettings()).s;
  check("no-op write leaves S unchanged", JSON.stringify(s1) === JSON.stringify(s0));

  // reversible change, then restore
  const probe = s0.rtPress === 0.6 ? 0.61 : 0.6;
  await driver.setRapidTrigger(["s"], { enabled: true, press: probe, release: probe });
  const s2 = (await driver.getKeySettings()).s;
  check(`RT change on S to ${probe} mm`, s2.rt && close(s2.rtPress, probe) && close(s2.rtRelease, probe));
  await driver.setRapidTrigger(["s"], { enabled: s0.rt, press: s0.rtPress, release: s0.rtRelease });
  const s3 = (await driver.getKeySettings()).s;
  check("S restored", JSON.stringify(s3) === JSON.stringify(s0), JSON.stringify(s3));

  // dead zones and switch type on S: change, check, restore
  if (driver.has("deadzones")) {
    const top = s0.topDeadzone === 0.3 ? 0.31 : 0.3, bottom = s0.bottomDeadzone === 0.4 ? 0.41 : 0.4;
    await driver.setDeadzones(["s"], { top, bottom });
    const d1 = (await driver.getKeySettings()).s;
    check(`dead zones on S to ${top}/${bottom} mm`, close(d1.topDeadzone ?? -1, top) && close(d1.bottomDeadzone ?? -1, bottom));
    await driver.setDeadzones(["s"], { top: s0.topDeadzone, bottom: s0.bottomDeadzone });
  }
  if (driver.switchTypes.length > 1 && s0.switchType != null) {
    const sw = s0.switchType === 1 ? 0 : 1;
    await driver.setSwitchType(["s"], sw);
    check(`switch on S to ${driver.switchTypes[sw].name}`, (await driver.getKeySettings()).s.switchType === sw);
    await driver.setSwitchType(["s"], s0.switchType);
  }
  check("S dead zones and switch restored", JSON.stringify((await driver.getKeySettings()).s) === JSON.stringify(s0));

  const after = await driver.getKeySettings();
  check("no other key changed", JSON.stringify(after) === JSON.stringify(before));

  const t = await driver.telemetry();
  check("telemetry covers every key", Object.keys(t).length === 68, `max ${Math.max(...Object.values(t))} mm`);

  // live colours: takeover then release must restore the lighting mode
  const ask = (req: ReturnType<typeof core.prgbRead>) => new Promise<Uint8Array>((res) => {
    const off = transport.onReport((d) => { if (core.matches(req, d)) { off(); res(d); } });
    transport.send(req.report);
  });
  const mode0 = core.decodePrgb(await ask(core.prgbRead()))[39];
  await driver.rgbLiveSet({ esc: [255, 0, 0], q: [0, 255, 0] });
  const live = core.decodeRgbLiveGet(await ask(core.rgbLiveGet([21, 43])), 2);
  check("live colours applied", JSON.stringify(live) === JSON.stringify([[21, 255, 0, 0], [43, 0, 255, 0]]), JSON.stringify(live));
  check("lighting switched to custom mode", core.decodePrgb(await ask(core.prgbRead()))[39] === 21);
  await driver.rgbLiveRelease();
  check("lighting mode restored", core.decodePrgb(await ask(core.prgbRead()))[39] === mode0, `mode ${mode0}`);

  // ---- saved lighting
  const raw0 = core.decodePrgb(await ask(core.prgbRead()));
  const l0 = (await driver.getLighting()).settings;
  await driver.setLighting({ brightness: l0.brightness === 2 ? 3 : 2, colors: [[1, 2, 3], ...l0.colors.slice(1)] });
  const l1 = (await driver.getLighting()).settings;
  check("lighting change", l1.brightness !== l0.brightness && JSON.stringify(l1.colors[0]) === "[1,2,3]");
  await driver.setLighting(l0);
  const raw1 = core.decodePrgb(await ask(core.prgbRead()));
  check("lighting restored byte for byte", Buffer.from(raw1.subarray(1)).equals(Buffer.from(raw0.subarray(1))));

  // ---- saved per-key colours
  const kc0 = await driver.getKeyColors();
  await driver.setKeyColors({ ins: [9, 8, 7] });
  check("key colour saved", JSON.stringify((await driver.getKeyColors()).ins) === "[9,8,7]");
  await driver.setKeyColors({ ins: kc0.ins });
  check("key colours restored", JSON.stringify(await driver.getKeyColors()) === JSON.stringify(kc0));

  // ---- profiles
  const p0 = await driver.getProfiles();
  check("profiles", p0.names.length === 4, JSON.stringify(p0));
  await driver.renameProfile(3, "Kaekey ✓");
  check("profile renamed", (await driver.getProfiles()).names[3] === "Kaekey ✓");
  await driver.renameProfile(3, p0.names[3]);
  const other = p0.active === 0 ? 1 : 0;
  await driver.setActiveProfile(other);
  check(`switched to profile ${other + 1}`, (await driver.getProfiles()).active === other);
  await driver.setActiveProfile(p0.active);
  check("profiles restored", JSON.stringify(await driver.getProfiles()) === JSON.stringify(p0));
  check("settings unchanged after profile round trip", JSON.stringify(await driver.getKeySettings()) === JSON.stringify(before));

  // ---- device settings (not the polling rate)
  const d0 = await driver.getDeviceSettings();
  check("device settings", d0.pollingRate! > 0 && !!d0.osMode, JSON.stringify(d0));
  await driver.setDeviceSettings({ winLock: !d0.winLock });
  check("Win-lock toggled", (await driver.getDeviceSettings()).winLock === !d0.winLock);
  await driver.setDeviceSettings({ osMode: d0.osMode === "win" ? "mac" : "win" });
  check("OS mode switched", (await driver.getDeviceSettings()).osMode !== d0.osMode);
  await driver.setDeviceSettings({ winLock: d0.winLock, osMode: d0.osMode });
  check("device settings restored", JSON.stringify(await driver.getDeviceSettings()) === JSON.stringify(d0));

  // ---- remap + advanced keys on Insert / Delete; every per-key field restored after
  const fields = [...Array(26).keys()].filter((f) => ![17, 18, 24].includes(f));
  const keyReq = (op: 0 | 1, recs: { key: number; field: number; value: number }[]) => core.key(op, recs);
  const readAll = async () => {
    const out: number[][] = [];
    for (const key of [73, 76]) for (let i = 0; i < fields.length; i += 14) {
      out.push(...core.decodeKey(await ask(keyReq(0, fields.slice(i, i + 14).map((field) => ({ key, field, value: 0 }))))).map((r) => [r.key, r.field, r.value]));
    }
    return out;
  };
  const fields0 = await readAll();
  const adv0 = (await driver.getAdvancedKeys()).length; // advanced keys already on the keyboard stay
  try {
    const km0 = await driver.getKeymap(0);
    await driver.setKeymap(0, { ins: 104 });
    await driver.setKeymap(2, { ins: 4301 });
    check("remap base + Fn2", (await driver.getKeymap(0)).ins === 104 && (await driver.getKeymap(2)).ins === 4301);
    check("other keys not remapped", JSON.stringify({ ...(await driver.getKeymap(0)), ins: km0.ins }) === JSON.stringify(km0));
    const items = [
      { type: "mod_tap", key: "ins", hold: 225, tap: 4, holdMs: 250 },
      { type: "toggle", key: "ins", code: 5, holdMs: 300 },
      { type: "release", key: "del", code: 6 },
      { type: "dks", key: "ins", codes: [4, 5, 0, 0], masks: [1, 0x80, 0, 0], depth: 1.2 },
      { type: "multi_point", key: "del", codes: [6, 7, 8], depths: [0.5, 1.5, 2.5] },
      { type: "socd", key: "ins", other: "del", mode: 1 },
      { type: "depth_duel", key: "ins", other: "del" },
    ] as const;
    for (const item of items) {
      await driver.setAdvancedKey(item);
      const got = (await driver.getAdvancedKeys()).find((a) => a.key === item.key);
      check(`advanced key ${item.type}`, JSON.stringify(got) === JSON.stringify(item), JSON.stringify(got));
    }
    await driver.clearAdvancedKey("del");
    check("advanced keys cleared (pair partner too)", (await driver.getAdvancedKeys()).length === adv0);
    await driver.setAdvancedKey(items[0]);
    await driver.setAdvancedKey(items[2]);
    check("two advanced keys listed", (await driver.getAdvancedKeys()).length === adv0 + 2);
    await driver.clearAdvancedKey("ins");
    await driver.clearAdvancedKey("del");
  } finally {
    const recs = fields0.map(([key, field, value]) => ({ key, field, value }));
    for (let i = 0; i < recs.length; i += 14) await ask(keyReq(1, recs.slice(i, i + 14))).catch(() => undefined);
    check("Insert / Delete fields restored", JSON.stringify(await readAll()) === JSON.stringify(fields0));
    check("SOCD pairing gone", core.decodeSocd(await ask(core.socd(0, 73, 0, 0, 0))).a === 0);
  }
} catch (e) {
  failed++;
  console.log("FAIL", e);
} finally {
  await driver.close();
}
console.log(failed ? `${failed} failed` : "all hardware checks passed");
process.exit(failed ? 1 : 0);
