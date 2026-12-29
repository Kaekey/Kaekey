// End-to-end driver test: real SayoDeviceDriver + SayoDeviceCore (wasm) + SayoDevice O3C
// keyboard definition against an independent stateful mock ReportTransport.
//   npm run test:driver:sayodevice

import { mock as clock } from "node:test";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { exportBackup, importBackup, validateBackup } from "../src/lib/backup.ts";
import { CMD, SAYO_REPORT_ID, SAYO_REPORT_SIZE, SayoDeviceCore } from "../src/lib/core/sayodevice-core.ts";
import { isAbortError } from "../src/lib/drivers/base.ts";
import { SayoDeviceDriver } from "../src/lib/drivers/sayodevice.ts";
import type { ReportTransport } from "../src/lib/transport/types.ts";
import type { KeyboardDefinition } from "../src/lib/types.ts";

const here = dirname(fileURLToPath(import.meta.url));
const def: KeyboardDefinition = JSON.parse(readFileSync(join(here, "../public/keyboards/sayodevice-o3c.json"), "utf8"));
const core = await SayoDeviceCore.load(readFileSync(join(here, "../public/wasm/sayodevice_core.wasm")));

const u16le = (b: Uint8Array, off: number) => b[off] | (b[off + 1] << 8);
const putU16le = (b: Uint8Array, off: number, v: number) => {
  b[off] = v & 0xff;
  b[off + 1] = (v >> 8) & 0xff;
};

/** Independent SayoDevice v2 checksum (docs/protocols/sayodevice.md). */
function sayoChecksum(reportId: number, payload: Uint8Array): number {
  let sum = (reportId & 0xff) | ((payload[0] & 0xff) << 8);
  for (let i = 3; i < payload.length; i += 2) {
    const lo = payload[i];
    const hi = i + 1 < payload.length ? payload[i + 1] : 0;
    sum = (sum + (lo | (hi << 8))) & 0xffff;
  }
  return sum;
}

function buildReply(cmd: number, index: number, payload: number[], status = 0): Uint8Array {
  const out = new Uint8Array(SAYO_REPORT_SIZE);
  const subLen = 4 + payload.length;
  out[0] = 0x12;
  out[3] = subLen & 0xff;
  out[4] = ((subLen >> 8) & 0x03) | ((status & 0x3f) << 2);
  out[5] = cmd;
  out[6] = index;
  for (let i = 0; i < payload.length; i++) out[7 + i] = payload[i];
  const cs = sayoChecksum(SAYO_REPORT_ID, out);
  putU16le(out, 1, cs);
  return out;
}

interface MockKeyMem {
  rawData: number;
  rawUm: number;
  zeroPos: number;
  maxValue: number;
  stroke: number;
  rtMode: number;
  polar: number;
  switchType: number;
  triggerLevel: number;
  releaseLevel: number;
  rapidTriggerTop: number;
  rapidTriggerArea: number;
  rapidTriggerLevel: number;
  rapidReleaseLevel: number;
}

function packKey(k: MockKeyMem): number[] {
  const b = new Uint8Array(24);
  putU16le(b, 0, k.rawData);
  putU16le(b, 2, k.rawUm);
  putU16le(b, 4, k.zeroPos);
  putU16le(b, 6, k.maxValue);
  b[8] = k.stroke;
  b[9] = k.rtMode;
  b[10] = k.polar;
  b[11] = k.switchType;
  putU16le(b, 12, k.triggerLevel);
  putU16le(b, 14, k.releaseLevel);
  putU16le(b, 16, k.rapidTriggerTop);
  putU16le(b, 18, k.rapidTriggerArea);
  putU16le(b, 20, k.rapidTriggerLevel);
  putU16le(b, 22, k.rapidReleaseLevel);
  return [...b];
}

interface PendingSayoSend {
  cmd: number;
  subLen: number;
  index: number;
  deliver: () => void;
}

/** Stateful mock SayoDevice O3C firmware (parses wire bytes independently of SayoDeviceCore). */
class MockSayoO3C implements ReportTransport {
  sent: Uint8Array[] = [];
  closed = false;
  bootloader = false;
  apiList: number[] = [0x01, 0x02, 0x03, 0x0d, 0x10, 0x11, 0x12, 0x15, 0x1c];
  dropNextReply = false;
  emitPushNoise = false;
  saveCount = 0;
  liveTravelUm = [250, 1450, 0];
  /** Optional send failure hook: return an Error to reject transport.send() for that packet. */
  failSend: ((cmd: number, subLen: number, index: number) => Error | null) | null = null;
  /** Optional reply interceptor: return true to hold delivery until `pending.deliver()` is called. */
  intercept: ((pending: PendingSayoSend) => boolean) | null = null;

