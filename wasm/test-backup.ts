// Regression & contract tests for backup validation, read-only preparation, ordered execution,
// partial-failure error reporting, cross-family restores, and profile cloning.
// Run with: node wasm/test-backup.ts

import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import {
  BackupExecutionError,
  BackupValidationError,
  cloneProfile,
  executePreparedImport,
  exportBackup,
  importBackup,
  prepareBackupImport,
  validateBackup,
  type KaekeyBackup,
} from "../src/lib/backup.ts";
import type { Driver } from "../src/lib/drivers/base.ts";
import { DemoDriver } from "../src/lib/drivers/demo.ts";
import { LocalServerDriver } from "../src/lib/drivers/local-server.ts";
import type { KeyboardDefinition } from "../src/lib/types.ts";

const here = dirname(fileURLToPath(import.meta.url));
const aulaDef: KeyboardDefinition = JSON.parse(readFileSync(join(here, "../public/keyboards/aula-win68-he-max.json"), "utf8"));
const epomakerDef: KeyboardDefinition = JSON.parse(readFileSync(join(here, "../public/keyboards/epomaker-g84-he-jis.json"), "utf8"));

let pass = 0;
const fails: string[] = [];
function check(name: string, cond: boolean, detail = "") {
  if (cond) pass++;
  else fails.push(detail ? `${name}: ${detail}` : name);
}

const MUTATING_METHODS = [
  "setActuation",
  "setDeadzones",
  "setSwitchType",
  "setRapidTrigger",
  "setMacro",
  "clearMacro",
  "clearAdvancedKey",
  "setAdvancedKey",
  "setKeymap",
  "setKeyColors",
  "setLighting",
  "setSideLighting",
  "setDeviceSettings",
  "setActiveProfile",
] as const;

type MutatingMethod = (typeof MUTATING_METHODS)[number];

function spyDriver(inner: Driver, opts: { failOn?: MutatingMethod } = {}) {
  const calls: string[] = [];
  const proxy = new Proxy(inner, {
    get(target, prop, receiver) {
      const value = Reflect.get(target, prop, target);
      if (typeof value !== "function") return value;
      if (MUTATING_METHODS.includes(prop as MutatingMethod)) {
        return async (...args: unknown[]) => {
          calls.push(String(prop));
          if (opts.failOn === prop) throw new Error(`simulated ${String(prop)} I/O failure`);
          return value.apply(target, args);
        };
      }
      return value.bind(target);
    },
  });
  return { driver: proxy as Driver, calls };
}

async function snapshotDemo(d: DemoDriver): Promise<string> {
  return JSON.stringify({
    keys: await d.getKeySettings(),
    advanced: await d.getAdvancedKeys(),
    macros: await d.getMacros(),
    keymap0: await d.getKeymap(0),
    lighting: await d.getLighting(),
    colors0: await d.getKeyColors(0),
    device: await d.getDeviceSettings(),
  });
}

// ---------------------------------------------------------------------------
// 1. Audit #29 repro: valid header + `advancedKeys: {}` causes zero mutations
// ---------------------------------------------------------------------------
{
  const rawDemo = new DemoDriver(epomakerDef);
  await rawDemo.open();
  await rawDemo.setAdvancedKey({ type: "toggle", key: "esc", code: 4, holdMs: 0 });
  const before = await snapshotDemo(rawDemo);
  const spy = spyDriver(rawDemo);

  let caught: unknown = null;
  try {
    await importBackup(
      spy.driver,
      { format: "kaekey-backup", version: 1, keyboardId: epomakerDef.id, driver: "epomaker", advancedKeys: {} } as unknown as KaekeyBackup,
    );
  } catch (e) {
    caught = e;
  }

  check("1a. advancedKeys: {} throws BackupValidationError naming advancedKeys",
    caught instanceof BackupValidationError && caught.message.includes("advancedKeys"),
    String(caught));
  check("1b. zero mutating calls issued on invalid advancedKeys", spy.calls.length === 0, JSON.stringify(spy.calls));
  check("1c. seeded Escape toggle and full device snapshot are untouched",
    (await snapshotDemo(rawDemo)) === before && (await rawDemo.getAdvancedKeys()).length === 1);
}

