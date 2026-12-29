// Shared Driver contract/conformance test suite run across all 5 drivers without hardware
// or browser globals: AulaDriver, EpomakerDriver, SayoDeviceDriver, DemoDriver, LocalServerDriver.
//   npm run test:conformance

import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { ADV, AulaCore, CMD as AULA_CMD, FIELD, ORDER, PROFILES as AULA_PROFILES, TOUCH } from "../src/lib/core/aula-core.ts";
import { EpomakerCore, KEY_LIGHT_MODE, OS_MODE, SIDE_LIGHT_MODE, SUBOP } from "../src/lib/core/epomaker-core.ts";
import { SAYO_REPORT_ID, SAYO_REPORT_SIZE, SayoDeviceCore } from "../src/lib/core/sayodevice-core.ts";
import { AulaDriver } from "../src/lib/drivers/aula.ts";
import { Driver, FEATURES, FeatureNotImplemented, isAbortError, type Feature } from "../src/lib/drivers/base.ts";
import { DemoDriver } from "../src/lib/drivers/demo.ts";
import { EpomakerDriver } from "../src/lib/drivers/epomaker.ts";
import { LocalServerDriver } from "../src/lib/drivers/local-server.ts";
import { SayoDeviceDriver } from "../src/lib/drivers/sayodevice.ts";
import type { FeatureReportTransport, ReportTransport } from "../src/lib/transport/types.ts";
import type { KeyboardDefinition } from "../src/lib/types.ts";

const here = dirname(fileURLToPath(import.meta.url));
const aulaDef: KeyboardDefinition = JSON.parse(readFileSync(join(here, "../public/keyboards/aula-win68-he-max.json"), "utf8"));
const epomakerDef: KeyboardDefinition = JSON.parse(readFileSync(join(here, "../public/keyboards/epomaker-g84-he-jis.json"), "utf8"));
const sayoDef: KeyboardDefinition = JSON.parse(readFileSync(join(here, "../public/keyboards/sayodevice-o3c.json"), "utf8"));

const aulaCore = await AulaCore.load(readFileSync(join(here, "../public/wasm/aula_core.wasm")));
const epomakerCore = await EpomakerCore.load(readFileSync(join(here, "../public/wasm/epomaker_core.wasm")));
const sayoCore = await SayoDeviceCore.load(readFileSync(join(here, "../public/wasm/sayodevice_core.wasm")));

export type FiniteRangePolicy = "reject" | "clamp";

export interface ConformanceInstance {
  driver: Driver;
  /** Number of underlying transport/server operations executed so far. */
  ioCount(): number;
  /** Serializable snapshot of underlying mutable device state. */
  snapshot(): string;
  /** Optional teardown for test-level global hooks (e.g. mocked fetch). */
  cleanup?: () => void;
}

export interface ConformanceFixture {
  name: string;
  finiteRangePolicy: FiniteRangePolicy;
  /** True when invalid writes are rejected client-side before touching transport/HTTP. */
  clientSideValidation: boolean;
  create(): Promise<ConformanceInstance>;
}

export interface ConformanceSummary {
  name: string;
  finiteRangePolicy: FiniteRangePolicy;
  applicableReads: string[];
  unsupportedChecked: string[];
  passed: number;
  failed: string[];
}

// ---- Reusable conformance runner --------------------------------------------