  keys: MockKeyMem[] = [
    {
      rawData: 29821, rawUm: 0, zeroPos: 29811, maxValue: 10266,
      stroke: 80, rtMode: 2, polar: 1, switchType: 3,
      triggerLevel: 600, releaseLevel: 450,
      rapidTriggerTop: 1000, rapidTriggerArea: 3950,
      rapidTriggerLevel: 100, rapidReleaseLevel: 200,
    },
    {
      rawData: 30527, rawUm: 0, zeroPos: 30517, maxValue: 10088,
      stroke: 80, rtMode: 4, polar: 0, switchType: 2,
      triggerLevel: 600, releaseLevel: 455,
      rapidTriggerTop: 1000, rapidTriggerArea: 3950,
      rapidTriggerLevel: 100, rapidReleaseLevel: 100,
    },
    {
      rawData: 30351, rawUm: 0, zeroPos: 30349, maxValue: 9735,
      stroke: 80, rtMode: 1, polar: 0, switchType: 0,
      triggerLevel: 1100, releaseLevel: 800,
      rapidTriggerTop: 1500, rapidTriggerArea: 3850,
      rapidTriggerLevel: 200, rapidReleaseLevel: 400,
    },
  ];

  private listeners = new Set<(d: Uint8Array) => void>();

  get listenerCount(): number {
    return this.listeners.size;
  }

  /** Inject an arbitrary raw report (e.g. unrelated noise frame) directly to active listeners. */
  emitRaw(report: Uint8Array): void {
    for (const l of [...this.listeners]) l(report);
  }

  onReport(l: (d: Uint8Array) => void) {
    this.listeners.add(l);
    return () => { this.listeners.delete(l); };
  }

  async close() {
    this.closed = true;
    this.listeners.clear();
  }

  snapshot(): string {
    return JSON.stringify({ keys: this.keys, saveCount: this.saveCount });
  }

  /** Count mutating requests sent to the mock (cmd 0x1c writes with len=28, and cmd 0x0d saves). */
  writes(): number {
    return this.sent.filter((r) => {
      const len = r[3] | ((r[4] & 0x03) << 8);
      const cmd = r[5];
      return (cmd === CMD.analogKey2 && len > 4) || cmd === CMD.saveAll;
    }).length;
  }

  async send(report: Uint8Array): Promise<void> {
    if (report.length !== SAYO_REPORT_SIZE) throw new Error(`bad report length ${report.length}`);
    const subLen = report[3] | ((report[4] & 0x03) << 8);
    const cmd = report[5];
    const index = report[6];
    const sendErr = this.failSend?.(cmd, subLen, index);
    if (sendErr) throw sendErr;
    this.sent.push(report.slice());

    // Firmware rejects bad echo or bad checksum by ignoring the packet.
    if (report[0] !== 0x12) return;
    if (u16le(report, 1) !== sayoChecksum(SAYO_REPORT_ID, report)) return;

    if (this.dropNextReply) {
      this.dropNextReply = false;
      return;
    }

    const reply = this.handle(report);
    if (!reply) return;

    const deliver = () => {
      if (this.emitPushNoise) {
        const noise = new Uint8Array(63);
        noise[0] = 0x00; // unsolicited push echo
        noise[5] = 0xff;
        for (const l of this.listeners) l(noise);
      }
      for (const l of this.listeners) l(reply);
    };

    if (this.intercept?.({ cmd, subLen, index, deliver })) return;
    queueMicrotask(deliver);
  }

