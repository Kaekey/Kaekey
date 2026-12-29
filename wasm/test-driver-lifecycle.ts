// Unit tests for driver lifecycle, read-only capabilities, HID matching & failed-open cleanup,
// typed wired vs wireless transport status, and host-injected Combo Burst persistence.
// Runs purely in Node with zero browser globals (localStorage trap installed during storage checks).
//   npm run test:lifecycle

import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { AulaCore, CMD as AULA_CMD, ORDER } from "../src/lib/core/aula-core.ts";
import { EpomakerCore } from "../src/lib/core/epomaker-core.ts";
import { SAYO_REPORT_ID, SayoDeviceCore } from "../src/lib/core/sayodevice-core.ts";
import { AulaDriver } from "../src/lib/drivers/aula.ts";
import { isAbortError, type KeyValueStorage } from "../src/lib/drivers/base.ts";
import { DemoDriver } from "../src/lib/drivers/demo.ts";
import { EpomakerDriver } from "../src/lib/drivers/epomaker.ts";
import * as hidDevices from "../src/lib/drivers/hid-devices.ts";
import { LocalServerDriver } from "../src/lib/drivers/local-server.ts";
import { SayoDeviceDriver } from "../src/lib/drivers/sayodevice.ts";
import { EpomakerDongleTransport } from "../src/lib/transport/epomaker-dongle.ts";
import type { HidBackend, HidDeviceRef, OpenableFeatureTransport } from "../src/lib/transport/hid-backend.ts";
import { isWirelessFeatureTransport, type FeatureReportTransport, type ReportTransport, type WirelessFeatureTransport, type WirelessTransportStatus } from "../src/lib/transport/types.ts";
import type { KeyboardDefinition } from "../src/lib/types.ts";
import { aulaReply, sayoReply } from "./test-frame-helpers.ts";

const here = dirname(fileURLToPath(import.meta.url));
const aulaDef: KeyboardDefinition = JSON.parse(readFileSync(join(here, "../public/keyboards/aula-win68-he-max.json"), "utf8"));
const epomakerDef: KeyboardDefinition = JSON.parse(readFileSync(join(here, "../public/keyboards/epomaker-g84-he-jis.json"), "utf8"));
const sayoDef: KeyboardDefinition = JSON.parse(readFileSync(join(here, "../public/keyboards/sayodevice-o3c.json"), "utf8"));
const allDefs = [aulaDef, epomakerDef, sayoDef];

const aulaCore = await AulaCore.load(readFileSync(join(here, "../public/wasm/aula_core.wasm")));
const epomakerCore = await EpomakerCore.load(readFileSync(join(here, "../public/wasm/epomaker_core.wasm")));
const sayoCore = await SayoDeviceCore.load(readFileSync(join(here, "../public/wasm/sayodevice_core.wasm")));
const testCores: hidDevices.HidCoreLoaders = {
  aula: async () => aulaCore,
  epomaker: async () => epomakerCore,
  sayodevice: async () => sayoCore,
};

let pass = 0;
const fails: string[] = [];
function check(name: string, ok: boolean, detail = "") {
  if (ok) pass++;
  else fails.push(`${name}${detail ? `: ${detail}` : ""}`);
}
async function rejects(name: string, fn: () => Promise<unknown>, pred?: (e: unknown) => boolean) {
  try {
    await fn();
    fails.push(`${name}: expected rejection, succeeded`);
  } catch (e) {
    if (pred && !pred(e)) {
      fails.push(`${name}: unexpected error ${e instanceof Error ? `${e.name}: ${e.message}` : String(e)}`);
    } else {
      pass++;
    }
  }
}