export async function runDriverConformanceSuite(fixture: ConformanceFixture): Promise<ConformanceSummary> {
  let passed = 0;
  const failed: string[] = [];
  const applicableReads: string[] = [];
  const unsupportedChecked: string[] = [];

  const check = (op: string, ok: boolean, detail = "") => {
    if (ok) passed++;
    else failed.push(`[${fixture.name}] ${op}${detail ? `: ${detail}` : ""}`);
  };
  const rejects = async (op: string, fn: () => Promise<unknown>, pred?: (e: unknown) => boolean) => {
    try {
      await fn();
      failed.push(`[${fixture.name}] ${op}: expected rejection, succeeded`);
    } catch (e) {
      if (pred && !pred(e)) {
        failed.push(`[${fixture.name}] ${op}: unexpected error ${e instanceof Error ? `${e.name}: ${e.message}` : String(e)}`);
      } else {
        passed++;
      }
    }
  };

  const inst = await fixture.create();
  const { driver } = inst;

  try {
    // 1. open() + advertised capabilities + info()
    await driver.open();
    const caps = [...driver.capabilities];
    check("open/capabilities", caps.length > 0 && caps.every((c) => c in FEATURES && driver.has(c)),
      JSON.stringify(caps));
    const info = driver.info();
    check("open/info", info != null && typeof info === "object"
      && Object.values(info).every((v) => typeof v === "string"), JSON.stringify(info));

    const validKey = driver.keyIds[0];
    const invalidBatch = [validKey, "__nonexistent_key__"];
    const { min, max, rtMin, rtMax } = driver.definition.travel;
    const midAct = Number(((min + max) / 2).toFixed(2));
    const midRt = Number(Math.min(rtMax, Math.max(rtMin, 0.25)).toFixed(2));

    // 2. Applicable read methods succeed
    const readCatalog: { feature: Feature; op: string; call: (signal?: AbortSignal) => Promise<unknown> }[] = [
      { feature: "actuation", op: "getKeySettings", call: (s) => driver.getKeySettings(s) },
      { feature: "telemetry", op: "telemetry", call: (s) => driver.telemetry(s) },
      { feature: "rgb_effects", op: "getLighting", call: (s) => driver.getLighting(s) },
      { feature: "rgb_effects", op: "getKeyColors", call: (s) => driver.getKeyColors(undefined, s) },
      { feature: "rgb_effects", op: "getKeyColors(0)", call: (s) => driver.getKeyColors(0, s) },
      { feature: "rgb_side", op: "getSideLighting", call: (s) => driver.getSideLighting(s) },
      { feature: "profiles", op: "getProfiles", call: (s) => driver.getProfiles(s) },
      { feature: "remap", op: "getKeymap", call: (s) => driver.getKeymap(0, s) },
      { feature: "macros", op: "getMacros", call: (s) => driver.getMacros(s) },
      { feature: "advanced_keys", op: "getAdvancedKeys", call: (s) => driver.getAdvancedKeys(s) },
      { feature: "polling_rate", op: "getDeviceSettings", call: (s) => driver.getDeviceSettings(s) },
    ];

    for (const r of readCatalog) {
      if (driver.has(r.feature)) {
        applicableReads.push(r.op);
        const res = await r.call();
        if (r.op === "getKeySettings") {
          const map = res as Record<string, unknown>;
          check(`${r.op}/allKeys`, driver.keyIds.every((id) => id in map));
        } else {
          check(`${r.op}/succeeds`, res !== undefined && res !== null);
        }
      } else {
        unsupportedChecked.push(r.op);
        await rejects(`${r.op}/unsupported`, () => r.call(),
          (e) => e instanceof FeatureNotImplemented && e.feature === r.feature);
      }
    }

    // Also verify unsupported write operations throw FeatureNotImplemented
    const writeCatalog: { feature: Feature; op: string; call: () => Promise<unknown> }[] = [
      { feature: "deadzones", op: "setDeadzones", call: () => driver.setDeadzones([validKey], { top: 0.1 }) },
      { feature: "rgb_live", op: "rgbLiveSet", call: () => driver.rgbLiveSet({ [validKey]: [1, 2, 3] }) },
      { feature: "rgb_effects", op: "setLighting", call: () => driver.setLighting({ brightness: 2 }) },
      { feature: "rgb_side", op: "setSideLighting", call: () => driver.setSideLighting({ on: true }) },
      { feature: "profiles", op: "setActiveProfile", call: () => driver.setActiveProfile(0) },
      { feature: "remap", op: "setKeymap", call: () => driver.setKeymap(0, { [validKey]: 4 }) },
      { feature: "macros", op: "clearMacro", call: () => driver.clearMacro(0) },
      { feature: "advanced_keys", op: "clearAdvancedKey", call: () => driver.clearAdvancedKey(validKey) },
      { feature: "polling_rate", op: "setDeviceSettings", call: () => driver.setDeviceSettings({ osMode: "win" }) },
    ];
    for (const w of writeCatalog) {
      if (!driver.has(w.feature)) {
        unsupportedChecked.push(w.op);
        await rejects(`${w.op}/unsupported`, () => w.call(),
          (e) => e instanceof FeatureNotImplemented && e.feature === w.feature);
      }
    }

    // 3. Invalid key batches & non-finite inputs leave zero state mutations
    if (driver.has("actuation")) {
      const snap0 = inst.snapshot();
      const io0 = inst.ioCount();
      await rejects("setActuation/unknownKeyBatch", () => driver.setActuation(invalidBatch, midAct));
      await rejects("setActuation/NaN", () => driver.setActuation([validKey], Number.NaN));
      await rejects("setActuation/Infinity", () => driver.setActuation([validKey], Number.POSITIVE_INFINITY));
      await rejects("setActuation/-Infinity", () => driver.setActuation([validKey], Number.NEGATIVE_INFINITY));
      check("setActuation/invalidZeroMutation", inst.snapshot() === snap0);
      if (fixture.clientSideValidation) {
        check("setActuation/invalidZeroIO", inst.ioCount() === io0, `io delta=${inst.ioCount() - io0}`);
      }
    }

    if (driver.has("rapid_trigger")) {
      const snap0 = inst.snapshot();
      const io0 = inst.ioCount();
      await rejects("setRapidTrigger/unknownKeyBatch", () => driver.setRapidTrigger(invalidBatch, { enabled: true, press: midRt }));
      await rejects("setRapidTrigger/NaNPress", () => driver.setRapidTrigger([validKey], { enabled: true, press: Number.NaN }));
      await rejects("setRapidTrigger/InfinityRelease", () => driver.setRapidTrigger([validKey], { enabled: true, release: Number.POSITIVE_INFINITY }));
      check("setRapidTrigger/invalidZeroMutation", inst.snapshot() === snap0);
      if (fixture.clientSideValidation) {
        check("setRapidTrigger/invalidZeroIO", inst.ioCount() === io0, `io delta=${inst.ioCount() - io0}`);
      }
    }

    // 4. Documented finite range policy (reject vs clamp)
    const highAct = Number((max + 1.0).toFixed(2));
    const lowAct = min > 0.05 ? Number((min - 0.05).toFixed(3)) : -0.5;
    const highRt = Number((rtMax + 1.0).toFixed(2));
    const lowRt = Number((rtMin / 2).toFixed(4));

    if (fixture.finiteRangePolicy === "reject") {
      const snap0 = inst.snapshot();
      const io0 = inst.ioCount();
      await rejects("setActuation/finiteHighReject", () => driver.setActuation([validKey], highAct));
      await rejects("setActuation/finiteLowReject", () => driver.setActuation([validKey], lowAct));
      await rejects("setRapidTrigger/finiteHighReject", () => driver.setRapidTrigger([validKey], { enabled: true, press: highRt }));
      await rejects("setRapidTrigger/finiteLowReject", () => driver.setRapidTrigger([validKey], { enabled: true, release: lowRt }));
      check("finiteRangeReject/zeroMutation", inst.snapshot() === snap0);
      if (fixture.clientSideValidation) {
        check("finiteRangeReject/zeroIO", inst.ioCount() === io0, `io delta=${inst.ioCount() - io0}`);
      }
    } else {
      // Clamping policy (Epomaker): out-of-range finite values clamp cleanly into device bounds.
      await driver.setActuation([validKey], highAct);
      const afterHigh = (await driver.getKeySettings())[validKey];
      check("setActuation/finiteHighClamps", afterHigh.actuation <= max && afterHigh.actuation >= min,
        `got ${afterHigh.actuation} mm`);
      await driver.setActuation([validKey], lowAct);
      const afterLow = (await driver.getKeySettings())[validKey];
      check("setActuation/finiteLowClamps", afterLow.actuation >= min && afterLow.actuation <= max,
        `got ${afterLow.actuation} mm`);
      await driver.setRapidTrigger([validKey], { enabled: true, press: highRt, release: lowRt });
      const afterRt = (await driver.getKeySettings())[validKey];
      check("setRapidTrigger/finiteClamps", afterRt.rt && afterRt.rtPress <= rtMax && afterRt.rtRelease >= rtMin,
        JSON.stringify(afterRt));
    }

    // 5. Valid write round-trip
    await driver.setActuation([validKey], midAct);
    await driver.setRapidTrigger([validKey], { enabled: true, press: midRt, release: midRt });
    const afterValid = (await driver.getKeySettings())[validKey];
    check("writeRoundTrip/actuationAndRT",
      Math.abs(afterValid.actuation - midAct) < 0.015 && afterValid.rt === true,
      JSON.stringify(afterValid));

    // 6. Cancellable reads: pre-aborted AbortSignal rejects with AbortError and performs zero I/O
    const pre = new AbortController();
    pre.abort();
    const ioBeforeAbort = inst.ioCount();
    for (const r of readCatalog) {
      if (!driver.has(r.feature)) continue;
      await rejects(`${r.op}/preAborted`, () => r.call(pre.signal), isAbortError);
    }
    check("preAbortedReads/zeroIO", inst.ioCount() === ioBeforeAbort,
      `io delta=${inst.ioCount() - ioBeforeAbort}`);

    // 7. Repeated close() is idempotent
    await driver.close();
    await driver.close();
    check("close/idempotent", true);
  } finally {
    inst.cleanup?.();
  }

  return { name: fixture.name, finiteRangePolicy: fixture.finiteRangePolicy, applicableReads, unsupportedChecked, passed, failed };
}