  private handle(req: Uint8Array): Uint8Array | null {
    const subLen = req[3] | ((req[4] & 0x03) << 8);
    const status = req[4] >> 2;
    const cmd = req[5];
    const index = req[6];

    if (cmd === 0x00 && subLen === 4) {
      const apis = this.bootloader ? [0x01, 0x02] : this.apiList;
      const model = this.bootloader ? 0 : 4;
      const payload = [
        model & 0xff, (model >> 8) & 0xff,
        0x0c, 0x09,
        0, 0, 0, 0x55, 0, 0, 0x10, 0x06,
        ...apis,
      ];
      return buildReply(0x00, 0, payload);
    }

    if (cmd === 0x01 && subLen === 4 && status === 3) {
      const name = "SayoDevice O3C";
      const payload = new Array<number>(48).fill(0);
      for (let i = 0; i < name.length; i++) {
        payload[i * 2] = name.charCodeAt(i) & 0xff;
        payload[i * 2 + 1] = (name.charCodeAt(i) >> 8) & 0xff;
      }
      return buildReply(0x01, 0, payload, 3);
    }

    if (cmd === 0x02 && subLen === 4) {
      const p = new Uint8Array(44);
      putU16le(p, 0, 160);
      putU16le(p, 2, 80);
      putU16le(p, 4, 60);
      putU16le(p, 12, 0x8089);
      putU16le(p, 14, 0x0009);
      return buildReply(0x02, 0, [...p]);
    }

    if (cmd === 0x0d && subLen === 6) {
      if (req[7] !== 0x96 || req[8] !== 0x72) return buildReply(0x0d, 0, [], 0x10);
      this.saveCount++;
      return buildReply(0x0d, 0, []);
    }

    if (cmd === 0x15 && subLen === 5 && index === 1) {
      const p = new Uint8Array(6);
      putU16le(p, 0, this.liveTravelUm[0]);
      putU16le(p, 2, this.liveTravelUm[1]);
      putU16le(p, 4, this.liveTravelUm[2]);
      return buildReply(0x15, 1, [...p]);
    }

    if (cmd === 0x1c) {
      if (index >= this.keys.length) return buildReply(0x1c, index, [], 0x10);
      if (subLen === 4) {
        return buildReply(0x1c, index, packKey(this.keys[index]));
      }
      if (subLen === 28) {
        const k = this.keys[index];
        k.rawData = u16le(req, 7);
        k.rawUm = u16le(req, 9);
        k.zeroPos = u16le(req, 11);
        k.maxValue = u16le(req, 13);
        k.stroke = req[15];
        k.rtMode = req[16];
        k.polar = req[17];
        k.switchType = req[18];
        k.triggerLevel = u16le(req, 19);
        k.releaseLevel = u16le(req, 21);
        k.rapidTriggerTop = u16le(req, 23);
        k.rapidTriggerArea = u16le(req, 25);
        k.rapidTriggerLevel = u16le(req, 27);
        k.rapidReleaseLevel = u16le(req, 29);
        return buildReply(0x1c, index, packKey(k));
      }
    }

    return null;
  }
}

let pass = 0;
const fails: string[] = [];
function check(name: string, ok: boolean, detail = "") {
  if (ok) pass++;
  else fails.push(`${name}${detail ? `: ${detail}` : ""}`);
}
async function throws(name: string, fn: () => Promise<unknown>) {
  try {
    await fn();
    fails.push(`${name}: expected throw, succeeded`);
  } catch {
    pass++;
  }
}

// Check 1: open() reads identity and refuses bootloader mode
{
  const boot = new MockSayoO3C();
  boot.bootloader = true;
  const dBoot = new SayoDeviceDriver(def, boot, core);
  await throws("1. open() refuses bootloader mode", () => dBoot.open());
}

// Check 1b: open() gates telemetry when 0x15 is omitted from api_list
{
  const noTel = new MockSayoO3C();
  noTel.apiList = [0x01, 0x02, 0x0d, 0x1c];
  const dNoTel = new SayoDeviceDriver(def, noTel, core);
  await dNoTel.open();
  check("1b. telemetry removed when 0x15 absent", !dNoTel.has("telemetry"));
  await dNoTel.close();
}

const mock = new MockSayoO3C();
mock.emitPushNoise = true; // verify unsolicited echo=0x00 frames never disrupt exchanges
const driver = new SayoDeviceDriver(def, mock, core);
await driver.open();

const info = driver.info();
check("1c. open() identity Model", info.Model === "SayoDevice O3C", JSON.stringify(info));
check("1d. open() identity Firmware", info.Firmware === "0x090c", JSON.stringify(info));
check("1e. open() identity Display", info.Display === "160×80 @ 60 Hz", JSON.stringify(info));
check("1f. capabilities match v1 verified set",
  driver.has("actuation") && driver.has("rapid_trigger") && driver.has("telemetry") && driver.capabilities.size === 3);

// Check 2: getKeySettings covers every key in the definition
const s0 = await driver.getKeySettings();
check("2. getKeySettings covers all 3 keys", Object.keys(s0).sort().join(",") === "k1,k2,k3");
check("2b. initial k1 values match firmware",
  s0.k1.actuation === 0.6 && s0.k1.release === 0.45 && s0.k1.rt === true && s0.k1.rtPress === 0.1 && s0.k1.rtRelease === 0.2);

// Check 3 & 4: setActuation changes ONLY targeted key + commits via saveAll
{
  const before = JSON.parse(mock.snapshot());
  await driver.setActuation(["k1"], 1.2);
  const after = JSON.parse(mock.snapshot());
  const s1 = await driver.getKeySettings();
  check("3a. setActuation round-trips k1 = 1.2 mm", s1.k1.actuation === 1.2);
  before.keys[0].triggerLevel = 1200;
  before.saveCount += 1;
  check("4a. setActuation changed only k1 triggerLevel and saved", JSON.stringify(after) === JSON.stringify(before));
}

// Check 3b & 5: lowering actuation below releaseLevel clamps releaseLevel safely while preserving calibration/polar/switch
{
  await driver.setActuation(["k1"], 0.3);
  const sLow = await driver.getKeySettings();
  check("3b. lowering actuation below release clamps releaseLevel", sLow.k1.actuation === 0.3 && sLow.k1.release === 0.3);
  check("5a. calibration/polar/switch preserved on k1",
    mock.keys[0].zeroPos === 29811 && mock.keys[0].maxValue === 10266 && mock.keys[0].polar === 1 && mock.keys[0].switchType === 3);
}