function makeMinimalEpomakerTransport(opts: { failOnCmd?: number; failClose?: boolean } = {}) {
  const sent: Uint8Array[] = [];
  let opened = false;
  let closed = false;
  let last = new Uint8Array(64);
  const layers = Array.from({ length: 4 }, () => new Uint8Array(8 * 64));
  const keyMode = new Uint8Array(128);
  for (const k of epomakerDef.layout.flat()) {
    layers[0][(k.slot as number) * 4 + 2] = typeof k.code === "number" ? k.code & 0xff : 0;
  }
  const transport: OpenableFeatureTransport & { readonly sent: Uint8Array[]; readonly opened: boolean; readonly closed: boolean } = {
    get sent() { return sent; },
    get opened() { return opened; },
    get closed() { return closed; },
    async open() { opened = true; },
    async close() {
      closed = true;
      if (opts.failClose) throw new Error("close failure");
    },
    async sendFeature(report) {
      sent.push(report.slice());
      const cmd = report[0];
      if (opts.failOnCmd === cmd) throw new Error(`command 0x${cmd.toString(16)} failed`);
      const reply = new Uint8Array(64);
      reply[0] = cmd;
      if (cmd === 0x8f) reply.set([0x8f, 0x77, 0x0e, 0, 0, 0, 0, 4, 4, 0, 0, 1]);
      else if (cmd === 0xe6) reply.set([0xe6, 0xaa, 0, 0]);
      else if (cmd === 0x80) reply.set([0x80, 1, 2]);
      else if (cmd === 0x82) reply.set([0x82, 92]);
      else if (cmd === 0x84) reply[1] = 0;
      else if (cmd === 0x8a) reply.set(layers[report[4]].subarray(report[3] * 64, (report[3] + 1) * 64));
      else if (cmd === 0x0a) layers[report[6]].set(report.subarray(8, 12), report[2] * 4);
      else if (cmd === 0xe5 && report[1] === 12) reply.set(keyMode.subarray(report[3] * 64, (report[3] + 1) * 64));
      else if (cmd === 0x65 && report[1] === 12) keyMode[report[3]] = report[8];
      last = reply;
    },
    async receiveFeature() { return last.slice(); },
  };
  return transport;
}

// ---- 1. Read-only capabilities + dynamic discovery during open() ------------