// ---- Fixture 1: AULA --------------------------------------------------------

function aulaReply(cmd: number, payload: number[] | Uint8Array): Uint8Array {
  const out = new Uint8Array(64);
  const len = payload.length;
  out[0] = 0x5c;
  out[1] = len;
  out[2] = (cmd | 0x80) & 0xff;
  for (let i = 0; i < len; i++) out[4 + i] = payload[i];
  out[3] = (0x35 + 0x5c + len + out[2] + (len > 0 ? out[3 + len] : 0)) & 0xff;
  return out;
}

const aulaFixture: ConformanceFixture = {
  name: "AulaDriver",
  finiteRangePolicy: "reject",
  clientSideValidation: true,
  async create() {
    let sends = 0;
    const listeners = new Set<(d: Uint8Array) => void>();
    const rows = Array.from({ length: 6 }, () => new Array<number>(21).fill(0));
    const fields = new Map<number, Map<number, number>>();
    let idx = 0;
    for (const k of aulaDef.layout.flat()) {
      const code = k.code as number;
      rows[Math.floor(idx / 21)][idx % 21] = code;
      idx++;
      fields.set(code, new Map([
        [FIELD.mode, (TOUCH.global << 4) | ADV.none],
        [FIELD.actuation, 2000],
        [FIELD.rtPress, 300],
        [FIELD.rtRelease, 300],
        [FIELD.deadPress, 100],
        [FIELD.deadRelease, 100],
        [FIELD.switchIndex, 0],
        [FIELD.layer0, code],
      ]));
    }
    const lighting = new Uint8Array(44);
    for (let i = 0; i < 7; i++) lighting[5 + i * 4 + 3] = 0xff;
    lighting[37] = 1; lighting[38] = 3; lighting[39] = 1; lighting[40] = 2; lighting[41] = 5;

    const transport: ReportTransport = {
      onReport(l) { listeners.add(l); return () => { listeners.delete(l); }; },
      async close() { listeners.clear(); },
      async send(req) {
        sends++;
        const cmd = req[2], pl = req.subarray(4);
        const emit = (rs: Uint8Array[]) => queueMicrotask(() => {
          for (const r of rs) for (const l of [...listeners]) l(r);
        });
        if (cmd === AULA_CMD.sync) {
          const p = new Uint8Array(55);
          p[7] = 1;
          p.set(new TextEncoder().encode("V1.0.2"), 26);
          return emit([aulaReply(AULA_CMD.sync, p)]);
        }
        if (cmd === AULA_CMD.generic) {
          const order = pl[0];
          if (order === ORDER.name) {
            const p = new Uint8Array(34); p[1] = order; p.set(new TextEncoder().encode("WIN68HE"), 2);
            return emit([aulaReply(AULA_CMD.generic, p)]);
          }
          if (order === ORDER.protocolVersion) return emit([aulaReply(AULA_CMD.generic, [0, order, 0x02, 0x01])]);
          if (order === ORDER.precision) return emit([aulaReply(AULA_CMD.generic, [0, order, 10, 100, 0, 3400 & 0xff, 3400 >> 8])]);
          if (order === ORDER.switchList) return emit([aulaReply(AULA_CMD.generic, [0, order, 0, 11, 0, 0])]);
          if (order === ORDER.profile) return emit([aulaReply(AULA_CMD.generic, [0, order, 0])]);
          if (order === ORDER.profileName) {
            const p = new Uint8Array(55); p[1] = order; p[2] = pl[1]; p[3] = pl[2]; p[4] = 50;
            return emit([aulaReply(AULA_CMD.generic, p)]);
          }
          if (order === ORDER.polling) return emit([aulaReply(AULA_CMD.generic, [0, order, 3])]);
          if (order === ORDER.isMac || order === ORDER.winLock) return emit([aulaReply(AULA_CMD.generic, [0, order, 0])]);
        }
        if (cmd === AULA_CMD.defkey) {
          const p = new Uint8Array(45);
          p[1] = pl[1]; for (let i = 0; i < 21; i++) p[2 + i] = rows[pl[1]]?.[i] ?? 0;
          p[23] = pl[2]; for (let i = 0; i < 21; i++) p[24 + i] = rows[pl[2]]?.[i] ?? 0;
          return emit([aulaReply(AULA_CMD.defkey, p)]);
        }
        if (cmd === AULA_CMD.key) {
          const op = pl[0], resp = new Uint8Array(57); resp[0] = op;
          for (let i = 0; i < 14; i++) {
            const off = 1 + i * 4, k = pl[off], f = pl[off + 1], v = pl[off + 2] | (pl[off + 3] << 8);
            if (op === 0) {
              if (k === 0xff || k === 0) break;
              const cur = fields.get(k)?.get(f) ?? 0;
              resp[off] = k; resp[off + 1] = f; resp[off + 2] = cur & 0xff; resp[off + 3] = cur >> 8;
            } else {
              if (k === 0) break;
              fields.get(k)?.set(f, v);
              resp[off] = k; resp[off + 1] = f; resp[off + 2] = v & 0xff; resp[off + 3] = v >> 8;
            }
          }
          return emit([aulaReply(AULA_CMD.key, resp)]);
        }
        if (cmd === AULA_CMD.telemetry) {
          const full = new Uint8Array(192);
          full[0] = 0x5c; full[1] = 128; full[2] = AULA_CMD.telemetry | 0x80; full[5] = pl[0];
          return emit([full.slice(0, 64), full.slice(64, 128), full.slice(128, 192)]);
        }
        if (cmd === AULA_CMD.prgb) return emit([aulaReply(AULA_CMD.prgb, lighting)]);
        if (cmd === AULA_CMD.keyColors) {
          const resp = new Uint8Array(57);
          resp[0] = pl[0];
          for (let i = 0; i < 14; i++) {
            const off = 1 + i * 4, k = pl[off];
            if (k === 0 || k === 0xff) break;
            resp[off] = k;
          }
          return emit([aulaReply(AULA_CMD.keyColors, resp)]);
        }
      },
    };
    const driver = new AulaDriver(aulaDef, transport, aulaCore, { replyTimeoutMs: 100, ackTimeoutMs: 50, drainTimeoutMs: 50 });
    return {
      driver,
      ioCount: () => sends,
      snapshot: () => JSON.stringify([...fields.entries()].map(([k, m]) => [k, [...m.entries()]])),
    };
  },
};