// Check 3c, 4b, 5b: setRapidTrigger preserves non-zero rtMode (k2 has rtMode=4), disables to 0, re-enables to 2
{
  const before = JSON.parse(mock.snapshot());
  await driver.setRapidTrigger(["k2"], { enabled: true, press: 0.3, release: 0.4 });
  const after = JSON.parse(mock.snapshot());
  const sRt = await driver.getKeySettings();
  check("3c. setRapidTrigger round-trips k2 press/release", sRt.k2.rt && sRt.k2.rtPress === 0.3 && sRt.k2.rtRelease === 0.4);
  before.keys[1].rapidTriggerLevel = 300;
  before.keys[1].rapidReleaseLevel = 400;
  before.saveCount += 1;
  check("4b+5b. setRapidTrigger preserved k2 rtMode=4 and left k1/k3 untouched", JSON.stringify(after) === JSON.stringify(before));

  await driver.setRapidTrigger(["k2"], { enabled: false });
  check("3d. setRapidTrigger disable sets rtMode=0", mock.keys[1].rtMode === 0 && !(await driver.getKeySettings()).k2.rt);

  await driver.setRapidTrigger(["k2"], { enabled: true });
  check("3e. setRapidTrigger re-enable sets rtMode=2", mock.keys[1].rtMode === 2 && (await driver.getKeySettings()).k2.rt);
}

// Check 3f: telemetry reads all 3 keys
{
  const t = await driver.telemetry();
  check("3f. telemetry decodes all 3 keys in mm", t.k1 === 0.25 && t.k2 === 1.45 && t.k3 === 0, JSON.stringify(t));
}

// Check 6 & 7: validation before writes & no silent truncation (zero writes on rejected requests!)
{
  const w0 = mock.writes();
  const snap0 = mock.snapshot();
  await throws("6a. unknown key in multi-key setActuation throws", () => driver.setActuation(["k1", "nope"], 1.5));
  await throws("6b. actuation below min throws", () => driver.setActuation(["k1"], 0.01));
  await throws("7a. actuation above max throws (no truncation)", () => driver.setActuation(["k1"], 4.5));
  await throws("6c. NaN actuation throws", () => driver.setActuation(["k1"], Number.NaN));
  await throws("6d. unknown key in setRapidTrigger throws", () => driver.setRapidTrigger(["k1", "nope"], { enabled: true, press: 0.2 }));
  await throws("7b. RT press above max throws (no truncation)", () => driver.setRapidTrigger(["k1"], { enabled: true, press: 9.9 }));
  await throws("7c. RT release below min throws", () => driver.setRapidTrigger(["k1"], { enabled: true, release: 0 }));
  check("6e. zero writes sent on any rejected request", mock.writes() === w0 && mock.snapshot() === snap0);
}

// Check 9: profile/global properties consistent
check("9. driver layers/switchesGlobal consistent", driver.layers === 0 && driver.switchesGlobal === false);

// Check 10: backup export -> mutate -> import round trip restores identical settings
{
  const backup = await exportBackup(driver);
  const v = validateBackup(backup);
  check("10a. exported backup validates against definition", v.keyboardId === def.id && v.driver === def.driver);
  await driver.setActuation(["k1", "k2", "k3"], 2.5);
  await driver.setRapidTrigger(["k1", "k2", "k3"], { enabled: false, press: 0.8, release: 0.9 });
  await importBackup(driver, backup);
  const restored = await driver.getKeySettings();
  const expected = backup.keys!;
  check("10b. backup round-trip restores actuation & RT on every key",
    (["k1", "k2", "k3"] as const).every((id) =>
      restored[id].actuation === expected[id].actuation
      && restored[id].rt === expected[id].rt
      && restored[id].rtPress === expected[id].rtPress
      && restored[id].rtRelease === expected[id].rtRelease));
}

// A disabled key can have one or both RT distances unset alongside enabled keys.
{
  const t = new MockSayoO3C();
  const d = new SayoDeviceDriver(def, t, core);
  await d.open();
  Object.assign(t.keys[0], { rtMode: 0, rapidTriggerLevel: 0, rapidReleaseLevel: 0 });
  Object.assign(t.keys[1], { rtMode: 0, rapidTriggerLevel: 0, rapidReleaseLevel: 350 });
  const snapshot = JSON.parse(JSON.stringify(await exportBackup(d)));
  await d.setRapidTrigger(["k1", "k2"], { enabled: true, press: 0.2, release: 0.4 });
  await importBackup(d, snapshot);
  const { k1, k2, k3 } = await d.getKeySettings();
  check("disabled zero RT distances preserve existing values", !k1.rt && k1.rtPress === 0.2 && k1.rtRelease === 0.4);
  check("disabled RT restores valid distances independently", !k2.rt && k2.rtPress === 0.2 && k2.rtRelease === 0.35 && k3.rt);
  snapshot.format = "viber-backup";
  delete snapshot.keys.k1.rtPress;
  delete snapshot.keys.k1.rtRelease;
  await importBackup(d, snapshot);
  check("legacy disabled RT with omitted distances restores", !(await d.getKeySettings()).k1.rt);
  snapshot.keys.k2.rt = true;
  const writes = t.writes();
  await throws("enabled zero RT still rejected", () => importBackup(d, snapshot));
  check("invalid RT rejects without writes", t.writes() === writes);
  await d.close();
}