{
  // 1a. Runtime immutability across all 5 drivers
  const noopReport: ReportTransport = { async send() {}, onReport: () => () => {}, async close() {} };
  const instances = [
    new AulaDriver(aulaDef, noopReport, aulaCore),
    new EpomakerDriver(epomakerDef, makeMinimalEpomakerTransport(), epomakerCore),
    new SayoDeviceDriver(sayoDef, noopReport, sayoCore),
    new DemoDriver(aulaDef),
    new LocalServerDriver(aulaDef, "aula:0", "http://127.0.0.1:8765/api/"),
  ];
  for (const d of instances) {
    const capsObj = d.capabilities as unknown as Record<string, unknown>;
    check(`1a. ${d.constructor.name}.capabilities is frozen and has no mutators`,
      Object.isFrozen(d.capabilities)
      && typeof capsObj.add === "undefined"
      && typeof capsObj.delete === "undefined"
      && typeof capsObj.clear === "undefined");
  }

  // 1b. AulaDriver retains protocol-1.0.0 discovery during open() on the same read-only reference
  const aulaListeners = new Set<(d: Uint8Array) => void>();
  const rows = Array.from({ length: 6 }, () => new Array<number>(21).fill(0));
  let idx = 0;
  for (const k of aulaDef.layout.flat()) { rows[Math.floor(idx / 21)][idx % 21] = k.code as number; idx++; }
  const aulaOldTransport: ReportTransport = {
    onReport(l) { aulaListeners.add(l); return () => { aulaListeners.delete(l); }; },
    async close() { aulaListeners.clear(); },
    async send(req) {
      const cmd = req[2], pl = req.subarray(4);
      let rep: Uint8Array | null = null;
      if (cmd === AULA_CMD.sync) { const p = new Uint8Array(55); p[7] = 1; rep = aulaReply(cmd, p); }
      else if (cmd === AULA_CMD.generic && pl[0] === ORDER.name) { const p = new Uint8Array(34); p[1] = ORDER.name; rep = aulaReply(cmd, p); }
      else if (cmd === AULA_CMD.generic && pl[0] === ORDER.protocolVersion) rep = aulaReply(cmd, [0, ORDER.protocolVersion, 0x00, 0x01]);
      else if (cmd === AULA_CMD.generic && pl[0] === ORDER.precision) rep = aulaReply(cmd, [0, ORDER.precision, 10, 100, 0, 3400 & 0xff, 3400 >> 8]);
      else if (cmd === AULA_CMD.defkey) {
        const p = new Uint8Array(45);
        p[1] = pl[1]; for (let i = 0; i < 21; i++) p[2 + i] = rows[pl[1]]?.[i] ?? 0;
        p[23] = pl[2]; for (let i = 0; i < 21; i++) p[24 + i] = rows[pl[2]]?.[i] ?? 0;
        rep = aulaReply(cmd, p);
      }
      if (rep) queueMicrotask(() => { for (const l of [...aulaListeners]) l(rep!); });
    },
  };
  const aulaOld = new AulaDriver(aulaDef, aulaOldTransport, aulaCore);
  const aulaCapsRef = aulaOld.capabilities;
  check("1b1. AulaDriver advertises deadzones before open()", aulaCapsRef.has("deadzones"));
  await aulaOld.open();
  check("1b2. AulaDriver open() updates same read-only capabilities view (protocol 1.0.0 removes deadzones)",
    aulaOld.capabilities === aulaCapsRef && !aulaCapsRef.has("deadzones"));

  // 1c. SayoDeviceDriver retains 0x15 discovery during open()
  const sayoListeners = new Set<(d: Uint8Array) => void>();
  const sayoNoTelTransport: ReportTransport = {
    onReport(l) { sayoListeners.add(l); return () => { sayoListeners.delete(l); }; },
    async close() { sayoListeners.clear(); },
    async send(req) {
      const cmd = req[5];
      let rep: Uint8Array | null = null;
      if (cmd === 0x00) rep = sayoReply(0x00, 0, [4, 0, 0x0c, 0x09, 0, 0, 0, 0x55, 0, 0, 0x10, 0x06, 0x01, 0x02, 0x0d, 0x1c]);
      else if (cmd === 0x01) rep = sayoReply(0x01, 0, new Array<number>(48).fill(0), 3);
      else if (cmd === 0x02) rep = sayoReply(0x02, 0, new Array<number>(44).fill(0));
      if (rep) queueMicrotask(() => { for (const l of [...sayoListeners]) l(rep!); });
    },
  };
  const sayoNoTel = new SayoDeviceDriver(sayoDef, sayoNoTelTransport, sayoCore);
  const sayoCapsRef = sayoNoTel.capabilities;
  await sayoNoTel.open();
  check("1c. SayoDeviceDriver open() removes telemetry on same read-only capabilities view",
    sayoNoTel.capabilities === sayoCapsRef && !sayoCapsRef.has("telemetry"));

  // 1d. LocalServerDriver populates same read-only capabilities view during open()
  const origFetch = globalThis.fetch;
  try {
    globalThis.fetch = (async () => new Response(JSON.stringify({
      connected: true, capabilities: ["actuation", "rapid_trigger"], info: { model: "WIN68HE" },
    }), { status: 200 })) as typeof fetch;
    const ls = new LocalServerDriver(aulaDef, "aula:0", "http://127.0.0.1:8765/api/");
    const lsCapsRef = ls.capabilities;
    check("1d1. LocalServerDriver starts with empty capabilities", lsCapsRef.size === 0);
    await ls.open();
    check("1d2. LocalServerDriver open() populates same read-only capabilities view",
      ls.capabilities === lsCapsRef && lsCapsRef.size === 2 && lsCapsRef.has("actuation"));
  } finally {
    globalThis.fetch = origFetch;
  }
}