// ---- Fixture 2: Epomaker (sideLight disabled to exercise unsupported rgb_side) ----

const epomakerFixture: ConformanceFixture = {
  name: "EpomakerDriver",
  finiteRangePolicy: "clamp",
  clientSideValidation: true,
  async create() {
    let sends = 0;
    const act = new Uint8Array(256);
    const rel = new Uint8Array(256);
    const rtp = new Uint8Array(256);
    const rtr = new Uint8Array(256);
    const top = new Uint8Array(128).fill(10);
    const bot = new Uint8Array(256);
    const sw = new Uint8Array(128);
    const mode = new Uint8Array(128).fill(0x80);
    const socd = new Uint8Array(128);
    const dksT = new Uint8Array(256);
    const dksS = new Uint8Array(512);
    const mt = new Uint8Array(128).fill(20);
    const live = new Uint8Array(256);
    const layers = Array.from({ length: 4 }, () => new Uint8Array(8 * 64));
    const fnLayers = [Array.from({ length: 4 }, () => new Uint8Array(8 * 64)), Array.from({ length: 4 }, () => new Uint8Array(8 * 64))];
    const macros = Array.from({ length: 15 }, () => new Uint8Array(256));
    for (let s = 0; s < 128; s++) { act[s * 2] = 110; rel[s * 2] = 110; rtp[s * 2] = 20; rtr[s * 2] = 20; }
    for (const k of epomakerDef.layout.flat()) {
      layers[0][(k.slot as number) * 4 + 2] = typeof k.code === "number" ? k.code & 0xff : 0;
    }
    let last = new Uint8Array(64);
    const transport: FeatureReportTransport = {
      async sendFeature(report) {
        sends++;
        const cmd = report[0], reply = new Uint8Array(64);
        reply[0] = cmd;
        if (cmd === 0x8f) reply.set([0x8f, 0x77, 0x0e, 0, 0, 0, 0, 4, 4, 0, 0, 1]);
        else if (cmd === 0xe6) reply.set([0xe6, 0xaa, 0, 0]);
        else if (cmd === 0x80) reply.set([0x80, 1, 2]);
        else if (cmd === 0x82) reply.set([0x82, 95]);
        else if (cmd === 0x83) reply[2] = 0;
        else if (cmd === 0x84) reply[1] = 0;
        else if (cmd === 0x86) reply[1] = 3;
        else if (cmd === 0x89) reply.set([0x89, OS_MODE.win, 0, 1, 1, 0]);
        else if (cmd === 0x97) reply[1] = 0;
        else if (cmd === 0x87) reply.set([0x87, KEY_LIGHT_MODE.alwaysOn, 2, 4, 7, 255, 0, 0]);
        else if (cmd === 0x88) reply.set([0x88, SIDE_LIGHT_MODE.wave, 2, 4, 8, 255, 0, 0]);
        else if (cmd === 0x91) reply.set([0x91]);
        else if (cmd === 0x8a) reply.set(layers[report[4]].subarray(report[3] * 64, (report[3] + 1) * 64));
        else if (cmd === 0x90) reply.set(fnLayers[report[1]][report[2]].subarray(report[4] * 64, (report[4] + 1) * 64));
        else if (cmd === 0x8b) {
          const slot = report[1] * 2 + (report[2] >= 4 ? 1 : 0);
          const page = report[2] & 3;
          if (slot < macros.length) reply.set(macros[slot].subarray(page * 64, (page + 1) * 64));
        } else if (cmd === 0xe5) {
          const page = report[3];
          const src = {
            [SUBOP.actuation]: act, [SUBOP.release]: rel, [SUBOP.rtPress]: rtp, [SUBOP.rtRelease]: rtr,
            [SUBOP.topDeadzone]: top, [SUBOP.bottomDeadzone]: bot, [SUBOP.switchType]: sw,
            [SUBOP.keyMode]: mode, [SUBOP.socdPartner]: socd, [SUBOP.dksStartTravel]: dksT,
            [SUBOP.dksBulkModes]: dksS, [SUBOP.mtHoldTime]: mt, [SUBOP.liveTravel]: live,
          }[report[1]];
          if (src) reply.set(src.subarray(page * 64, (page + 1) * 64));
        } else if (cmd === 0x65) {
          const sub = report[1], slot = report[3];
          if (sub === SUBOP.actuation) act.set(report.subarray(8, 10), slot * 2);
          else if (sub === SUBOP.release) rel.set(report.subarray(8, 10), slot * 2);
          else if (sub === SUBOP.rtPress) rtp.set(report.subarray(8, 10), slot * 2);
          else if (sub === SUBOP.rtRelease) rtr.set(report.subarray(8, 10), slot * 2);
          else if (sub === SUBOP.keyMode) mode[slot] = report[8];
        }
        last = reply;
      },
      async receiveFeature() { return last.slice(); },
      async close() {},
    };
    const noSideDef: KeyboardDefinition = { ...epomakerDef, driverOptions: { ...epomakerDef.driverOptions, sideLight: false } };
    const driver = new EpomakerDriver(noSideDef, transport, epomakerCore, {
      sendDelayMs: 0, readDelayMs: 0, telemetrySendDelayMs: 0, telemetryReadDelayMs: 0,
      vendorSleepMs: 0, flashCommitMs: 0, livePacketDelayMs: 0,
    });
    return {
      driver,
      ioCount: () => sends,
      snapshot: () => JSON.stringify([Array.from(act), Array.from(rel), Array.from(rtp), Array.from(rtr), Array.from(mode)]),
    };
  },
};