// A partial palette edit must not change the capacity reported to the next import.
{
  const demo = new DemoDriver(aulaDef);
  await demo.open();
  const backup = await exportBackup(demo);
  const original = (await demo.getLighting()).settings.colors;
  await demo.setLighting({ colors: [[1, 2, 3]] });
  const edited = (await demo.getLighting()).settings.colors;
  check("short palette edit preserves unedited slots",
    JSON.stringify(edited) === JSON.stringify([[1, 2, 3], ...original.slice(1)]));
  await importBackup(demo, backup);
  check("full palette restores after short edit",
    JSON.stringify((await demo.getLighting()).settings.colors) === JSON.stringify(original));
  await demo.close();
}

// ---------------------------------------------------------------------------
// 2. Valid early sections + malformed data in EACH later section -> zero writes
// ---------------------------------------------------------------------------
{
  const rawDemo = new DemoDriver(epomakerDef);
  await rawDemo.open();
  await rawDemo.setActuation(["esc"], 1.1);
  await rawDemo.setAdvancedKey({ type: "toggle", key: "esc", code: 4, holdMs: 0 });
  await rawDemo.setMacro(0, [{ code: 4, down: true, delayMs: 10 }, { code: 4, down: false, delayMs: 10 }], 1);
  const validBase = await exportBackup(rawDemo);
  const before = await snapshotDemo(rawDemo);

  const malformedCases: Array<{ name: string; expectedField: string; mutate: (b: Record<string, unknown>) => void }> = [
    { name: "keys non-finite actuation", expectedField: "keys.esc.actuation", mutate: (b) => { (b.keys as Record<string, Record<string, unknown>>).esc.actuation = Number.NaN; } },
    { name: "keys out-of-range actuation on reject policy", expectedField: "keys.esc.actuation", mutate: (b) => { (b.keys as Record<string, Record<string, unknown>>).esc.actuation = 9.5; } },
    { name: "keys invalid switchType", expectedField: "keys.esc.switchType", mutate: (b) => { (b.keys as Record<string, Record<string, unknown>>).esc.switchType = 999; } },
    { name: "macros not array", expectedField: "macros", mutate: (b) => { b.macros = { slot: 0 }; } },
    { name: "macros slot out of range", expectedField: "macros[0].slot", mutate: (b) => { b.macros = [{ slot: 99, repeat: 1, events: [] }]; } },
    { name: "macros invalid event code", expectedField: "macros[0].events[0].code", mutate: (b) => { b.macros = [{ slot: 0, repeat: 1, events: [{ code: 999, down: true, delayMs: 10 }] }]; } },
    { name: "keymaps non-integer layer", expectedField: "keymaps.fn1", mutate: (b) => { b.keymaps = { fn1: { esc: 4 } }; } },
    { name: "keymaps layer >= driver.layers", expectedField: "keymaps.9", mutate: (b) => { b.keymaps = { 9: { esc: 4 } }; } },
    { name: "advancedKeys unknown type", expectedField: "advancedKeys[0].type", mutate: (b) => { b.advancedKeys = [{ type: "bogus", key: "esc" }]; } },
    { name: "advancedKeys invalid SOCD mode", expectedField: "advancedKeys[0].mode", mutate: (b) => { b.advancedKeys = [{ type: "socd", key: "a", other: "d", mode: 99 }]; } },
    { name: "keyColors bad RGB tuple", expectedField: "keyColors.esc", mutate: (b) => { b.keyColors = { esc: [255, 0] }; } },
    { name: "keyColorSlots bad RGB channel", expectedField: "keyColorSlots[0].esc[2]", mutate: (b) => { b.keyColorSlots = [{ esc: [0, 0, 300] }]; } },
    { name: "invalid palette component", expectedField: "lighting.colors[0][1]", mutate: (b) => { b.lighting = { colors: [[1, 256, 0]] }; } },
    { name: "lighting effect out of range", expectedField: "lighting.effect", mutate: (b) => { b.lighting = { effect: 99 }; } },
    { name: "sideLighting bad brightness", expectedField: "sideLighting.brightness", mutate: (b) => { b.sideLighting = { on: true, effect: 0, brightness: 99, speed: 1, rainbow: false, color: [1, 2, 3] }; } },
    { name: "device unsupported pollingRate", expectedField: "device.pollingRate", mutate: (b) => { b.device = { pollingRate: 12345 }; } },
    { name: "device invalid osMode", expectedField: "device.osMode", mutate: (b) => { b.device = { osMode: "linux" }; } },
  ];

  for (const tc of malformedCases) {
    const spy = spyDriver(rawDemo);
    const bad = structuredClone(validBase) as unknown as Record<string, unknown>;
    // Ensure early sections are valid and different so any premature write would show up
    (bad.keys as Record<string, Record<string, unknown>>).esc.actuation = 2.2;
    tc.mutate(bad);

    let err: unknown = null;
    try {
      await importBackup(spy.driver, bad as unknown as KaekeyBackup);
    } catch (e) {
      err = e;
    }
    check(`2. ${tc.name}: BackupValidationError + zero writes`,
      err instanceof BackupValidationError
      && err.message.includes(tc.expectedField)
      && spy.calls.length === 0
      && (await snapshotDemo(rawDemo)) === before,
      `err=${String(err)} calls=${JSON.stringify(spy.calls)}`);
  }
}