// ---- 2. HID matching, filters, request/available, and failed-open cleanup ---

{
  const aulaUsb = aulaDef.usb![0];
  const epoWiredUsb = epomakerDef.usb!.find((u) => !u.dongle)!;
  const epoDongleUsb = epomakerDef.usb!.find((u) => u.dongle)!;
  const sayoUsb = sayoDef.usb![0];

  const aulaDev: HidDeviceRef = {
    vendorId: aulaUsb.vid, productId: aulaUsb.pid, productName: "AULA WIN68HE",
    collections: [{ usagePage: aulaUsb.usagePage!, usage: 1 }],
  };
  const aulaWrongIface: HidDeviceRef = {
    vendorId: aulaUsb.vid, productId: aulaUsb.pid, productName: "AULA Keyboard",
    collections: [{ usagePage: 0x0001, usage: 0x0006 }],
  };
  const epoWiredDev: HidDeviceRef = {
    vendorId: epoWiredUsb.vid, productId: epoWiredUsb.pid, productName: "Epomaker G84 HE",
    collections: [{ usagePage: epoWiredUsb.usagePage ?? 0xffff, usage: epoWiredUsb.usage ?? 0x0002 }],
  };
  const epoDongleDev: HidDeviceRef = {
    vendorId: epoDongleUsb.vid, productId: epoDongleUsb.pid, productName: "2.4G Receiver",
    collections: [{ usagePage: epoDongleUsb.usagePage ?? 0xffff, usage: epoDongleUsb.usage ?? 0x0002 }],
  };
  const sayoDev: HidDeviceRef = {
    vendorId: sayoUsb.vid, productId: sayoUsb.pid, productName: "SayoDevice O3C",
    collections: [{ usagePage: 0xff12, usage: 0x0002 }],
  };
  const unknownDev: HidDeviceRef = {
    vendorId: 0x1234, productId: 0x5678, productName: "Unknown Board",
    collections: [{ usagePage: 0xffa0, usage: 1 }],
  };

  check("2a. match() finds definition & usb entry per family",
    hidDevices.match(hidDevices.AULA, aulaDev, allDefs)?.def.id === aulaDef.id
    && hidDevices.match(hidDevices.EPOMAKER, epoDongleDev, allDefs)?.usb.dongle !== undefined
    && hidDevices.match(hidDevices.AULA, unknownDev, allDefs) === null);

  check("2b. deviceLabel() includes family wireless/wired note",
    hidDevices.deviceLabel(hidDevices.EPOMAKER, epoWiredDev, allDefs) === "Epomaker G84 HE · USB"
    && hidDevices.deviceLabel(hidDevices.EPOMAKER, epoDongleDev, allDefs) === "2.4G Receiver · 2.4 GHz dongle");

  const epoFilters = hidDevices.filters(hidDevices.EPOMAKER, allDefs);
  check("2c. filters() includes usagePage and usage for Epomaker",
    epoFilters.length >= 2 && epoFilters.every((f) => f.usagePage != null && f.usage === 0x0002));

  // available() filters out non-config interfaces and unknown devices
  const makeBackend = (opts: {
    needsPicker?: boolean;
    availableDevices?: HidDeviceRef[];
    requestDevices?: HidDeviceRef[];
    openReports?: HidBackend["openReports"];
    featureTransport?: HidBackend["featureTransport"];
  } = {}): HidBackend => ({
    id: "mock",
    needsPicker: opts.needsPicker ?? true,
    supported: () => true,
    async available() { return opts.availableDevices ?? []; },
    async request() { return opts.requestDevices ?? []; },
    openReports: opts.openReports ?? (async () => ({ async send() {}, onReport: () => () => {}, async close() {} })),
    featureTransport: opts.featureTransport ?? (() => makeMinimalEpomakerTransport()),
    watchDisconnect: () => () => {},
    watchConnect: () => () => {},
  });

  const avail = await hidDevices.available(
    hidDevices.AULA,
    makeBackend({ availableDevices: [aulaWrongIface, unknownDev, aulaDev] }),
    allDefs,
  );
  check("2d. available() keeps only matching config-interface devices", avail.length === 1 && avail[0] === aulaDev);

  // request() picker cancel returns null; desktop no-device throws
  const cancelled = await hidDevices.request(hidDevices.AULA, makeBackend({ needsPicker: true, requestDevices: [] }), allDefs, { cores: testCores });
  check("2e. request() on picker backend returns null on cancel", cancelled === null);
  await rejects("2f. request() on desktop backend throws when no keyboard found",
    () => hidDevices.request(hidDevices.AULA, makeBackend({ needsPicker: false, requestDevices: [] }), allDefs, { cores: testCores }),
    (e) => e instanceof Error && e.message.includes("no AULA keyboard found"));

  // Cleanup on failed open(): AULA closes transport even if close() also throws, preserving original open() error!
  let aulaClosed = false;
  const aulaFailBackend = makeBackend({
    async openReports() {
      const ls = new Set<(d: Uint8Array) => void>();
      return {
        onReport(l) { ls.add(l); return () => { ls.delete(l); }; },
        async send() {
          // Bootloader reply -> AulaDriver.open() throws
          const p = new Uint8Array(55); p[7] = 0xff;
          queueMicrotask(() => { for (const l of [...ls]) l(aulaReply(AULA_CMD.sync, p)); });
        },
        async close() { aulaClosed = true; throw new Error("secondary close error"); },
      };
    },
  });
  await rejects("2g. AULA failed open() closes transport and preserves original error",
    () => hidDevices.connect(hidDevices.AULA, aulaFailBackend, aulaDev, allDefs, { cores: testCores }),
    (e) => e instanceof Error && e.message.includes("bootloader"));
  check("2g2. AULA transport.close() ran on failed open()", aulaClosed);

  // Cleanup on failed open(): SayoDevice closes transport (with reportId 0x22 passed) and preserves original error
  let sayoClosed = false;
  let seenReportId: number | undefined;
  const sayoFailBackend = makeBackend({
    async openReports(_dev, o) {
      seenReportId = o?.reportId;
      const ls = new Set<(d: Uint8Array) => void>();
      return {
        onReport(l) { ls.add(l); return () => { ls.delete(l); }; },
        async send() {
          // modelCode = 0 -> bootloader refusal
          queueMicrotask(() => { for (const l of [...ls]) l(sayoReply(0x00, 0, [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0x01])); });
        },
        async close() { sayoClosed = true; throw new Error("secondary close error"); },
      };
    },
  });
  await rejects("2h. SayoDevice failed open() closes transport and preserves original error",
    () => hidDevices.connect(hidDevices.SAYODEVICE, sayoFailBackend, sayoDev, allDefs, { cores: testCores }),
    (e) => e instanceof Error && e.message.includes("bootloader"));
  check("2h2. SayoDevice opened reportId 0x22 and closed transport on failure",
    seenReportId === SAYO_REPORT_ID && sayoClosed);

  // Cleanup on failed open(): Epomaker closes transport if driver.open() fails, AND never opens transport if core load fails!
  const epoFailTr = makeMinimalEpomakerTransport({ failOnCmd: 0x8f, failClose: true });
  await rejects("2i. Epomaker failed open() closes transport and preserves original error",
    () => hidDevices.connect(hidDevices.EPOMAKER, makeBackend({ featureTransport: () => epoFailTr }), epoWiredDev, allDefs, { cores: testCores }),
    (e) => e instanceof Error && e.message.includes("0x8f"));
  check("2i2. Epomaker transport opened then closed on failed driver.open()", epoFailTr.opened && epoFailTr.closed);

  const epoCoreFailTr = makeMinimalEpomakerTransport();
  await rejects("2j. Epomaker core load failure aborts before opening transport",
    () => hidDevices.connect(hidDevices.EPOMAKER, makeBackend({ featureTransport: () => epoCoreFailTr }), epoWiredDev, allDefs, {
      cores: { epomaker: async () => { throw new Error("wasm offline"); } },
    }),
    (e) => e instanceof Error && e.message === "wasm offline");
  check("2j2. Epomaker transport was never opened when core load failed", !epoCoreFailTr.opened && !epoCoreFailTr.closed);
}