// Check 11: a timed-out reply can still arrive during the next same-command read.
{
  const t = new MockSayoO3C();
  const d = new SayoDeviceDriver(def, t, core, { replyTimeoutMs: 100 });
  await d.open();
  t.liveTravelUm = [250, 0, 0];
  const pending: PendingSayoSend[] = [];
  t.intercept = p => { pending.push(p); return true; };
  clock.timers.enable({ apis: ["setTimeout"] });
  try {
    const first = d.telemetry().catch(e => e);
    await new Promise(resolve => setImmediate(resolve));
    t.liveTravelUm = [1750, 0, 0];
    const queued = d.telemetry().catch(e => e);
    clock.timers.tick(100);
    check("11a. timeout names the lost command", (await first).message?.includes("0x15"));
    await new Promise(resolve => setImmediate(resolve));
    pending[0].deliver();
    const result = await queued;
    check("11b. queued request refuses stale 0.25 mm without sending",
      pending.length === 1 && result.message?.includes("reconnect"), JSON.stringify(result));
    t.intercept = null;
    const before = t.sent.length;
    await throws("11c. later telemetry also requires reconnect", () => d.telemetry());
    check("11d. no ambiguous retries or leaked listeners", t.sent.length === before && t.listenerCount === 0);
    check("11e. other commands still work", !!(await d.getKeySettings()).k1);
  } finally {
    clock.timers.reset();
    await d.close();
  }
}

