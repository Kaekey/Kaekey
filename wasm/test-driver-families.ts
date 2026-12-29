// Tests for shared per-family metadata (src/lib/drivers/families.ts), per-instance
// negotiated capability isolation across two devices of the same family, and stale-state
// clearing on reconnect.
//   npm run test:families

import { existsSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { AulaCore, CMD as AULA_CMD, ORDER } from "../src/lib/core/aula-core.ts";
import { EpomakerCore } from "../src/lib/core/epomaker-core.ts";
import { SayoDeviceCore } from "../src/lib/core/sayodevice-core.ts";
import { AulaDriver } from "../src/lib/drivers/aula.ts";
import { FeatureNotImplemented } from "../src/lib/drivers/base.ts";
import { DemoDriver } from "../src/lib/drivers/demo.ts";
import { EpomakerDriver } from "../src/lib/drivers/epomaker.ts";
import { DRIVER_FAMILIES, getFamilyMeta } from "../src/lib/drivers/families.ts";
import { LocalServerDriver } from "../src/lib/drivers/local-server.ts";
import { SayoDeviceDriver } from "../src/lib/drivers/sayodevice.ts";
import type { FeatureReportTransport, ReportTransport } from "../src/lib/transport/types.ts";
import type { KeyboardDefinition } from "../src/lib/types.ts";
import { aulaReply, sayoReply } from "./test-frame-helpers.ts";

const here = dirname(fileURLToPath(import.meta.url));
const aulaDef: KeyboardDefinition = JSON.parse(readFileSync(join(here, "../public/keyboards/aula-win68-he-max.json"), "utf8"));
const epomakerDef: KeyboardDefinition = JSON.parse(readFileSync(join(here, "../public/keyboards/epomaker-g84-he-jis.json"), "utf8"));
const sayoDef: KeyboardDefinition = JSON.parse(readFileSync(join(here, "../public/keyboards/sayodevice-o3c.json"), "utf8"));

const aulaCore = await AulaCore.load(readFileSync(join(here, "../public/wasm/aula_core.wasm")));
const epomakerCore = await EpomakerCore.load(readFileSync(join(here, "../public/wasm/epomaker_core.wasm")));
const sayoCore = await SayoDeviceCore.load(readFileSync(join(here, "../public/wasm/sayodevice_core.wasm")));

let pass = 0;
const fails: string[] = [];
function check(name: string, ok: boolean, detail = "") {
  if (ok) pass++;
  else fails.push(`${name}${detail ? `: ${detail}` : ""}`);
}

function makeAulaMock(protocol: [number, number, number], switchIds: number[]): ReportTransport {
  const ls = new Set<(d: Uint8Array) => void>();
  const rows = Array.from({ length: 6 }, () => new Array<number>(21).fill(0));
  let idx = 0;
  for (const k of aulaDef.layout.flat()) { rows[Math.floor(idx / 21)][idx % 21] = k.code as number; idx++; }
  return {
    onReport(l) { ls.add(l); return () => { ls.delete(l); }; },
    async close() { ls.clear(); },
    async send(req) {
      const cmd = req[2], pl = req.subarray(4);
      let rep: Uint8Array | null = null;
      if (cmd === AULA_CMD.sync) { const p = new Uint8Array(55); p[7] = 1; rep = aulaReply(cmd, p); }
      else if (cmd === AULA_CMD.generic && pl[0] === ORDER.name) { const p = new Uint8Array(34); p[1] = ORDER.name; rep = aulaReply(cmd, p); }
      else if (cmd === AULA_CMD.generic && pl[0] === ORDER.protocolVersion) {
        rep = aulaReply(cmd, [0, ORDER.protocolVersion, ((protocol[1] & 0xf) << 4) | (protocol[2] & 0xf), protocol[0] & 0xf]);
      } else if (cmd === AULA_CMD.generic && pl[0] === ORDER.precision) {
        rep = aulaReply(cmd, [0, ORDER.precision, 10, 100, 0, 3400 & 0xff, 3400 >> 8]);
      } else if (cmd === AULA_CMD.generic && pl[0] === ORDER.switchList) {
        const p = new Uint8Array(2 + switchIds.length * 2 + 2);
        p[1] = ORDER.switchList;
        switchIds.forEach((id, i) => { p[2 + i * 2] = id >> 8; p[2 + i * 2 + 1] = id & 0xff; });
        rep = aulaReply(cmd, p);
      } else if (cmd === AULA_CMD.defkey) {
        const p = new Uint8Array(45);
        p[1] = pl[1]; for (let i = 0; i < 21; i++) p[2 + i] = rows[pl[1]]?.[i] ?? 0;
        p[23] = pl[2]; for (let i = 0; i < 21; i++) p[24 + i] = rows[pl[2]]?.[i] ?? 0;
        rep = aulaReply(cmd, p);
      }
      if (rep) queueMicrotask(() => { for (const l of [...ls]) l(rep!); });
    },
  };
}

function makeSayoMock(apiList: number[]): ReportTransport {
  const ls = new Set<(d: Uint8Array) => void>();
  return {
    onReport(l) { ls.add(l); return () => { ls.delete(l); }; },
    async close() { ls.clear(); },
    async send(req) {
      const cmd = req[5];
      let rep: Uint8Array | null = null;
      if (cmd === 0x00) rep = sayoReply(0x00, 0, [4, 0, 0x0c, 0x09, 0, 0, 0, 0x55, 0, 0, 0x10, 0x06, ...apiList]);
      else if (cmd === 0x01) rep = sayoReply(0x01, 0, new Array<number>(48).fill(0), 3);
      else if (cmd === 0x02) rep = sayoReply(0x02, 0, new Array<number>(44).fill(0));
      if (rep) queueMicrotask(() => { for (const l of [...ls]) l(rep!); });
    },
  };
}

const noopFeature: FeatureReportTransport = {
  async sendFeature() {},
  async receiveFeature() { return new Uint8Array(64); },
  async close() {},
};

// ---- 1. Static family defaults shared across hardware, Demo, LocalServer ----

{
  const epoMeta = DRIVER_FAMILIES.epomaker;
  const epoHw = new EpomakerDriver(epomakerDef, noopFeature, epomakerCore);
  const epoDemo = new DemoDriver(epomakerDef);
  const epoLs = new LocalServerDriver(epomakerDef, "epo:0", "http://127.0.0.1:8765/api/");

  check("1a. Epomaker static metadata matches across HW, Demo, LocalServer",
    epoHw.switchesGlobal === epoMeta.switchesGlobal
    && epoDemo.switchesGlobal === epoMeta.switchesGlobal
    && epoLs.switchesGlobal === epoMeta.switchesGlobal
    && epoHw.canRenameProfiles === false && epoDemo.canRenameProfiles === false && epoLs.canRenameProfiles === false
    && epoHw.profileLayers === 1 && epoDemo.profileLayers === 1 && epoLs.profileLayers === 1
    && epoHw.switchTypes === epoMeta.defaultSwitchTypes && epoLs.switchTypes === epoMeta.defaultSwitchTypes
    && epoHw.advancedKeyTypes === epoMeta.advancedKeyTypes
    && epoDemo.advancedKeyTypes === epoMeta.advancedKeyTypes
    && epoLs.advancedKeyTypes === epoMeta.advancedKeyTypes);

  const aulaMeta = DRIVER_FAMILIES.aula;
  const aulaHw = new AulaDriver(aulaDef, makeAulaMock([1, 0, 2], [11]), aulaCore);
  const aulaDemo = new DemoDriver(aulaDef);
  const aulaLs = new LocalServerDriver(aulaDef, "aula:0", "http://127.0.0.1:8765/api/");

  check("1b. AULA static metadata matches across HW, Demo, LocalServer",
    aulaHw.releasePoint === aulaMeta.releasePoint
    && aulaDemo.releasePoint === aulaMeta.releasePoint
    && aulaLs.releasePoint === aulaMeta.releasePoint
    && aulaDemo.switchTypes.length > 0 && aulaHw.switchTypes.length === 0);

  check("1c. getFamilyMeta returns null for unknown family", getFamilyMeta("nonexistent") === null);
}

// ---- 2. Two devices of one family keep negotiated features & switches per instance ----

{
  // Two AULA devices: one protocol 1.0.2 with superResponse & 3 switches, one protocol 1.0.0 with none
  const aulaSuperDef: KeyboardDefinition = { ...aulaDef, driverOptions: { superResponse: true } };
  const devA = new AulaDriver(aulaSuperDef, makeAulaMock([1, 0, 2], [11, 1, 2]), aulaCore);
  const devB = new AulaDriver(aulaDef, makeAulaMock([1, 0, 0], []), aulaCore);
  await devA.open();
  await devB.open();

  check("2a. AULA instances keep independent capabilities and switchTypes",
    devA.has("deadzones") && devA.has("low_latency") && devA.switchTypes.length === 3
    && !devB.has("deadzones") && !devB.has("low_latency") && devB.switchTypes.length === 0);

  // Two Epomaker devices: one with sideLight, one without
  const epoWithSide = new EpomakerDriver({ ...epomakerDef, driverOptions: { sideLight: true } }, noopFeature, epomakerCore);
  const epoNoSide = new EpomakerDriver({ ...epomakerDef, driverOptions: { sideLight: false } }, noopFeature, epomakerCore);
  check("2b. Epomaker instances keep independent rgb_side capability",
    epoWithSide.has("rgb_side") && !epoNoSide.has("rgb_side"));

  // Two SayoDevice devices: one with telemetry (0x15), one without
  const sayoA = new SayoDeviceDriver(sayoDef, makeSayoMock([0x01, 0x02, 0x0d, 0x15, 0x1c]), sayoCore);
  const sayoB = new SayoDeviceDriver(sayoDef, makeSayoMock([0x01, 0x02, 0x0d, 0x1c]), sayoCore);
  await sayoA.open();
  await sayoB.open();
  check("2c. SayoDevice instances keep independent telemetry capability",
    sayoA.has("telemetry") && !sayoB.has("telemetry"));
}

// ---- 3. Reconnecting clears stale per-instance state ------------------------

{
  const origFetch = globalThis.fetch;
  let phase = 1;
  try {
    globalThis.fetch = (async (url) => {
      if (String(url).endsWith("disconnect")) return new Response(JSON.stringify({ connected: false }), { status: 200 });
      if (phase === 1) {
        return new Response(JSON.stringify({
          connected: true,
          capabilities: ["actuation", "remap", "deadzones"],
          switch_ids: [11, 1, 2],
          info: { model: "Board A", extra_fact: "stale" },
        }), { status: 200 });
      }
      return new Response(JSON.stringify({
        connected: true,
        capabilities: ["actuation"],
        info: { model: "Board B" },
      }), { status: 200 });
    }) as typeof fetch;

    const ls = new LocalServerDriver(aulaDef, "aula:0", "http://127.0.0.1:8765/api/");
    await ls.open();
    check("3a. LocalServer first connect sets remap, switches, and facts",
      ls.has("remap") && ls.layers === 4 && ls.keycodeSet === "aula"
      && ls.switchTypes.length === 3 && ls.info()["extra fact"] === "stale");

    await ls.close();
    phase = 2;
    await ls.open();
    check("3b. LocalServer reconnect clears stale capabilities, layers, keycodeSet, switches, and facts",
      !ls.has("remap") && !ls.has("deadzones") && ls.layers === 0 && ls.keycodeSet === null
      && ls.switchTypes.length === 0 && ls.info().model === "Board B" && !("extra fact" in ls.info()),
      JSON.stringify({ caps: [...ls.capabilities], layers: ls.layers, keycodeSet: ls.keycodeSet, sw: ls.switchTypes.length, info: ls.info() }));
  } finally {
    globalThis.fetch = origFetch;
  }

  // Re-opening AulaDriver against older firmware clears switches and deadzones from earlier session
  let currentProto: [number, number, number] = [1, 0, 2];
  let currentSwitches = [11, 1];
  const ls = new Set<(d: Uint8Array) => void>();
  const rows = Array.from({ length: 6 }, () => new Array<number>(21).fill(0));
  let idx = 0;
  for (const k of aulaDef.layout.flat()) { rows[Math.floor(idx / 21)][idx % 21] = k.code as number; idx++; }
  const dynamicTransport: ReportTransport = {
    onReport(l) { ls.add(l); return () => { ls.delete(l); }; },
    async close() { ls.clear(); },
    async send(req) {
      const cmd = req[2], pl = req.subarray(4);
      let rep: Uint8Array | null = null;
      if (cmd === AULA_CMD.sync) { const p = new Uint8Array(55); p[7] = 1; rep = aulaReply(cmd, p); }
      else if (cmd === AULA_CMD.generic && pl[0] === ORDER.name) { const p = new Uint8Array(34); p[1] = ORDER.name; rep = aulaReply(cmd, p); }
      else if (cmd === AULA_CMD.generic && pl[0] === ORDER.protocolVersion) {
        rep = aulaReply(cmd, [0, ORDER.protocolVersion, ((currentProto[1] & 0xf) << 4) | (currentProto[2] & 0xf), currentProto[0] & 0xf]);
      } else if (cmd === AULA_CMD.generic && pl[0] === ORDER.precision) {
        rep = aulaReply(cmd, [0, ORDER.precision, 10, 100, 0, 3400 & 0xff, 3400 >> 8]);
      } else if (cmd === AULA_CMD.generic && pl[0] === ORDER.switchList) {
        const p = new Uint8Array(2 + currentSwitches.length * 2 + 2);
        p[1] = ORDER.switchList;
        currentSwitches.forEach((id, i) => { p[2 + i * 2] = id >> 8; p[2 + i * 2 + 1] = id & 0xff; });
        rep = aulaReply(cmd, p);
      } else if (cmd === AULA_CMD.defkey) {
        const p = new Uint8Array(45);
        p[1] = pl[1]; for (let i = 0; i < 21; i++) p[2 + i] = rows[pl[1]]?.[i] ?? 0;
        p[23] = pl[2]; for (let i = 0; i < 21; i++) p[24 + i] = rows[pl[2]]?.[i] ?? 0;
        rep = aulaReply(cmd, p);
      }
      if (rep) queueMicrotask(() => { for (const l of [...ls]) l(rep!); });
    },
  };
  const dynAula = new AulaDriver(aulaDef, dynamicTransport, aulaCore);
  await dynAula.open();
  check("3c. AulaDriver initial open has deadzones and 2 switches", dynAula.has("deadzones") && dynAula.switchTypes.length === 2);
  currentProto = [1, 0, 0];
  currentSwitches = [];
  await dynAula.open();
  check("3d. AulaDriver re-open clears stale deadzones and switchTypes", !dynAula.has("deadzones") && dynAula.switchTypes.length === 0);
}

// ---- 4. DemoDriver aligns remap capabilities, layers, and keycodeSet across every shipped definition ----

{
  const defFiles: string[] = JSON.parse(readFileSync(join(here, "../public/keyboards/index.json"), "utf8"));
  check("4a. keyboard index lists shipped definitions", defFiles.length >= 3);

  for (const file of defFiles) {
    const def: KeyboardDefinition = JSON.parse(readFileSync(join(here, "../public/keyboards", file), "utf8"));
    const demo = new DemoDriver(def);
    await demo.open();
    const meta = getFamilyMeta(def.driver);

    check(`4b. ${file}: Demo layers & keycodeSet match family metadata`,
      demo.layers === (meta ? meta.layers : 4) && demo.keycodeSet === (meta ? meta.keycodeSet : (def.driver || "aula")),
      JSON.stringify({ layers: demo.layers, keycodeSet: demo.keycodeSet, metaLayers: meta?.layers, metaSet: meta?.keycodeSet }));

    if (demo.has("remap")) {
      const catPath = join(here, "../public/keycodes", `${demo.keycodeSet}.json`);
      const catExists = demo.keycodeSet != null && existsSync(catPath);
      const layer0 = await demo.getKeymap(0);
      const lastLayer = await demo.getKeymap(demo.layers - 1);
      check(`4c. ${file}: advertised remap has usable layers and loadable keycode catalog`,
        demo.layers > 0 && catExists
        && Object.keys(layer0).length === demo.keyIds.length
        && Object.keys(lastLayer).length === demo.keyIds.length,
        JSON.stringify({ layers: demo.layers, catPath, catExists }));
    } else {
      let getErr: unknown = null;
      let setErr: unknown = null;
      try { await demo.getKeymap(0); } catch (e) { getErr = e; }
      try { await demo.setKeymap(0, { [demo.keyIds[0]]: 4 }); } catch (e) { setErr = e; }
      check(`4d. ${file}: disabled remap has 0 layers, null keycodeSet, and rejects keymap ops with FeatureNotImplemented`,
        demo.layers === 0 && demo.keycodeSet === null
        && getErr instanceof FeatureNotImplemented && setErr instanceof FeatureNotImplemented
        && demo.has("actuation") && demo.has("rapid_trigger") && demo.has("rgb_effects"),
        JSON.stringify({ layers: demo.layers, keycodeSet: demo.keycodeSet, getErr: String(getErr), setErr: String(setErr) }));
    }

    // Catalog-dependent advanced keys and macros must be gated consistently with keycodeSet
    if (demo.keycodeSet != null) {
      check(`4e. ${file}: boards with keycode catalog advertise working advanced_keys and macros`,
        demo.has("advanced_keys") && demo.has("macros") && demo.macroCodec !== null);
      const adv = await demo.getAdvancedKeys();
      const mac = await demo.getMacros();
      check(`4f. ${file}: catalog-backed Demo reads advanced_keys and macros`,
        Array.isArray(adv) && mac.count > 0 && mac.slots.length === mac.count);
    } else {
      const rejectFeature = async (fn: () => Promise<unknown>, feat: string) => {
        try { await fn(); return false; } catch (e) { return e instanceof FeatureNotImplemented && e.feature === feat; }
      };
      const firstKey = demo.keyIds[0];
      check(`4e. ${file}: boards without keycode catalog disable advanced_keys and macros`,
        !demo.has("advanced_keys") && !demo.has("macros") && demo.macroCodec === null);
      check(`4f. ${file}: disabled advanced_keys rejects read/write/clear with FeatureNotImplemented`,
        await rejectFeature(() => demo.getAdvancedKeys(), "advanced_keys")
        && await rejectFeature(() => demo.setAdvancedKey({ type: "toggle", key: firstKey, code: 4, holdMs: 0 }), "advanced_keys")
        && await rejectFeature(() => demo.clearAdvancedKey(firstKey), "advanced_keys"));
      check(`4g. ${file}: disabled macros rejects read/write/clear with FeatureNotImplemented`,
        await rejectFeature(() => demo.getMacros(), "macros")
        && await rejectFeature(() => demo.setMacro(0, [], 1), "macros")
        && await rejectFeature(() => demo.clearMacro(0), "macros"));
    }

    if (demo.switchTypes.length === 0) {
      let swErr: unknown = null;
      try { await demo.setSwitchType([demo.keyIds[0]], 0); } catch (e) { swErr = e; }
      check(`4h. ${file}: Demo with no switch presets returns a clear unsupported-switch error`,
        swErr instanceof Error && /no switch presets|not supported/i.test(swErr.message) && !swErr.message.includes("0-0"),
        String(swErr));
    }

    await demo.close();
  }
}

// ---- 5. DemoDriver input validation (keymap IDs, layer & macro index bounds) ----

{
  const demo = new DemoDriver(aulaDef);
  await demo.open();
  const validKey = demo.keyIds[0];
  const origLayer0 = await demo.getKeymap(0);

  // Mixed valid + unknown key batch must reject without mutating validKey or inserting unknown key
  let kmErr: unknown = null;
  try { await demo.setKeymap(0, { [validKey]: 99, __bogus__: 4 }); } catch (e) { kmErr = e; }
  const afterBadKm = await demo.getKeymap(0);
  check("5a. Demo setKeymap rejects mixed valid/unknown key batch with zero mutation",
    kmErr instanceof Error && kmErr.message.includes("__bogus__")
    && JSON.stringify(afterBadKm) === JSON.stringify(origLayer0)
    && !("__bogus__" in afterBadKm),
    JSON.stringify({ kmErr: String(kmErr), changed: afterBadKm[validKey], hasBogus: "__bogus__" in afterBadKm }));

  // Layer bounds: fractional, negative, non-finite, upper bound
  const badLayers = [-1, 1.5, Number.NaN, Number.POSITIVE_INFINITY, Number.NEGATIVE_INFINITY, demo.layers];
  let allBadLayersRejected = true;
  for (const bad of badLayers) {
    let gErr = false;
    let sErr = false;
    try { await demo.getKeymap(bad); } catch { gErr = true; }
    try { await demo.setKeymap(bad, { [validKey]: 4 }); } catch { sErr = true; }
    if (!gErr || !sErr) allBadLayersRejected = false;
  }
  check("5b. Demo getKeymap/setKeymap reject fractional, negative, non-finite, and upper-bound layers",
    allBadLayersRejected && JSON.stringify(await demo.getKeymap(0)) === JSON.stringify(origLayer0));

  // Valid first and last layers succeed
  await demo.setKeymap(0, { [validKey]: 42 });
  await demo.setKeymap(demo.layers - 1, { [validKey]: 43 });
  check("5c. Demo setKeymap/getKeymap accept valid first (0) and last (layers-1) layers",
    (await demo.getKeymap(0))[validKey] === 42 && (await demo.getKeymap(demo.layers - 1))[validKey] === 43);

  // Macro slot bounds: fractional, negative, non-finite, upper bound leave state untouched
  const beforeMacros = JSON.stringify(await demo.getMacros());
  const maxSlots = demo.macroCodec!.maxSlots;
  const badSlots = [-1, 1.5, Number.NaN, Number.POSITIVE_INFINITY, Number.NEGATIVE_INFINITY, maxSlots];
  let allBadSlotsRejected = true;
  for (const bad of badSlots) {
    let setErr = false;
    let clrErr = false;
    try { await demo.setMacro(bad, [{ code: 4, down: true, delayMs: 10 }], 1); } catch { setErr = true; }
    try { await demo.clearMacro(bad); } catch { clrErr = true; }
    if (!setErr || !clrErr) allBadSlotsRejected = false;
  }
  check("5d. Demo setMacro/clearMacro reject fractional, negative, non-finite, and upper-bound slots with zero mutation",
    allBadSlotsRejected && JSON.stringify(await demo.getMacros()) === beforeMacros);

  // Valid first (0) and last (maxSlots - 1) macro slots succeed
  await demo.setMacro(0, [{ code: 4, down: true, delayMs: 10 }], 2);
  await demo.setMacro(maxSlots - 1, [{ code: 5, down: true, delayMs: 20 }], 3);
  const afterMacros = await demo.getMacros();
  check("5e. Demo setMacro accepts valid first (0) and last (maxSlots-1) slots",
    afterMacros.slots[0].repeat === 2 && afterMacros.slots[0].events[0].code === 4
    && afterMacros.slots[maxSlots - 1].repeat === 3 && afterMacros.slots[maxSlots - 1].events[0].code === 5);
  await demo.clearMacro(0);
  await demo.clearMacro(maxSlots - 1);
  const clearedMacros = await demo.getMacros();
  check("5f. Demo clearMacro accepts valid first (0) and last (maxSlots-1) slots",
    clearedMacros.slots[0].events.length === 0 && clearedMacros.slots[maxSlots - 1].events.length === 0);

  await demo.close();
}

console.log(`driver families: ${pass} passed, ${fails.length} failed`);
if (fails.length) {
  for (const f of fails) console.error("  FAIL", f);
  process.exit(1);
}