// ---- Fixture 3: SayoDevice --------------------------------------------------

function sayoChecksum(reportId: number, payload: Uint8Array): number {
  let sum = (reportId & 0xff) | ((payload[0] & 0xff) << 8);
  for (let i = 3; i < payload.length; i += 2) {
    sum = (sum + (payload[i] | ((i + 1 < payload.length ? payload[i + 1] : 0) << 8))) & 0xffff;
  }
  return sum;
}

function sayoReply(cmd: number, index: number, payload: number[], status = 0): Uint8Array {
  const out = new Uint8Array(SAYO_REPORT_SIZE);
  const subLen = 4 + payload.length;
  out[0] = 0x12; out[3] = subLen & 0xff; out[4] = ((subLen >> 8) & 0x03) | ((status & 0x3f) << 2); out[5] = cmd; out[6] = index;
  for (let i = 0; i < payload.length; i++) out[7 + i] = payload[i];
  const cs = sayoChecksum(SAYO_REPORT_ID, out);
  out[1] = cs & 0xff; out[2] = cs >> 8;
  return out;
}

const sayoFixture: ConformanceFixture = {
  name: "SayoDeviceDriver",
  finiteRangePolicy: "reject",
  clientSideValidation: true,
  async create() {
    let sends = 0;
    const listeners = new Set<(d: Uint8Array) => void>();
    const keys = [0, 1, 2].map(() => {
      const b = new Uint8Array(24);
      b[8] = 80; b[9] = 2; // rtMode=2
      b[12] = 600 & 0xff; b[13] = 600 >> 8;
      b[14] = 450 & 0xff; b[15] = 450 >> 8;
      b[20] = 100; b[22] = 200;
      return b;
    });
    const transport: ReportTransport = {
      onReport(l) { listeners.add(l); return () => { listeners.delete(l); }; },
      async close() { listeners.clear(); },
      async send(req) {
        sends++;
        const subLen = req[3] | ((req[4] & 0x03) << 8), cmd = req[5], index = req[6];
        let rep: Uint8Array | null = null;
        if (cmd === 0x00) rep = sayoReply(0x00, 0, [4, 0, 0x0c, 0x09, 0, 0, 0, 0x55, 0, 0, 0x10, 0x06, 0x01, 0x02, 0x0d, 0x15, 0x1c]);
        else if (cmd === 0x01) rep = sayoReply(0x01, 0, new Array<number>(48).fill(0), 3);
        else if (cmd === 0x02) rep = sayoReply(0x02, 0, new Array<number>(44).fill(0));
        else if (cmd === 0x0d) rep = sayoReply(0x0d, 0, []);
        else if (cmd === 0x15) rep = sayoReply(0x15, 1, [100, 0, 200, 0, 0, 0]);
        else if (cmd === 0x1c) {
          if (subLen === 28) keys[index] = req.slice(7, 31);
          rep = sayoReply(0x1c, index, [...keys[index]]);
        }
        if (rep) queueMicrotask(() => { for (const l of [...listeners]) l(rep!); });
      },
    };
    const driver = new SayoDeviceDriver(sayoDef, transport, sayoCore);
    return {
      driver,
      ioCount: () => sends,
      snapshot: () => JSON.stringify(keys.map((k) => [...k])),
    };
  },
};