// ---- 3. Typed wired vs wireless transport status & refreshStatus ------------

{
  // 3a. Wired path: isWirelessFeatureTransport === false, open() queries 0x82 battery, refreshStatus() is no-op
  const wiredTr = makeMinimalEpomakerTransport();
  check("3a1. plain FeatureReportTransport is not WirelessFeatureTransport", !isWirelessFeatureTransport(wiredTr));
  const wiredDrv = new EpomakerDriver(epomakerDef, wiredTr, epomakerCore, {
    sendDelayMs: 0, readDelayMs: 0, vendorSleepMs: 0, flashCommitMs: 0, connectionLabel: "USB wired",
  });
  await wiredDrv.open();
  const sentAfterOpen = wiredTr.sent.length;
  await wiredDrv.refreshStatus();
  check("3a2. wired driver reports wireless=false, queries 0x82 battery, refreshStatus is no-op",
    wiredDrv.wireless === false
    && wiredTr.sent.some((p) => p[0] === 0x82)
    && wiredDrv.info().Battery === "92%"
    && wiredTr.sent.length === sentAfterOpen);
  await wiredDrv.close();

  // 3b. Wireless path: EpomakerDongleTransport satisfies WirelessFeatureTransport
  const rawInner = makeMinimalEpomakerTransport();
  const dongle = new EpomakerDongleTransport(rawInner, { mode: "spi", pollDelayMs: 0, stepDelayMs: 0, maxPolls: 2 });
  check("3b1. EpomakerDongleTransport satisfies isWirelessFeatureTransport", isWirelessFeatureTransport(dongle));

  // Custom WirelessFeatureTransport mock to exercise battery, charging, sleeping, and AbortSignal on refreshStatus()
  const baseWired = makeMinimalEpomakerTransport();
  let statusState: WirelessTransportStatus = { online: true, battery: 76, charging: true };
  let refreshes = 0;
  const wirelessTr: WirelessFeatureTransport = {
    sendFeature: (r) => baseWired.sendFeature(r),
    receiveFeature: () => baseWired.receiveFeature(),
    close: () => baseWired.close(),
    get status() { return { ...statusState }; },
    async refreshStatus() {
      refreshes++;
      return { ...statusState };
    },
  };
  const wirelessDrv = new EpomakerDriver(epomakerDef, wirelessTr, epomakerCore, {
    sendDelayMs: 0, readDelayMs: 0, vendorSleepMs: 0, flashCommitMs: 0, connectionLabel: "2.4 GHz wireless dongle",
  });
  await wirelessDrv.open();
  check("3b2. wireless driver reports wireless=true, skips 0x82 battery query, formats charging status",
    wirelessDrv.wireless === true
    && !baseWired.sent.some((p) => p[0] === 0x82)
    && wirelessDrv.info().Battery === "76% (charging)"
    && wirelessDrv.info().Connection === "2.4 GHz wireless dongle");

  statusState = { online: false, battery: 45, charging: false };
  await wirelessDrv.refreshStatus();
  check("3b3. refreshStatus() polls transport and info() reflects sleeping + updated battery",
    refreshes === 1
    && wirelessDrv.info().Battery === "45%"
    && wirelessDrv.info().Connection === "2.4 GHz wireless dongle (sleeping)");

  const ab = new AbortController();
  ab.abort();
  await rejects("3b4. refreshStatus() honors pre-aborted AbortSignal", () => wirelessDrv.refreshStatus(ab.signal), isAbortError);
  check("3b5. aborted refreshStatus() did not poll transport", refreshes === 1);
  await wirelessDrv.close();
}