// ---------------------------------------------------------------------------
// 3. Omitted vs explicit empty vs all-skipped sections
// ---------------------------------------------------------------------------
{
  const demo = new DemoDriver(epomakerDef);
  await demo.open();
  await demo.setAdvancedKey({ type: "toggle", key: "esc", code: 4, holdMs: 0 });
  await demo.setMacro(0, [{ code: 4, down: true, delayMs: 10 }], 1);

  // 3a. Omitted advancedKeys & macros preserve existing data
  await importBackup(demo, {
    format: "kaekey-backup",
    version: 1,
    exportedAt: "",
    keyboardId: epomakerDef.id,
    keyboardName: epomakerDef.name,
    driver: "epomaker",
    keys: { esc: { actuation: 1.4, rt: false, rtPress: 0.2, rtRelease: 0.2 } },
  });
  check("3a. omitted advancedKeys & macros are preserved",
    (await demo.getAdvancedKeys()).length === 1 && (await demo.getMacros()).slots[0].events.length === 1);

  // 3b. Populated advancedKeys where every entry is unsupported on target must NOT wipe existing keys
  const skippedRes = await importBackup(demo, {
    format: "kaekey-backup",
    version: 1,
    exportedAt: "",
    keyboardId: epomakerDef.id,
    keyboardName: epomakerDef.name,
    driver: "epomaker",
    advancedKeys: [{ type: "depth_duel", key: "a", other: "d" }], // unsupported on Epomaker
  });
  check("3b. all-skipped populated advancedKeys keeps existing advanced keys and warns",
    (await demo.getAdvancedKeys()).length === 1 && skippedRes.warnings.length >= 2,
    JSON.stringify(skippedRes.warnings));

  // 3c. Explicit empty advancedKeys: [] and macros: [] clear existing entries
  await importBackup(demo, {
    format: "kaekey-backup",
    version: 1,
    exportedAt: "",
    keyboardId: epomakerDef.id,
    keyboardName: epomakerDef.name,
    driver: "epomaker",
    advancedKeys: [],
    macros: [],
  });
  check("3c. explicit empty arrays clear advancedKeys and macros",
    (await demo.getAdvancedKeys()).length === 0 && (await demo.getMacros()).slots[0].events.length === 0);
}

// ---------------------------------------------------------------------------
// 4. Execution order: macros < clearAdvancedKey < setKeymap < setAdvancedKey < pollingRate last
// ---------------------------------------------------------------------------
{
  const demo = new DemoDriver(epomakerDef);
  await demo.open();
  await demo.setAdvancedKey({ type: "toggle", key: "esc", code: 4, holdMs: 0 });
  await demo.setMacro(0, [{ code: 4, down: true, delayMs: 10 }, { code: 4, down: false, delayMs: 10 }], 1);
  const bk = await exportBackup(demo);
  bk.device = { ...bk.device, osMode: "mac", pollingRate: 4000 }; // force both immediate + polling rate writes

  const spy = spyDriver(demo);
  await importBackup(spy.driver, bk);

  const idxMacro = spy.calls.indexOf("setMacro");
  const idxClearAdv = spy.calls.indexOf("clearAdvancedKey");
  const idxKeymap = spy.calls.indexOf("setKeymap");
  const idxSetAdv = spy.calls.indexOf("setAdvancedKey");
  const lastCall = spy.calls.at(-1);

  check("4. strict execution order (macros < clearAdv < keymap < setAdv; device pollingRate last)",
    idxMacro >= 0 && idxClearAdv > idxMacro && idxKeymap > idxClearAdv && idxSetAdv > idxKeymap && lastCall === "setDeviceSettings",
    JSON.stringify(spy.calls));
}