// Check 12: concurrent read-modify-write serialization (both orders, multi-key, invalid batches, error recovery)
{
  const cMock = new MockSayoO3C();
  const cDrv = new SayoDeviceDriver(def, cMock, core);
  await cDrv.open();

  const holdNextRead = () => new Promise<PendingSayoSend>((resolve) => {
    cMock.intercept = (p) => {
      if (p.cmd === CMD.analogKey2 && p.subLen === 4) {
        cMock.intercept = null;
        resolve(p);
        return true;
      }
      return false;
    };
  });

  // 12a. Concurrent setActuation(1.2) + setRapidTrigger(enabled=true, press=0.3) on k1 (actuation first)
  cMock.keys[0].rtMode = 0;
  cMock.keys[0].triggerLevel = 600;
  cMock.keys[0].rapidTriggerLevel = 100;
  cMock.keys[0].rapidReleaseLevel = 220;
  const calBefore = {
    zeroPos: cMock.keys[0].zeroPos,
    maxValue: cMock.keys[0].maxValue,
    polar: cMock.keys[0].polar,
    switchType: cMock.keys[0].switchType,
  };
  const saves0 = cMock.saveCount;
  const waitRead1 = holdNextRead();
  const pAct1 = cDrv.setActuation(["k1"], 1.2);
  const pRt1 = cDrv.setRapidTrigger(["k1"], { enabled: true, press: 0.3 });
  const held1 = await waitRead1;
  check("12a0. first read is held while second setter is queued behind opQueue", held1.cmd === CMD.analogKey2);
  held1.deliver();
  await Promise.all([pAct1, pRt1]);
  const sA = await cDrv.getKeySettings();
  check("12a. concurrent actuation->RT retains 1.2 mm, RT enabled + 0.3 mm press, calibration, omitted rtRelease, and 2 saves",
    sA.k1.actuation === 1.2
    && sA.k1.rt === true
    && sA.k1.rtPress === 0.3
    && sA.k1.rtRelease === 0.22
    && cMock.keys[0].zeroPos === calBefore.zeroPos
    && cMock.keys[0].maxValue === calBefore.maxValue
    && cMock.keys[0].polar === calBefore.polar
    && cMock.keys[0].switchType === calBefore.switchType
    && cMock.saveCount === saves0 + 2,
    JSON.stringify({ k1: sA.k1, saves: cMock.saveCount - saves0 }));

  // 12b. Reverse order: setRapidTrigger first, setActuation second
  cMock.keys[0].rtMode = 0;
  cMock.keys[0].triggerLevel = 600;
  cMock.keys[0].rapidTriggerLevel = 100;
  cMock.keys[0].rapidReleaseLevel = 240;
  const saves1 = cMock.saveCount;
  const waitRead2 = holdNextRead();
  const pRt2 = cDrv.setRapidTrigger(["k1"], { enabled: true, press: 0.3 });
  const pAct2 = cDrv.setActuation(["k1"], 1.2);
  const held2 = await waitRead2;
  held2.deliver();
  await Promise.all([pRt2, pAct2]);
  const sB = await cDrv.getKeySettings();
  check("12b. concurrent RT->actuation retains 1.2 mm, RT enabled + 0.3 mm press, calibration, omitted rtRelease, and 2 saves",
    sB.k1.actuation === 1.2
    && sB.k1.rt === true
    && sB.k1.rtPress === 0.3
    && sB.k1.rtRelease === 0.24
    && cMock.keys[0].zeroPos === calBefore.zeroPos
    && cMock.keys[0].maxValue === calBefore.maxValue
    && cMock.saveCount === saves1 + 2,
    JSON.stringify({ k1: sB.k1, saves: cMock.saveCount - saves1 }));

  // 12c. Overlapping multi-key updates (k1+k2 actuation, k2+k3 RT)
  const saves2 = cMock.saveCount;
  const waitRead3 = holdNextRead();
  const pMulti1 = cDrv.setActuation(["k1", "k2"], 1.5);
  const pMulti2 = cDrv.setRapidTrigger(["k2", "k3"], { enabled: true, press: 0.25, release: 0.45 });
  const held3 = await waitRead3;
  held3.deliver();
  await Promise.all([pMulti1, pMulti2]);
  const sMulti = await cDrv.getKeySettings();
  check("12c. overlapping multi-key updates preserve all changes and save once per operation",
    sMulti.k1.actuation === 1.5
    && sMulti.k2.actuation === 1.5 && sMulti.k2.rt === true && sMulti.k2.rtPress === 0.25 && sMulti.k2.rtRelease === 0.45
    && sMulti.k3.rt === true && sMulti.k3.rtPress === 0.25 && sMulti.k3.rtRelease === 0.45
    && cMock.saveCount === saves2 + 2,
    JSON.stringify({ sMulti, saves: cMock.saveCount - saves2 }));

  // 12d. Invalid batches & empty key lists send zero I/O and zero saves
  const sentBefore = cMock.sent.length;
  const savesBefore = cMock.saveCount;
  await cDrv.setActuation([], 1.2);
  await cDrv.setRapidTrigger([], { enabled: true, press: 0.2 });
  await throws("12d1. invalid actuation batch throws upfront", () => cDrv.setActuation(["k1", "bad"], 1.2));
  await throws("12d2. invalid RT batch throws upfront", () => cDrv.setRapidTrigger(["k1", "bad"], { enabled: true, press: 0.2 }));
  check("12d3. empty and invalid calls send zero packets and zero saves",
    cMock.sent.length === sentBefore && cMock.saveCount === savesBefore);

  // 12e. Recovery after read, write, and save failures
  cMock.failSend = (cmd, subLen) => (cmd === CMD.analogKey2 && subLen === 4 ? new Error("read failed") : null);
  await throws("12e1. read failure rejects", () => cDrv.setActuation(["k1"], 1.8));
  cMock.failSend = null;
  await cDrv.setActuation(["k1"], 1.8);
  check("12e2. opQueue recovers after read failure", (await cDrv.getKeySettings()).k1.actuation === 1.8);

  cMock.failSend = (cmd, subLen) => (cmd === CMD.analogKey2 && subLen === 28 ? new Error("write failed") : null);
  await throws("12e3. write failure rejects", () => cDrv.setRapidTrigger(["k1"], { enabled: false }));
  cMock.failSend = null;
  await cDrv.setRapidTrigger(["k1"], { enabled: false });
  check("12e4. opQueue recovers after write failure", (await cDrv.getKeySettings()).k1.rt === false);

  cMock.failSend = (cmd) => (cmd === CMD.saveAll ? new Error("save failed") : null);
  await throws("12e5. save failure rejects", () => cDrv.setActuation(["k1"], 2.1));
  cMock.failSend = null;
  await cDrv.setActuation(["k1"], 2.2);
  check("12e6. opQueue recovers after save failure", (await cDrv.getKeySettings()).k1.actuation === 2.2);

  await cDrv.close();
}

// Start reading after the first write but before the second key has been updated.
{
  const t = new MockSayoO3C();
  const d = new SayoDeviceDriver(def, t, core);
  await d.open();
  const between = new Promise<PendingSayoSend>(resolve => {
    t.intercept = p => {
      if (p.cmd !== CMD.analogKey2 || p.index !== 0) return false;
      t.intercept = null;
      resolve(p);
      return true;
    };
  });
  const write = d.setActuation(["k2", "k1"], 1.75);
  const held = await between;
  const read = d.getKeySettings();
  held.deliver();
  const [snapshot] = await Promise.all([read, write]);
  check("snapshot waits for both actuation writes", snapshot.k1.actuation === 1.75 && snapshot.k2.actuation === 1.75,
    JSON.stringify([snapshot.k1.actuation, snapshot.k2.actuation]));
  await d.close();
}