// ---- 4. Host-injected Combo Burst persistence & unavailable storage ---------

{
  // Install a trap on globalThis.localStorage to prove EpomakerDriver NEVER touches browser globals!
  const prevDesc = Object.getOwnPropertyDescriptor(globalThis, "localStorage");
  let touchedGlobalLocalStorage = false;
  Object.defineProperty(globalThis, "localStorage", {
    configurable: true,
    get() {
      touchedGlobalLocalStorage = true;
      throw new Error("driver must not touch globalThis.localStorage");
    },
  });

  try {
    const fast = { sendDelayMs: 0, readDelayMs: 0, vendorSleepMs: 0, flashCommitMs: 0, livePacketDelayMs: 0 };

    // 4a. Injected storage persists Combo Burst across reload + migrates legacy viber.* key
    const map = new Map<string, string>();
    const legacyKey = `viber.epomaker.comboBurst.${epomakerDef.id}`;
    const currentKey = `kaekey.epomaker.comboBurst.${epomakerDef.id}`;
    const slotT = epomakerDef.layout.flat().find((k) => k.id === "t")!.slot as number;
    map.set(legacyKey, JSON.stringify({ 0: [slotT] }));
    const memStorage: KeyValueStorage = {
      getItem: (k) => map.get(k) ?? null,
      setItem: (k, v) => { map.set(k, v); },
      removeItem: (k) => { map.delete(k); },
    };

    const tr1 = makeMinimalEpomakerTransport();
    const drv1 = new EpomakerDriver(epomakerDef, tr1, epomakerCore, { ...fast, storage: memStorage });
    await drv1.open();
    // Write 2-key Combo Burst on "q" and check legacy migration on "t"
    await drv1.setAdvancedKey({ type: "combo_burst", key: "q", codes: [4, 5] });
    check("4a1. legacy viber.* key migrated to kaekey.* and removed",
      !map.has(legacyKey) && map.has(currentKey));
    const drv2 = new EpomakerDriver(epomakerDef, tr1, epomakerCore, { ...fast, storage: memStorage });
    await drv2.open();
    const advAfterReload = await drv2.getAdvancedKeys();
    check("4a2. injected storage preserves 2-key Combo Burst across fresh driver instance",
      advAfterReload.some((a) => a.type === "combo_burst" && a.key === "q"));

    // 4b. Omitted storage (null/undefined) works cleanly in memory without touching globals
    const trMem = makeMinimalEpomakerTransport();
    const drvMem = new EpomakerDriver(epomakerDef, trMem, epomakerCore, { ...fast, storage: null });
    await drvMem.open();
    await drvMem.setAdvancedKey({ type: "combo_burst", key: "q", codes: [4, 5] });
    check("4b. null storage keeps Combo Burst working in memory",
      (await drvMem.getAdvancedKeys()).some((a) => a.type === "combo_burst" && a.key === "q"));

    // 4c. Throwing / unavailable storage adapter degrades gracefully without failing writes/reads
    const brokenStorage: KeyValueStorage = {
      getItem() { throw new Error("SecurityError: storage denied"); },
      setItem() { throw new Error("QuotaExceededError: storage full"); },
      removeItem() { throw new Error("SecurityError: storage denied"); },
    };
    const trBroken = makeMinimalEpomakerTransport();
    const drvBroken = new EpomakerDriver(epomakerDef, trBroken, epomakerCore, { ...fast, storage: brokenStorage });
    await drvBroken.open();
    await drvBroken.setAdvancedKey({ type: "combo_burst", key: "q", codes: [4, 5] });
    check("4c. unavailable/throwing storage degrades gracefully to in-memory tracking",
      (await drvBroken.getAdvancedKeys()).some((a) => a.type === "combo_burst" && a.key === "q"));

    check("4d. EpomakerDriver never touched globalThis.localStorage", !touchedGlobalLocalStorage);
  } finally {
    if (prevDesc) Object.defineProperty(globalThis, "localStorage", prevDesc);
    else delete (globalThis as Record<string, unknown>).localStorage;
  }
}