// ---------------------------------------------------------------------------
// 5. Legacy viber-backup round-trip, cross-family restore, profile clone, Epomaker clamping
// ---------------------------------------------------------------------------
{
  const epoDemo = new DemoDriver(epomakerDef);
  await epoDemo.open();
  await epoDemo.setActuation(["esc"], 1.3);
  await epoDemo.setKeyColors({ esc: [10, 20, 30] }, 0);
  await epoDemo.setDeviceSettings({ osMode: "mac" });
  const exported = await exportBackup(epoDemo);

  // Legacy format header
  const legacy = validateBackup({ ...JSON.parse(JSON.stringify(exported)), format: "viber-backup" });
  check("5a. legacy viber-backup format validates and normalizes to kaekey-backup", legacy.format === "kaekey-backup");

  // Cross-family restore: Epomaker (has independent release) -> AULA Demo (releasePoint=false)
  await epoDemo.setDeadzones(["esc"], { top: 0.2, bottom: 0.3, release: 0.9 });
  const exportedWithRel = await exportBackup(epoDemo);
  check("5b0. capable target (releasePoint=true) exports and restores custom release travel",
    exportedWithRel.keys?.esc.release === 0.9);
  await epoDemo.setDeadzones(["esc"], { release: 2.0 });
  await importBackup(epoDemo, exportedWithRel);
  check("5b1. capable target restores custom release=0.9 over 2.0",
    (await epoDemo.getKeySettings()).esc.release === 0.9);

  const aulaDemo = new DemoDriver(aulaDef);
  await aulaDemo.open();
  const crossRes = await importBackup(aulaDemo, exportedWithRel);
  const aulaEsc = (await aulaDemo.getKeySettings()).esc;
  check("5b2. cross-family restore to AULA Demo ignores release with warning and keeps actuation/deadzones/colors/osMode",
    aulaEsc.actuation === 1.3
    && aulaEsc.release === undefined
    && aulaEsc.topDeadzone === 0.2
    && aulaEsc.bottomDeadzone === 0.3
    && (await aulaDemo.getKeyColors(0)).esc.join(",") === "10,20,30"
    && (await aulaDemo.getDeviceSettings()).osMode === "mac"
    && crossRes.warnings.some((w) => w.includes("epomaker") && w.includes("aula"))
    && crossRes.warnings.some((w) => w.toLowerCase().includes("release")),
    JSON.stringify({ aulaEsc, warnings: crossRes.warnings }));

  // Profile cloning uses preparation & succeeds
  const cloneRes = await cloneProfile(epoDemo, 0, 1);
  check("5c. cloneProfile prepares and executes cleanly", cloneRes.warnings.length === 0 && !cloneRes.reconnects);

  // Epomaker clamping policy preserved during preparation
  const clampTarget = new DemoDriver(epomakerDef);
  await clampTarget.open();
  Object.defineProperty(clampTarget, "travelRangePolicy", { value: "clamp" });
  const clampedPlan = await prepareBackupImport(clampTarget, {
    format: "kaekey-backup",
    version: 1,
    exportedAt: "",
    keyboardId: epomakerDef.id,
    keyboardName: epomakerDef.name,
    driver: "epomaker",
    keys: { esc: { actuation: 9.9, rt: false, rtPress: 0.2, rtRelease: 0.2 } },
  });
  check("5d. travelRangePolicy='clamp' allows finite out-of-range travel through preparation",
    clampedPlan.steps.length === 2);
}