// ---- Fixture 4: DemoDriver --------------------------------------------------

const demoFixture: ConformanceFixture = {
  name: "DemoDriver",
  finiteRangePolicy: "reject",
  clientSideValidation: true,
  async create() {
    const driver = new DemoDriver(aulaDef);
    // Track settings snapshot via getKeySettings without mutating DemoDriver internals.
    let lastSnap = JSON.stringify(await driver.getKeySettings());
    const refreshSnap = () => {
      // DemoDriver holds state synchronously in memory; inspect private settings via JSON snapshot.
      lastSnap = JSON.stringify((driver as unknown as { settings: unknown }).settings);
      return lastSnap;
    };
    return {
      driver,
      ioCount: () => 0,
      snapshot: refreshSnap,
    };
  },
};

// ---- Fixture 5: LocalServerDriver -------------------------------------------

const localServerFixture: ConformanceFixture = {
  name: "LocalServerDriver",
  finiteRangePolicy: "reject",
  clientSideValidation: false, // validated server-side per server.py
  async create() {
    const origFetch = globalThis.fetch;
    const BASE = "http://127.0.0.1:8765/api/";
    const caps = new Set<Feature>([
      "actuation", "rapid_trigger", "continuous_rt", "deadzones", "telemetry",
      "rgb_live", "rgb_effects", "profiles", "remap", "advanced_keys", "polling_rate", "os_mode",
    ]);
    const state: Record<string, { actuation: number; rt: boolean; rt_press: number; rt_release: number }> = Object.fromEntries(
      aulaDef.layout.flat().map((k) => [k.id, { actuation: 2.0, rt: false, rt_press: 0.3, rt_release: 0.3 }]),
    );
    let requests = 0;

    const json = (data: unknown, status = 200) => new Response(JSON.stringify(data), { status });
    const needCap = (f: Feature) => (!caps.has(f) ? json({ feature: f, error: `${f} unsupported` }, 501) : null);

    globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      if (init?.signal?.aborted) throw new DOMException("Aborted", "AbortError");
      requests++;
      const path = String(input).slice(BASE.length);
      const method = init?.method ?? "GET";
      const body = init?.body ? JSON.parse(String(init.body)) : {};

      if (path === "connect") return json({ connected: true, capabilities: [...caps], switch_ids: [11], info: { model: "WIN68HE" } });
      if (path === "disconnect") return json({ connected: false });
      if (path === "keys") return json(state);
      if (path === "keys/actuation") {
        const keys: string[] = body.keys ?? [];
        const mm = Number(body.mm);
        if (!keys.length || keys.some((k) => !(k in state))) return json({ error: "bad keys" }, 400);
        if (!Number.isFinite(mm) || mm < aulaDef.travel.min || mm > aulaDef.travel.max) return json({ error: "mm out of range" }, 400);
        for (const k of keys) state[k].actuation = mm;
        return json({ ok: true });
      }
      if (path === "keys/rapid-trigger") {
        const keys: string[] = body.keys ?? [];
        if (!keys.length || keys.some((k) => !(k in state))) return json({ error: "bad keys" }, 400);
        for (const field of ["press", "release"] as const) {
          if (body[field] != null) {
            const v = Number(body[field]);
            if (!Number.isFinite(v) || v < aulaDef.travel.rtMin || v > aulaDef.travel.rtMax) return json({ error: "rt out of range" }, 400);
          }
        }
        for (const k of keys) {
          state[k].rt = Boolean(body.enabled);
          if (body.press != null) state[k].rt_press = Number(body.press);
          if (body.release != null) state[k].rt_release = Number(body.release);
        }
        return json({ ok: true });
      }
      if (path === "telemetry") return json(Object.fromEntries(Object.keys(state).map((k) => [k, 0])));
      if (path === "lighting") {
        return json({
          settings: { on: true, effect: 0, brightness: 3, speed: 2, direction: false, sleep_minutes: 5, static_color: 0, effect_color: 0, colors: [[255, 0, 0]], super_response: false },
          effects: ["Static", "Custom (per-key)"],
          sleep_options: [0, 5],
        });
      }
      if (path.startsWith("key-colors")) return json(Object.fromEntries(Object.keys(state).map((k) => [k, [0, 0, 0]])));
      if (path === "side-lighting") return needCap("rgb_side") ?? json({});
      if (path === "profiles") return json({ active: 0, names: Array.from({ length: AULA_PROFILES }, () => "") });
      if (path.startsWith("keymap")) return json(Object.fromEntries(Object.keys(state).map((k) => [k, 4])));
      if (path === "macros" || path === "macros/clear") return needCap("macros") ?? json({});
      if (path === "advanced-keys") return json([]);
      if (path === "device") return json({ polling_rate: 1000, polling_rates: [1000], os_mode: "win", win_lock: false });
      return json({ ok: true });
    }) as typeof fetch;

    const driver = new LocalServerDriver(aulaDef, "aula:0", BASE);
    return {
      driver,
      ioCount: () => requests,
      snapshot: () => JSON.stringify(state),
      cleanup: () => { globalThis.fetch = origFetch; },
    };
  },
};

// ---- Execute all 5 fixtures -------------------------------------------------

const fixtures: ConformanceFixture[] = [
  aulaFixture,
  epomakerFixture,
  sayoFixture,
  demoFixture,
  localServerFixture,
];

let totalPass = 0;
const allFails: string[] = [];

for (const fx of fixtures) {
  const res = await runDriverConformanceSuite(fx);
  totalPass += res.passed;
  allFails.push(...res.failed);
  console.log(
    `  ${res.name.padEnd(18)} policy=${res.finiteRangePolicy.padEnd(6)} `
    + `reads=${res.applicableReads.length} unsupported=${res.unsupportedChecked.length} `
    + `-> ${res.passed} passed, ${res.failed.length} failed`,
  );
}

console.log(`driver conformance: ${totalPass} passed, ${allFails.length} failed`);
if (allFails.length) {
  for (const f of allFails) console.error("  FAIL", f);
  process.exit(1);
}