// Closing without an AbortSignal must also cancel queued operations and wire requests.
const activeTimeouts = () => process.getActiveResourcesInfo().filter(kind => kind === "Timeout").length;
for (const family of ["AULA", "SayoDevice"]) {
  const listeners = new Set<(data: Uint8Array) => void>();
  let sends = 0, closes = 0, settled = 0;
  const transport: ReportTransport = {
    onReport(listener) { listeners.add(listener); return () => listeners.delete(listener); },
    async send() { sends++; },
    async close() { closes++; },
  };
  const timing = { replyTimeoutMs: 60_000 };
  const driver = family === "AULA" ? new AulaDriver(aulaDef, transport, aulaCore, timing)
    : new SayoDeviceDriver(sayoDef, transport, sayoCore, timing);
  const baseline = activeTimeouts();
  const results = [driver.getKeySettings(), driver.getKeySettings(), driver.telemetry()].map(
    request => request.then(() => false, e => { settled++; return isAbortError(e); }),
  );
  await new Promise(resolve => setImmediate(resolve));
  const stale = [...listeners][0];
  check(family + " holds one active request", sends === 1 && listeners.size === 1);
  const closing = driver.close();
  const duplicate = driver.close();
  const duringClose = driver.getKeySettings().catch(e => e);
  check(family + " concurrent closes share completion", closing === duplicate);
  await closing;
  check(family + " close settles every read and detaches listener", settled === 3 && listeners.size === 0);
  check(family + " close clears the long reply timeout", activeTimeouts() === baseline);
  stale(new Uint8Array(64));
  check(family + " pending reads reject with AbortError", (await Promise.all(results)).every(Boolean));
  check(family + " rejects new reads during close", isAbortError(await duringClose));
  await rejects(family + " rejects reads after close", () => driver.telemetry(), isAbortError);
  await rejects(family + " reconnect requires a fresh transport", () => driver.open(), isAbortError);
  await driver.close();
  check(family + " no extra I/O or repeated transport close", sends === 1 && closes === 1);
}