// ---------------------------------------------------------------------------
// 6. Transport failure after one successful write -> BackupExecutionError(partial=true)
// ---------------------------------------------------------------------------
{
  const demo = new DemoDriver(epomakerDef);
  await demo.open();
  const bk = await exportBackup(demo);
  const spy = spyDriver(demo, { failOn: "setRapidTrigger" });

  let caught: unknown = null;
  try {
    await importBackup(spy.driver, bk);
  } catch (e) {
    caught = e;
  }

  check("6a. I/O failure after earlier write throws BackupExecutionError with partial=true",
    caught instanceof BackupExecutionError
    && caught.partial === true
    && caught.step === "Restoring rapid trigger"
    && caught.completedSteps.includes("Restoring actuation points"),
    String(caught));
  check("6b. execution stops immediately after failing step (no keymap/lighting/device writes)",
    !spy.calls.includes("setKeymap") && !spy.calls.includes("setLighting") && !spy.calls.includes("setDeviceSettings"),
    JSON.stringify(spy.calls));
}

// ---------------------------------------------------------------------------
// 7. LocalServerDriver reconnect propagation through importBackup & sticky result
// ---------------------------------------------------------------------------
{
  const BASE = "http://127.0.0.1:8765/api/";
  const origFetch = globalThis.fetch;
  const postedDeviceBodies: unknown[] = [];

  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const path = String(input).slice(BASE.length);
    const method = init?.method ?? "GET";
    if (path === "connect" && method === "POST") {
      return new Response(JSON.stringify({
        connected: true,
        capabilities: ["polling_rate", "os_mode"],
        info: { model: "WIN68HE MAX" },
      }), { status: 200 });
    }
    if (path === "disconnect" && method === "POST") {
      return new Response(JSON.stringify({ connected: false }), { status: 200 });
    }
    if (path === "device" && method === "GET") {
      return new Response(JSON.stringify({
        polling_rate: 1000,
        polling_rates: [1000, 2000, 4000],
        os_mode: "win",
      }), { status: 200 });
    }
    if (path === "device" && method === "POST") {
      const body = JSON.parse(String(init?.body)) as Record<string, unknown>;
      postedDeviceBodies.push(body);
      if ("polling_rate" in body) {
        return new Response(JSON.stringify({ ok: true, reconnects: true }), { status: 200 });
      }
      return new Response(JSON.stringify({ ok: true }), { status: 200 });
    }
    return new Response(JSON.stringify({ ok: true }), { status: 200 });
  }) as typeof fetch;

  try {
    const serverDrv = new LocalServerDriver(aulaDef, "aula:0", BASE);
    await serverDrv.open();
    const res = await importBackup(serverDrv, {
      format: "kaekey-backup",
      version: 1,
      exportedAt: "",
      keyboardId: aulaDef.id,
      keyboardName: aulaDef.name,
      driver: "aula",
      device: { osMode: "mac", pollingRate: 2000 },
    });
    let expectReconnectCalls = 0;
    if (res.reconnects) expectReconnectCalls++;

    check("7a. LocalServerDriver polling change sends os_mode then polling_rate and propagates reconnects: true",
      res.reconnects === true
      && expectReconnectCalls === 1
      && JSON.stringify(postedDeviceBodies) === JSON.stringify([{ os_mode: "mac" }, { polling_rate: 2000 }]),
      JSON.stringify({ res, postedDeviceBodies }));

    // Verify a later step returning undefined or { reconnects: false } cannot erase a prior positive signal
    const stickyRes = await executePreparedImport(serverDrv, {
      backup: {
        format: "kaekey-backup",
        version: 1,
        exportedAt: "",
        keyboardId: aulaDef.id,
        keyboardName: aulaDef.name,
        driver: "aula",
      },
      warnings: [],
      steps: [
        { name: "trigger reconnect", run: async (d) => d.setDeviceSettings({ pollingRate: 2000 }) },
        { name: "follow-up undefined", run: async () => undefined },
        { name: "follow-up false", run: async () => ({ reconnects: false }) },
      ],
    });
    check("7b. executePreparedImport preserves prior reconnects: true across later non-reconnecting steps",
      stickyRes.reconnects === true, JSON.stringify(stickyRes));

    await serverDrv.close();
  } finally {
    globalThis.fetch = origFetch;
  }
}

console.log(`backup: ${pass} passed, ${fails.length} failed`);
if (fails.length) {
  for (const f of fails) console.error("  FAIL", f);
  process.exit(1);
}