// Check 13: cancellation isolation, late-reply draining, drain timeout desync guard, close/send cleanup
{
  const FAST_TIMING = { replyTimeoutMs: 80, drainTimeoutMs: 35 };
  const iMock = new MockSayoO3C();
  const iDrv = new SayoDeviceDriver(def, iMock, core, FAST_TIMING);
  await iDrv.open();

  const holdNext = (matchCmd: number, matchIndex?: number) => new Promise<PendingSayoSend>((resolve) => {
    iMock.intercept = (p) => {
      if (p.cmd === matchCmd && (matchIndex === undefined || p.index === matchIndex)) {
        iMock.intercept = null;
        resolve(p);
        return true;
      }
      return false;
    };
  });

  // 13a. Held 0.25 mm telemetry reply: abort after dispatch, request 1.75 mm, deliver old response first
  iMock.liveTravelUm = [250, 0, 0];
  const waitTel1 = holdNext(CMD.hallInfoUm, 1);
  const acTel = new AbortController();
  const pTel1 = iDrv.telemetry(acTel.signal);
  const heldTel1 = await waitTel1;
  acTel.abort();
  let tel1Err: unknown = null;
  try { await pTel1; } catch (e) { tel1Err = e; }
  check("13a1. aborted in-flight telemetry rejects promptly with AbortError", isAbortError(tel1Err));

  // Unrelated noise frame during drain must NOT satisfy or cancel the drain
  iMock.emitRaw(buildReply(CMD.deviceInfo, 0, [0, 0, 0, 0]));
  iMock.liveTravelUm = [1750, 0, 0];
  const pTel2 = iDrv.telemetry();
  // Deliver the stale 0.25 mm reply first: drain must absorb it, then pTel2 gets 1.75 mm
  heldTel1.deliver();
  const tel2 = await pTel2;
  check("13a2. stale 0.25 mm reply is drained and next telemetry returns 1.75 mm",
    tel2.k1 === 1.75 && iMock.listenerCount === 0,
    JSON.stringify({ tel2, listeners: iMock.listenerCount }));

  // 13b. Same analog key index (k1 = index 0): hold 0.6 mm reply, abort, update to 1.75 mm, deliver old first
  iMock.keys[0].triggerLevel = 600;
  const waitKey1 = holdNext(CMD.analogKey2, 0);
  const acKey = new AbortController();
  const pKey1 = iDrv.getKeySettings(acKey.signal);
  const heldKey1 = await waitKey1;
  acKey.abort();
  let key1Err: unknown = null;
  try { await pKey1; } catch (e) { key1Err = e; }
  check("13b1. aborted in-flight getKeySettings rejects promptly with AbortError", isAbortError(key1Err));

  iMock.keys[0].triggerLevel = 1750;
  const pKey2 = iDrv.getKeySettings();
  heldKey1.deliver();
  const ks2 = await pKey2;
  check("13b2. stale analog key reply is drained and next getKeySettings returns 1.75 mm",
    ks2.k1.actuation === 1.75 && iMock.listenerCount === 0,
    JSON.stringify({ k1: ks2.k1.actuation, listeners: iMock.listenerCount }));

  // 13c. Pre-aborted and queued cancellations send nothing
  const sentBeforePre = iMock.sent.length;
  const preAc = new AbortController();
  preAc.abort();
  let preErr1: unknown = null;
  try { await iDrv.telemetry(preAc.signal); } catch (e) { preErr1 = e; }
  let preErr2: unknown = null;
  try { await iDrv.getKeySettings(preAc.signal); } catch (e) { preErr2 = e; }
  check("13c1. pre-aborted reads reject with AbortError and send 0 packets",
    isAbortError(preErr1) && isAbortError(preErr2) && iMock.sent.length === sentBeforePre);

  const waitFirst = holdNext(CMD.hallInfoUm, 1);
  const pFirst = iDrv.telemetry();
  const heldFirst = await waitFirst;
  const sentWithFirst = iMock.sent.length;
  const queuedAc = new AbortController();
  const pQueued = iDrv.telemetry(queuedAc.signal);
  queuedAc.abort();
  let queuedErr: unknown = null;
  try { await pQueued; } catch (e) { queuedErr = e; }
  heldFirst.deliver();
  await pFirst;
  check("13c2. queued abort rejects promptly and never dispatches packet",
    isAbortError(queuedErr) && iMock.sent.length === sentWithFirst && iMock.listenerCount === 0);

  // 13d. Missing reply during drain marks (cmd, index) desynchronized and cleans up timers/listeners
  const origSetTimeout = globalThis.setTimeout;
  const origClearTimeout = globalThis.clearTimeout;
  const activeTimers = new Set<ReturnType<typeof setTimeout>>();
  globalThis.setTimeout = ((fn: (...args: unknown[]) => void, ms?: number, ...args: unknown[]) => {
    const id = origSetTimeout((...cbArgs: unknown[]) => {
      activeTimers.delete(id);
      fn(...cbArgs);
    }, ms, ...args);
    activeTimers.add(id);
    return id;
  }) as typeof setTimeout;
  globalThis.clearTimeout = ((id?: ReturnType<typeof setTimeout>) => {
    if (id !== undefined) activeTimers.delete(id);
    return origClearTimeout(id);
  }) as typeof clearTimeout;

  try {
    const waitLost = holdNext(CMD.hallInfoUm, 1);
    const acLost = new AbortController();
    const pLost = iDrv.telemetry(acLost.signal);
    await waitLost; // intentionally NEVER delivered
    acLost.abort();
    let lostErr: unknown = null;
    try { await pLost; } catch (e) { lostErr = e; }
    check("13d1. missing-reply abort rejects caller immediately", isAbortError(lostErr));

    // Wait for drainTimeoutMs (35 ms) to expire by issuing a different identity (getKeySettings)
    // which queues behind the drain and completes once the drain times out
    const otherIdentity = await iDrv.getKeySettings();
    check("13d2. after drain timeout, unrelated (cmd, index) still works with 0 leaked listeners/timers",
      otherIdentity.k1.actuation === 1.75 && iMock.listenerCount === 0 && activeTimers.size === 0,
      `listeners=${iMock.listenerCount} timers=${activeTimers.size}`);

    // Reusing the timed-out (cmd=0x15, index=1) identity refuses until resync/re-open
    let desyncErr = "";
    try { await iDrv.telemetry(); } catch (e) { desyncErr = (e as Error).message; }
    check("13d3. reusing timed-out (cmd, index) requires resynchronization/reconnect",
      desyncErr.includes("lost synchronization") && iMock.listenerCount === 0 && activeTimers.size === 0,
      desyncErr);

    // Re-reading the device identity cannot flush a late report on the same transport.
    await iDrv.open();
    await throws("13d4. open on the same transport cannot clear a desync", () => iDrv.telemetry());
    const freshMock = new MockSayoO3C();
    const fresh = new SayoDeviceDriver(def, freshMock, core, FAST_TIMING);
    await fresh.open();
    freshMock.liveTravelUm = [1750, 0, 0];
    check("13d5. a fresh transport returns fresh telemetry", (await fresh.telemetry()).k1 === 1.75);

    // 13e. close() during a long pending drain exits immediately with 0 leaked listeners/timers
    const slowMock = new MockSayoO3C();
    const slowDrv = new SayoDeviceDriver(def, slowMock, core, { replyTimeoutMs: 5000, drainTimeoutMs: 60_000 });
    await slowDrv.open();
    const waitSlow = new Promise<PendingSayoSend>((resolve) => {
      slowMock.intercept = (p) => { slowMock.intercept = null; resolve(p); return true; };
    });
    const slowAc = new AbortController();
    const pSlow = slowDrv.telemetry(slowAc.signal);
    await waitSlow;
    slowAc.abort();
    await throws("13e1. slow telemetry aborts immediately", () => pSlow);
    const t0 = Date.now();
    await slowDrv.close();
    check("13e2. close() cancels long pending drain immediately with 0 leaked listeners/timers",
      Date.now() - t0 < 200 && slowMock.closed && slowMock.listenerCount === 0 && activeTimers.size === 0,
      `elapsed=${Date.now() - t0}ms listeners=${slowMock.listenerCount} timers=${activeTimers.size}`);

    // 13f. transport.send() rejection cleans up listener & timer and leaves queue healthy
    freshMock.failSend = () => new Error("USB pipe stalled");
    await throws("13f1. send failure rejects caller", () => fresh.telemetry());
    freshMock.failSend = null;
    check("13f2. send failure leaves 0 leaked listeners/timers", freshMock.listenerCount === 0 && activeTimers.size === 0);
    const afterSendErr = await fresh.telemetry();
    check("13f3. queue recovers after send failure", afterSendErr.k1 === 1.75);
    await fresh.close();
  } finally {
    globalThis.setTimeout = origSetTimeout;
    globalThis.clearTimeout = origClearTimeout;
  }

  await iDrv.close();
}

// Check 8: close() closes transport cleanly
await driver.close();
check("8. close() closes transport", mock.closed);

console.log(`sayodevice driver: ${pass} passed, ${fails.length} failed`);
if (fails.length) {
  for (const f of fails) console.error("  FAIL", f);
  process.exit(1);
}