{
  const t = makeMinimalEpomakerTransport({ failClose: true });
  const d = new EpomakerDriver(epomakerDef, t, epomakerCore);
  await rejects("transport close failure surfaces once", () => d.close(), e => String(e).includes("close failure"));
  await d.close();
}

// Disconnect while a wireless relay is polling. Its old status reply must never trigger a send.
{
  let status!: (packet: Uint8Array) => void;
  const packets: number[] = [];
  const relay = new EpomakerDongleTransport({
    async sendFeature(packet) { packets.push(packet[0]); },
    receiveFeature: () => new Promise(resolve => { status = resolve; }),
    async close() {},
  }, { stepDelayMs: 0 });
  const d = new EpomakerDriver(epomakerDef, relay, epomakerCore, { sendDelayMs: 0 });
  const opening = d.open().catch(e => e);
  await new Promise(resolve => setImmediate(resolve));
  await d.close();
  status(Uint8Array.of(0, 90, 0, 0, 0, 1));
  await new Promise(resolve => setImmediate(resolve));
  check("late dongle status cannot send after close", isAbortError(await opening) && packets.length === 1, JSON.stringify(packets));
}

console.log(`driver lifecycle: ${pass} passed, ${fails.length} failed`);
if (fails.length) {
  for (const f of fails) console.error("  FAIL", f);
  process.exit(1);
}
