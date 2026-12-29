// End-to-end driver test: real AulaDriver + AulaCore (wasm) + AULA WIN 68 HE MAX
// keyboard definition against a stateful fake ReportTransport with controllable delays,
// failures, and late-reply injection.
//   npm run test:driver:aula

import { mock as clock } from "node:test";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { BackupValidationError, exportBackup, importBackup, validateBackup } from "../src/lib/backup.ts";
import {
  ADV,
  AulaCore,
  CMD,
  FIELD,
  ORDER,
  PROFILES,
  TELEMETRY,
  TOUCH,
} from "../src/lib/core/aula-core.ts";
import { AulaDriver } from "../src/lib/drivers/aula.ts";
import { AulaContext } from "../src/lib/drivers/aula/context.ts";
import { isAbortError } from "../src/lib/drivers/base.ts";
import { DemoDriver } from "../src/lib/drivers/demo.ts";
import type { ReportTransport } from "../src/lib/transport/types.ts";
import type { KeyboardDefinition } from "../src/lib/types.ts";

const here = dirname(fileURLToPath(import.meta.url));
const def: KeyboardDefinition = JSON.parse(
  readFileSync(join(here, "../public/keyboards/aula-win68-he-max.json"), "utf8"),
);
const core = await AulaCore.load(readFileSync(join(here, "../public/wasm/aula_core.wasm")));

/** Build a 64-byte AULA reply frame: 5C len (cmd|0x80) chk payload... */
function aulaReply(cmd: number, payload: number[] | Uint8Array): Uint8Array {
  const out = new Uint8Array(64);
  const len = payload.length;
  out[0] = 0x5c;
  out[1] = len;
  out[2] = (cmd | 0x80) & 0xff;
  for (let i = 0; i < len; i++) out[4 + i] = payload[i];
  const last = len > 0 ? out[3 + len] : 0;
  out[3] = (0x35 + 0x5c + len + out[2] + last) & 0xff;
  return out;
}

interface PendingSend {
  cmd: number;
  order: number;
  report: Uint8Array;
  replies: Uint8Array[];
  deliver: () => void;
  deliverOne: () => void;
}

/** Stateful fake AULA HE keyboard over ReportTransport. */
class MockAulaTransport implements ReportTransport {
  sent: Uint8Array[] = [];
  closed = false;
  bootloader = false;
  protocolVersion: [number, number, number] = [1, 0, 2];
  switchIds: number[] = [11, 1, 2];
  activeProfile = 0;
  profileNames = ["Profile 1", "FPS", "Typing", ""];
  pollingCode = 3; // 1000 Hz
  isMac = 0;
  winLock = 0;
  telemetryHalf1 = new Uint16Array(63);
  telemetryHalf2 = new Uint16Array(63);
  lightingPayload: Uint8Array;

  /** Per-key field storage: keycode -> field -> u16 value. */
  fields = new Map<number, Map<number, number>>();
  /** SOCD pairs: keycode -> { a, b, mode, delay }. */
  socdPairs = new Map<number, { a: number; b: number; mode: number; delay: number }>();

  /** Test hooks for delays, failures, and manual reply delivery. */
  delayMs = 0;
  failNextSend: Error | null = null;
  dropNextReply = false;
  emitUnrelatedNoise = false;
  /** When set, intercepts matching sends instead of auto-replying; test drives delivery. */
  intercept: ((p: PendingSend) => boolean) | null = null;
  onSent: ((cmd: number, report: Uint8Array) => void) | null = null;

  private listeners = new Set<(data: Uint8Array) => void>();
  private readonly rows: number[][] = Array.from({ length: 6 }, () => new Array<number>(21).fill(0));

  constructor(definition: KeyboardDefinition) {
    // Populate a valid 6x21 matrix covering every key in the definition.
    let idx = 0;
    for (const row of definition.layout) {
      for (const k of row) {
        const code = k.code as number;
        const r = Math.floor(idx / 21);
        const c = idx % 21;
        this.rows[r][c] = code;
        idx++;
        const m = new Map<number, number>();
        m.set(FIELD.mode, (TOUCH.global << 4) | ADV.none);
        m.set(FIELD.actuation, 2000);
        m.set(FIELD.rtPress, 300);
        m.set(FIELD.rtRelease, 350);
        m.set(FIELD.deadPress, 100);
        m.set(FIELD.deadRelease, 100);
        m.set(FIELD.switchIndex, 0);
        m.set(FIELD.layer0, code);
        this.fields.set(code, m);
      }
    }
    // Minimal valid 44-byte PRGB lighting payload (matching dec_lighting layout).
    this.lightingPayload = new Uint8Array(44);
    for (let i = 0; i < 7; i++) {
      this.lightingPayload[5 + i * 4 + 3] = 0xff;
    }
    this.lightingPayload[37] = 0x01; // lighting on
    this.lightingPayload[38] = 3; // brightness
    this.lightingPayload[39] = 1; // effect 1
    this.lightingPayload[40] = 2; // speed
    this.lightingPayload[41] = 5; // sleep minutes
  }

  get listenerCount(): number {
    return this.listeners.size;
  }

  onReport(listener: (data: Uint8Array) => void) {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }

  async close() {
    this.closed = true;
    this.listeners.clear();
  }

  emit(report: Uint8Array) {
    for (const l of [...this.listeners]) l(report);
  }

  getField(code: number, field: number): number {
    return this.fields.get(code)?.get(field) ?? 0;
  }

  setField(code: number, field: number, value: number) {
    let m = this.fields.get(code);
    if (!m) {
      m = new Map();
      this.fields.set(code, m);
    }
    m.set(field, value);
  }

  async send(report: Uint8Array): Promise<void> {
    if (this.failNextSend) {
      const err = this.failNextSend;
      this.failNextSend = null;
      throw err;
    }
    const copy = report.slice();
    this.sent.push(copy);
    const cmd = copy[2];
    const order = cmd === CMD.generic ? copy[4] : 0;
    this.onSent?.(cmd, copy);

    if (this.dropNextReply) {
      this.dropNextReply = false;
      return;
    }

    const replies = this.buildReplies(copy);
    if (!replies.length) return;

    let cursor = 0;
    const pending: PendingSend = {
      cmd,
      order,
      report: copy,
      replies,
      deliver: () => {
        if (this.emitUnrelatedNoise) {
          this.emit(aulaReply(0x7e, [1, 2, 3]));
        }
        while (cursor < replies.length) {
          this.emit(replies[cursor++]);
        }
      },
      deliverOne: () => {
        if (cursor < replies.length) this.emit(replies[cursor++]);
      },
    };

    if (this.intercept && this.intercept(pending)) return;

    if (this.delayMs > 0) {
      setTimeout(() => pending.deliver(), this.delayMs);
    } else {
      queueMicrotask(() => pending.deliver());
    }
  }

  private buildReplies(req: Uint8Array): Uint8Array[] {
    const cmd = req[2];
    const pl = req.subarray(4);

    if (cmd === CMD.sync) {
      const p = new Uint8Array(55);
      p[1] = 0x34; p[2] = 0x12; // boardId
      p[7] = this.bootloader ? 0xff : 0x01;
      const enc = new TextEncoder();
      p.set(enc.encode("SN001"), 9);
      p.set(enc.encode("V1.0.2"), 26);
      p.set(enc.encode("2025-01-01"), 43);
      return [aulaReply(CMD.sync, p)];
    }

    if (cmd === CMD.generic) {
      const order = pl[0];
      if (order === ORDER.name) {
        const name = new TextEncoder().encode("WIN68HE MAX");
        const p = new Uint8Array(34);
        p[1] = order;
        p.set(name, 2);
        return [aulaReply(CMD.generic, p)];
      }
      if (order === ORDER.protocolVersion) {
        const [maj, min, pat] = this.protocolVersion;
        return [aulaReply(CMD.generic, [0, order, ((min & 0xf) << 4) | (pat & 0xf), maj & 0xf])];
      }
      if (order === ORDER.precision) {
        // precision = 10 um, min = 100 um (0.1 mm), max = 3400 um (3.4 mm)
        return [aulaReply(CMD.generic, [0, order, 10, 100 & 0xff, 100 >> 8, 3400 & 0xff, 3400 >> 8])];
      }
      if (order === ORDER.switchList) {
        const p = new Uint8Array(2 + this.switchIds.length * 2 + 2);
        p[1] = order;
        this.switchIds.forEach((id, i) => {
          p[2 + i * 2] = (id >> 8) & 0xff;
          p[2 + i * 2 + 1] = id & 0xff;
        });
        return [aulaReply(CMD.generic, p)];
      }
      if (order === ORDER.profile) {
        const arg = pl[1];
        if (arg < PROFILES) this.activeProfile = arg;
        return [aulaReply(CMD.generic, [0, order, this.activeProfile])];
      }
      if (order === ORDER.profileName) {
        const op = pl[1];
        const prof = pl[2];
        if (op === 1) {
          const end = pl.subarray(4, 54).indexOf(0);
          const raw = pl.subarray(4, end < 0 ? 54 : 4 + end);
          this.profileNames[prof] = new TextDecoder().decode(raw);
        }
        const p = new Uint8Array(55);
        p[1] = order;
        p[2] = op;
        p[3] = prof;
        p[4] = 50;
        p.set(new TextEncoder().encode(this.profileNames[prof] ?? ""), 5);
        return [aulaReply(CMD.generic, p)];
      }
      if (order === ORDER.polling) {
        const arg = pl[1];
        if (arg !== 7) this.pollingCode = arg;
        return [aulaReply(CMD.generic, [0, order, this.pollingCode])];
      }
      if (order === ORDER.isMac) return [aulaReply(CMD.generic, [0, order, this.isMac])];
      if (order === ORDER.setMac) { this.isMac = 1; return [aulaReply(CMD.generic, [0, order, 1])]; }
      if (order === ORDER.setWin) { this.isMac = 0; return [aulaReply(CMD.generic, [0, order, 1])]; }
      if (order === ORDER.winLock) {
        const arg = pl[1];
        if (arg === 1) this.winLock = this.winLock ? 0 : 1;
        return [aulaReply(CMD.generic, [0, order, this.winLock])];
      }
      return [];
    }

    if (cmd === CMD.defkey) {
      const rowA = pl[1];
      const rowB = pl[2];
      const p = new Uint8Array(45);
      p[1] = rowA;
      for (let i = 0; i < 21; i++) p[2 + i] = this.rows[rowA]?.[i] ?? 0;
      p[23] = rowB;
      for (let i = 0; i < 21; i++) p[24 + i] = this.rows[rowB]?.[i] ?? 0;
      return [aulaReply(CMD.defkey, p)];
    }

    if (cmd === CMD.key) {
      const op = pl[0];
      const resp = new Uint8Array(57);
      resp[0] = op;
      for (let i = 0; i < 14; i++) {
        const off = 1 + i * 4;
        const key = pl[off];
        const field = pl[off + 1];
        const val = pl[off + 2] | (pl[off + 3] << 8);
        if (op === 0) {
          if (key === 0xff || key === 0) break;
          const v = this.getField(key, field);
          resp[off] = key;
          resp[off + 1] = field;
          resp[off + 2] = v & 0xff;
          resp[off + 3] = (v >> 8) & 0xff;
        } else {
          if (key === 0) break;
          this.setField(key, field, val);
          resp[off] = key;
          resp[off + 1] = field;
          resp[off + 2] = val & 0xff;
          resp[off + 3] = (val >> 8) & 0xff;
        }
      }
      return [aulaReply(CMD.key, resp)];
    }

    if (cmd === CMD.telemetry) {
      const mode = pl[0];
      const half = pl[1];
      const src = half === 1 ? this.telemetryHalf1 : this.telemetryHalf2;
      const full = new Uint8Array(192);
      full[0] = 0x5c;
      full[1] = 128;
      full[2] = (CMD.telemetry | 0x80) & 0xff;
      full[4] = 0;
      full[5] = mode;
      for (let i = 0; i < 63; i++) {
        full[6 + i * 2] = src[i] & 0xff;
        full[6 + i * 2 + 1] = (src[i] >> 8) & 0xff;
      }
      return [full.slice(0, 64), full.slice(64, 128), full.slice(128, 192)];
    }

    if (cmd === CMD.prgb) {
      const op = pl[0];
      if (op === 1) {
        const n = req[1];
        this.lightingPayload = pl.slice(0, n);
        this.lightingPayload[0] = 0;
      }
      return [aulaReply(CMD.prgb, this.lightingPayload)];
    }

    if (cmd === CMD.rgbLiveSet) {
      return [aulaReply(CMD.rgbLiveSet, [0])];
    }

    if (cmd === CMD.keyColors) {
      const op = pl[0];
      const resp = new Uint8Array(57);
      resp[0] = op;
      for (let i = 0; i < 14; i++) {
        const off = 1 + i * 4;
        const k = pl[off];
        if (k === 0xff || k === 0) break;
        resp[off] = k;
        resp[off + 1] = 10;
        resp[off + 2] = 20;
        resp[off + 3] = 30;
      }
      return [aulaReply(CMD.keyColors, resp)];
    }

    if (cmd === CMD.modTap) {
      const key = pl[1];
      const cur = this.getField(key, FIELD.mode);
      this.setField(key, FIELD.mode, (cur & 0xf0) | ADV.modTap);
      this.setField(key, FIELD.action1, pl[2] | (pl[3] << 8));
      this.setField(key, FIELD.action1 + 1, pl[4] | (pl[5] << 8));
      this.setField(key, FIELD.holdTime, pl[6]);
      return [aulaReply(CMD.modTap, [0])];
    }

    if (cmd === CMD.socd) {
      const op = pl[0];
      const a = pl[1];
      if (op === 1) {
        const b = pl[2];
        const mode = pl[8];
        const delay = pl[9] | (pl[10] << 8);
        this.socdPairs.set(a, { a, b, mode, delay });
        this.socdPairs.set(b, { a, b, mode, delay });
        this.setField(a, FIELD.mode, (this.getField(a, FIELD.mode) & 0xf0) | ADV.socd);
        this.setField(b, FIELD.mode, (this.getField(b, FIELD.mode) & 0xf0) | ADV.socd);
        this.setField(a, FIELD.action1, b);
        this.setField(b, FIELD.action1, a);
        return [aulaReply(CMD.socd, [0])];
      }
      const pair = this.socdPairs.get(a) ?? { a: 0, b: 0, mode: 0, delay: 0 };
      const resp = new Uint8Array(11);
      resp[1] = pair.a;
      resp[2] = pair.b;
      resp[8] = pair.mode;
      resp[9] = pair.delay & 0xff;
      resp[10] = (pair.delay >> 8) & 0xff;
      return [aulaReply(CMD.socd, resp)];
    }

    return [];
  }
}

const FAST_TIMING = { replyTimeoutMs: 80, ackTimeoutMs: 40, drainTimeoutMs: 40 };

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
const wait = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));
const keyCode = (id: string) => def.layout.flat().find((k) => k.id === id)!.code as number;

// ---- 1. Lifecycle & capability gating ---------------------------------------

{
  const boot = new MockAulaTransport(def);
  boot.bootloader = true;
  const d = new AulaDriver(def, boot, core, FAST_TIMING);
  await rejects("1a. open() refuses bootloader mode", () => d.open());

  const oldFw = new MockAulaTransport(def);
  oldFw.protocolVersion = [1, 0, 0];
  const dOld = new AulaDriver(def, oldFw, core, FAST_TIMING);
  await dOld.open();
  check("1b. protocol 1.0.0 removes deadzones and skips switch list", !dOld.has("deadzones") && dOld.switchTypes.length === 0);
  await dOld.close();
}

const mock = new MockAulaTransport(def);
mock.emitUnrelatedNoise = true;
const driver = new AulaDriver(def, mock, core, FAST_TIMING);
await driver.open();
check("1c. open() populates model, protocol, switches", driver.info().Model === "WIN68HE MAX" && driver.switchTypes.length === 3);

// ---- 2. Validation before reading modes (zero I/O on bad input) -------------

{
  const sentBefore = mock.sent.length;
  // Actuation limits: min=0.1, max=3.4; RT limits: rtMin=0.01, rtMax=3.4
  await rejects("2a. setActuation rejects NaN", () => driver.setActuation(["a"], Number.NaN));
  await rejects("2b. setActuation rejects Infinity", () => driver.setActuation(["a"], Number.POSITIVE_INFINITY));
  await rejects("2c. setActuation rejects -Infinity", () => driver.setActuation(["a"], Number.NEGATIVE_INFINITY));
  await rejects("2d. setActuation rejects below travel.min (0.05 < 0.1)", () => driver.setActuation(["a"], 0.05));
  await rejects("2e. setActuation rejects above travel.max (3.41 > 3.4)", () => driver.setActuation(["a"], 3.41));
  await rejects("2f. setActuation rejects unknown key in batch", () => driver.setActuation(["a", "no_such_key"], 1.5));

  await rejects("2g. setRapidTrigger rejects NaN press", () => driver.setRapidTrigger(["a"], { enabled: true, press: Number.NaN }));
  await rejects("2h. setRapidTrigger rejects Infinity release", () => driver.setRapidTrigger(["a"], { enabled: true, release: Number.POSITIVE_INFINITY }));
  await rejects("2i. setRapidTrigger rejects below rtMin (0.005)", () => driver.setRapidTrigger(["a"], { enabled: true, press: 0.005 }));
  await rejects("2j. setRapidTrigger rejects above rtMax (3.5)", () => driver.setRapidTrigger(["a"], { enabled: true, release: 3.5 }));
  await rejects("2k. setRapidTrigger rejects bad press even when enabled=false", () => driver.setRapidTrigger(["a"], { enabled: false, press: 9.9 }));
  await rejects("2l. setRapidTrigger rejects unknown key in batch", () => driver.setRapidTrigger(["a", "nope"], { enabled: true, press: 0.2 }));

  await rejects("2m. setDeadzones rejects release point", () => driver.setDeadzones(["a"], { release: 1.0 }));
  await rejects("2n. setDeadzones rejects NaN top", () => driver.setDeadzones(["a"], { top: Number.NaN }));
  await rejects("2o. setDeadzones rejects out-of-range bottom (1.5)", () => driver.setDeadzones(["a"], { bottom: 1.5 }));
  await rejects("2p. setDeadzones rejects unknown key", () => driver.setDeadzones(["a", "nope"], { top: 0.2 }));
  await rejects("2q. setSwitchType rejects invalid switch id", () => driver.setSwitchType(["a"], 99));
  await rejects("2r. clearAdvancedKey rejects unknown key", () => driver.clearAdvancedKey("nope"));

  check("2s. zero HID reports sent on any invalid input", mock.sent.length === sentBefore,
    `sent ${mock.sent.length - sentBefore} reports`);

  // RT accepts 0.01 mm (below actuation min 0.1 mm, valid within rtMin=0.01..3.4)
  await driver.setRapidTrigger(["a"], { enabled: true, press: 0.01, release: 3.4 });
  check("2t. RT accepts rtMin=0.01 and rtMax=3.4",
    mock.getField(keyCode("a"), FIELD.rtPress) === 10 && mock.getField(keyCode("a"), FIELD.rtRelease) === 3400);

  // Preserve omitted RT fields
  await driver.setRapidTrigger(["a"], { enabled: true, press: 0.25 });
  check("2u. setRapidTrigger preserves omitted release",
    mock.getField(keyCode("a"), FIELD.rtPress) === 250 && mock.getField(keyCode("a"), FIELD.rtRelease) === 3400);
  await driver.setRapidTrigger(["a"], { enabled: true, release: 0.4 });
  check("2v. setRapidTrigger preserves omitted press",
    mock.getField(keyCode("a"), FIELD.rtPress) === 250 && mock.getField(keyCode("a"), FIELD.rtRelease) === 400);
  await driver.setRapidTrigger(["a"], { enabled: false });
  check("2w. setRapidTrigger disable preserves stored press/release",
    core.touchMode(mock.getField(keyCode("a"), FIELD.mode)) === TOUCH.perKey
    && mock.getField(keyCode("a"), FIELD.rtPress) === 250
    && mock.getField(keyCode("a"), FIELD.rtRelease) === 400);
}

// ---- 3. Concurrent mode updates (serialization in both orders) --------------

{
  // Order A: setRapidTrigger + setActuation from global mode, with advanced-key nibble intact
  const codeA = keyCode("a");
  mock.setField(codeA, FIELD.mode, (TOUCH.global << 4) | ADV.modTap);
  mock.setField(codeA, FIELD.actuation, 2000);
  mock.delayMs = 5;
  await Promise.all([
    driver.setRapidTrigger(["a"], { enabled: true, press: 0.2, release: 0.3 }),
    driver.setActuation(["a"], 1.5),
  ]);
  mock.delayMs = 0;
  const modeA = mock.getField(codeA, FIELD.mode);
  check("3a. concurrent [RT, actuation] keeps RT enabled, distance=1.5mm, adv nibble intact",
    core.touchMode(modeA) === TOUCH.rapidTrigger
    && core.advType(modeA) === ADV.modTap
    && mock.getField(codeA, FIELD.actuation) === 1500
    && mock.getField(codeA, FIELD.rtPress) === 200
    && mock.getField(codeA, FIELD.rtRelease) === 300,
    `mode=0x${modeA.toString(16)} act=${mock.getField(codeA, FIELD.actuation)}`);

  // Order B: setActuation + setRapidTrigger from global mode, with advanced-key nibble intact
  const codeS = keyCode("s");
  mock.setField(codeS, FIELD.mode, (TOUCH.global << 4) | ADV.toggle);
  mock.setField(codeS, FIELD.actuation, 2000);
  mock.delayMs = 5;
  await Promise.all([
    driver.setActuation(["s"], 1.8),
    driver.setRapidTrigger(["s"], { enabled: true, press: 0.15, release: 0.25 }),
  ]);
  mock.delayMs = 0;
  const modeS = mock.getField(codeS, FIELD.mode);
  check("3b. concurrent [actuation, RT] keeps RT enabled, distance=1.8mm, adv nibble intact",
    core.touchMode(modeS) === TOUCH.rapidTrigger
    && core.advType(modeS) === ADV.toggle
    && mock.getField(codeS, FIELD.actuation) === 1800,
    `mode=0x${modeS.toString(16)} act=${mock.getField(codeS, FIELD.actuation)}`);

  // Order C: clearAdvancedKey + setRapidTrigger concurrently (both orders)
  const codeD = keyCode("d");
  mock.setField(codeD, FIELD.mode, (TOUCH.global << 4) | ADV.modTap);
  mock.delayMs = 5;
  await Promise.all([
    driver.clearAdvancedKey("d"),
    driver.setRapidTrigger(["d"], { enabled: true }),
  ]);
  mock.delayMs = 0;
  const modeD = mock.getField(codeD, FIELD.mode);
  check("3c. concurrent [clearAdvancedKey, RT] clears adv nibble and enables RT",
    core.touchMode(modeD) === TOUCH.rapidTrigger && core.advType(modeD) === ADV.none,
    `mode=0x${modeD.toString(16)}`);

  const codeF = keyCode("f");
  mock.setField(codeF, FIELD.mode, (TOUCH.global << 4) | ADV.modTap);
  mock.delayMs = 5;
  await Promise.all([
    driver.setRapidTrigger(["f"], { enabled: true }),
    driver.clearAdvancedKey("f"),
  ]);
  mock.delayMs = 0;
  const modeF = mock.getField(codeF, FIELD.mode);
  check("3d. concurrent [RT, clearAdvancedKey] enables RT and clears adv nibble",
    core.touchMode(modeF) === TOUCH.rapidTrigger && core.advType(modeF) === ADV.none,
    `mode=0x${modeF.toString(16)}`);

  // setAdvancedKey calls clearAdvancedKeyUnlocked internally without deadlocking opQueue
  await driver.setAdvancedKey({ type: "mod_tap", key: "f", hold: 224, tap: 9, holdMs: 200 });
  const modeFAfter = mock.getField(codeF, FIELD.mode);
  check("3e. setAdvancedKey completes without deadlock and preserves touch mode",
    core.touchMode(modeFAfter) === TOUCH.rapidTrigger && core.advType(modeFAfter) === ADV.modTap,
    `mode=0x${modeFAfter.toString(16)}`);
}

// Pause the snapshot at the first actuation batch and edit keys in different batches.
{
  const t = new MockAulaTransport(def);
  const d = new AulaDriver(def, t, core, FAST_TIMING);
  await d.open();
  const first = d.keyIds[0], last = d.keyIds.at(-1)!;
  const between = new Promise<PendingSend>(resolve => {
    t.intercept = p => {
      if (p.cmd !== CMD.key || !p.replies[0].some((v, i) => i >= 6 && (i - 6) % 4 === 0 && v === FIELD.actuation)) return false;
      t.intercept = null;
      resolve(p);
      return true;
    };
  });
  const read = d.getKeySettings();
  const held = await between;
  const write = d.setActuation([first, last], 1.75);
  await Promise.resolve();
  held.deliver();
  const [snapshot] = await Promise.all([read, write]);
  check("snapshot reads both keys before the actuation update", snapshot[first].actuation === 2 && snapshot[last].actuation === 2,
    JSON.stringify([snapshot[first].actuation, snapshot[last].actuation]));
  await d.close();
}

// ---- 4. Recovery after transport failure & reply timeout --------------------

{
  mock.failNextSend = new Error("simulated USB write error");
  await rejects("4a. transport send failure propagates", () => driver.setActuation(["a"], 2.0));
  await driver.setActuation(["a"], 2.1);
  check("4b. opQueue and exchange queue recover after send failure", mock.getField(keyCode("a"), FIELD.actuation) === 2100);
}

// A lost required response and an expired abort drain both leave ambiguous replies.
for (const abort of [false, true]) {
  const t = new MockAulaTransport(def);
  const d = new AulaDriver(def, t, core, FAST_TIMING);
  await d.open();
  const held: PendingSend[] = [];
  t.intercept = p => { held.push(p); return true; };
  t.lightingPayload[38] = abort ? 2 : 1;
  const ac = new AbortController();
  clock.timers.enable({ apis: ["setTimeout"] });
  try {
    const first = d.getLighting(ac.signal).catch(e => e);
    await new Promise(resolve => setImmediate(resolve));
    t.lightingPayload[38] = 4;
    const queued = d.getLighting().catch(e => e);
    if (abort) ac.abort();
    clock.timers.tick(abort ? FAST_TIMING.drainTimeoutMs : FAST_TIMING.replyTimeoutMs);
    const error = await first;
    check("4c. original failure is preserved", abort ? isAbortError(error) : error.message?.includes("0x18"));
    await new Promise(resolve => setImmediate(resolve));
    held[0].deliver();
    const result = await queued;
    check("4d. stale brightness cannot reach queued read", held.length === 1 &&
      result.message?.includes("reconnect"), JSON.stringify(result.settings?.brightness));
    t.intercept = null;
    const before = t.sent.length;
    await rejects("4e. subsequent read needs reconnect", () => d.getLighting());
    check("4f. no new sends or listeners", t.sent.length === before && t.listenerCount === 0);
    check("4g. unrelated command still works", !!(await d.getKeySettings()).esc);
  } finally {
    clock.timers.reset();
    await d.close();
  }
}
{
  const t = new MockAulaTransport(def);
  const d = new AulaDriver(def, t, core, FAST_TIMING);
  await d.open();
  t.lightingPayload[38] = 4;
  check("4h. fresh transport receives current brightness", (await d.getLighting()).settings.brightness === 4);
  await d.close();
}

// Generic requests share a command, but only replies with the same order can collide.
{
  const t = new MockAulaTransport(def);
  const ctx = new AulaContext(def, t, core, FAST_TIMING);
  t.dropNextReply = true;
  await rejects("4i. missing generic reply", () => ctx.value(ORDER.profile, PROFILES));
  await rejects("4j. different argument to the same order is still blocked",
    () => ctx.exchange(core.query(ORDER.profile, 1), { optional: true }));
  check("4k. different order remains usable", await ctx.value(ORDER.polling, 7) === t.pollingCode && t.sent.length === 2);
  await t.close();
}

// An optional ACK can be absent or arrive just after the write has resolved.
for (const late of [false, true]) {
  const t = new MockAulaTransport(def);
  const ctx = new AulaContext(def, t, core, FAST_TIMING);
  clock.timers.enable({ apis: ["setTimeout"] });
  try {
    let ack: PendingSend | undefined;
    t.intercept = p => { ack = p; return true; };
    const write = ctx.exchange(core.query(ORDER.winLock, 1), { optional: true });
    await new Promise(resolve => setImmediate(resolve));
    clock.timers.tick(FAST_TIMING.ackTimeoutMs);
    check("optional ACK timeout permits writes", await write === null);
    t.winLock = 0;
    const reads: PendingSend[] = [];
    t.intercept = p => { reads.push(p); return true; };
    const read = ctx.value(ORDER.winLock, 0xff);
    await new Promise(resolve => setImmediate(resolve));
    if (late) ack!.deliver();
    clock.timers.tick(FAST_TIMING.drainTimeoutMs);
    await new Promise(resolve => setImmediate(resolve));
    reads[0].deliver();
    check("missing or delayed ACK cannot replace the Win-lock read", await read === 0 && t.listenerCount === 0);
  } finally {
    clock.timers.reset();
    await t.close();
  }
}

// Late per-key write ACKs echo op=1 and can be discarded even outside the drain window.
{
  const t = new MockAulaTransport(def);
  const ctx = new AulaContext(def, t, core, FAST_TIMING);
  const code = keyCode("esc");
  let ack: PendingSend | undefined;
  t.intercept = p => { ack = p; return true; };
  await ctx.writeFields([{ key: code, field: FIELD.actuation, value: 1400 }]);
  t.setField(code, FIELD.actuation, 2000);
  t.intercept = () => { ack!.deliver(); return false; };
  const fields = await ctx.readFields([code], [FIELD.actuation]);
  check("write ACK cannot satisfy a per-key read", fields.get(code)?.get(FIELD.actuation) === 2000);
  await t.close();
}

// ---- 5. AbortSignal: before dispatch, while queued, between batches ---------

{
  // 5a. Pre-aborted signal on every public read: zero I/O, zero listeners
  const pre = new AbortController();
  pre.abort();
  const sentBefore = mock.sent.length;
  await rejects("5a1. getKeySettings pre-aborted", () => driver.getKeySettings(pre.signal), isAbortError);
  await rejects("5a2. telemetry pre-aborted", () => driver.telemetry(pre.signal), isAbortError);
  await rejects("5a3. getLighting pre-aborted", () => driver.getLighting(pre.signal), isAbortError);
  await rejects("5a4. getKeyColors pre-aborted", () => driver.getKeyColors(0, pre.signal), isAbortError);
  await rejects("5a5. getProfiles pre-aborted", () => driver.getProfiles(pre.signal), isAbortError);
  await rejects("5a6. getKeymap pre-aborted", () => driver.getKeymap(0, pre.signal), isAbortError);
  await rejects("5a7. getAdvancedKeys pre-aborted", () => driver.getAdvancedKeys(pre.signal), isAbortError);
  await rejects("5a8. getDeviceSettings pre-aborted", () => driver.getDeviceSettings(pre.signal), isAbortError);
  check("5a9. pre-aborted reads send zero reports and leave zero listeners",
    mock.sent.length === sentBefore && mock.listenerCount === 0);

  // 5b. Abort while queued behind an in-flight exchange
  let heldFirst: PendingSend | null = null;
  mock.intercept = (p) => {
    if (!heldFirst) { heldFirst = p; return true; }
    return false;
  };
  const sentBeforeQueue = mock.sent.length;
  const first = driver.getLighting();
  // Wait for both queues so `first` is dispatched on the wire
  await new Promise(resolve => setImmediate(resolve));
  const queuedAc = new AbortController();
  const second = driver.getDeviceSettings(queuedAc.signal);
  queuedAc.abort();
  await rejects("5b1. queued read rejects immediately on abort", () => second, isAbortError);
  // Now release the first request; the aborted second must never send any report.
  mock.intercept = null;
  heldFirst!.deliver();
  const firstRes = await first;
  check("5b2. first read finishes and aborted queued read sent zero reports",
    firstRes.settings.effect === 1 && mock.sent.length === sentBeforeQueue + 1 && mock.listenerCount === 0,
    `sent=${mock.sent.length - sentBeforeQueue} listeners=${mock.listenerCount}`);

  // 5c. Abort between multi-batch field reads (getKeySettings sends >14 records = multiple batches)
  const batchAc = new AbortController();
  let keyBatchCount = 0;
  mock.onSent = (cmd) => {
    if (cmd === CMD.key) {
      keyBatchCount++;
      if (keyBatchCount === 1) {
        // Abort right after the first batch reply arrives (before batch 2 is sent)
        setTimeout(() => batchAc.abort(), 0);
      }
    }
  };
  mock.delayMs = 0;
  // Wait: use intercept to deliver batch 1 cleanly then abort before batch 2
  mock.onSent = null;
  keyBatchCount = 0;
  mock.intercept = (p) => {
    if (p.cmd === CMD.key) {
      keyBatchCount++;
      if (keyBatchCount === 1) {
        queueMicrotask(() => {
          p.deliver();
          batchAc.abort();
        });
        return true;
      }
    }
    return false;
  };
  await rejects("5c1. multi-batch getKeySettings stops between batches on abort",
    () => driver.getKeySettings(batchAc.signal), isAbortError);
  mock.intercept = null;
  check("5c2. no second batch was sent after abort", keyBatchCount === 1 && mock.listenerCount === 0,
    `batches=${keyBatchCount} listeners=${mock.listenerCount}`);

  // 5d. Abort telemetry between half 1 and half 2 -> half 2 is never sent
  const halfAc = new AbortController();
  let telHalfCount = 0;
  mock.intercept = (p) => {
    if (p.cmd === CMD.telemetry) {
      telHalfCount++;
      if (telHalfCount === 1) {
        queueMicrotask(() => {
          p.deliver();
          halfAc.abort();
        });
        return true;
      }
    }
    return false;
  };
  await rejects("5d1. telemetry aborts between half 1 and half 2",
    () => driver.telemetry(halfAc.signal), isAbortError);
  mock.intercept = null;
  check("5d2. half 2 was never sent after abort", telHalfCount === 1 && mock.listenerCount === 0,
    `halves=${telHalfCount} listeners=${mock.listenerCount}`);
}

// ---- 6. Abort in-flight + late-reply isolation (same-command reads) ---------

{
  // Track timers created/cleared during abort + drain to prove zero leaked timers.
  const origSetTimeout = globalThis.setTimeout;
  const origClearTimeout = globalThis.clearTimeout;
  const activeTimers = new Set<ReturnType<typeof setTimeout>>();
  globalThis.setTimeout = ((fn: (...args: unknown[]) => void, ms?: number, ...args: unknown[]) => {
    const id = origSetTimeout((...a: unknown[]) => {
      activeTimers.delete(id);
      fn(...a);
    }, ms, ...args);
    activeTimers.add(id);
    return id;
  }) as typeof setTimeout;
  globalThis.clearTimeout = ((id: ReturnType<typeof setTimeout>) => {
    activeTimers.delete(id);
    origClearTimeout(id);
  }) as typeof clearTimeout;

  try {
    // 6a. Multi-report telemetry: abort after 1st of 3 reports; late reports 2 & 3 arrive;
    //     next telemetry read must NOT be poisoned and must return fresh values!
    const escCode = keyCode("esc");
    // esc is at matrix index 0 (row 0, col 0) in half 1
    mock.telemetryHalf1[0] = 1110; // stale value from aborted read
    let heldTel: PendingSend | null = null;
    mock.intercept = (p) => {
      if (p.cmd === CMD.telemetry && !heldTel) {
        heldTel = p;
        return true;
      }
      return false;
    };

    const telAc = new AbortController();
    const abortedTel = driver.telemetry(telAc.signal);
    await Promise.resolve();
    // Deliver only 1st of 3 reports, then abort
    heldTel!.deliverOne();
    telAc.abort();
    await rejects("6a1. telemetry aborts promptly after 1st report", () => abortedTel, isAbortError);

    // Immediately start a next same-command telemetry read with fresh keyboard data
    mock.telemetryHalf1[0] = 2750;
    const freshTelPromise = driver.telemetry();
    // Now deliver the late remaining 2 reports of the aborted first telemetry request!
    await wait(5);
    heldTel!.deliver();
    mock.intercept = null;

    const freshTel = await freshTelPromise;
    check("6a2. next telemetry gets fresh value (2.75 mm), not stale late reply (1.11 mm)",
      freshTel.esc === 2.75 && mock.listenerCount === 0 && activeTimers.size === 0,
      `got esc=${freshTel.esc} listeners=${mock.listenerCount} timers=${activeTimers.size}`);
    // Confirm escKeyCode sanity
    check("6a3. esc key present in telemetry", escCode === 41 && typeof freshTel.esc === "number");

    // 6b. Single-report same-command read (getLighting): abort before reply arrives;
    //     stale reply arrives late; next getLighting gets fresh state.
    mock.lightingPayload[38] = 1; // stale brightness 1
    let heldLight: PendingSend | null = null;
    mock.intercept = (p) => {
      if (p.cmd === CMD.prgb && !heldLight) {
        heldLight = p;
        return true;
      }
      return false;
    };
    const lightAc = new AbortController();
    const abortedLight = driver.getLighting(lightAc.signal);
    await new Promise(resolve => setImmediate(resolve));
    lightAc.abort();
    await rejects("6b1. in-flight getLighting aborts promptly", () => abortedLight, isAbortError);

    // Update lighting on the keyboard and issue next same-command read immediately
    mock.lightingPayload[38] = 4; // fresh brightness 4
    const freshLightPromise = driver.getLighting();
    // Late stale reply for the aborted read arrives
    await wait(5);
    heldLight!.deliver();
    mock.intercept = null;

    const freshLight = await freshLightPromise;
    check("6b2. next getLighting gets fresh brightness (4), not stale late reply (1)",
      freshLight.settings.brightness === 4 && mock.listenerCount === 0 && activeTimers.size === 0,
      `got brightness=${freshLight.settings.brightness} listeners=${mock.listenerCount} timers=${activeTimers.size}`);

    // 6c. Timeout after only the first of three reports, then inject both remaining parts.
    const lostAc = new AbortController();
    let partial: PendingSend | undefined;
    mock.intercept = p => { partial = p; return true; };
    const lostRead = driver.telemetry(lostAc.signal);
    await new Promise(resolve => setImmediate(resolve));
    partial!.deliverOne();
    lostAc.abort();
    await rejects("6c1. incomplete telemetry aborts promptly", () => lostRead, isAbortError);
    mock.intercept = null;
    await rejects("6c2. incomplete drain blocks another telemetry read", () => driver.telemetry(),
      e => e instanceof Error && e.message.includes("reconnect"));
    partial!.deliver();
    check("6c3. no leaked listeners or timers after drain timeout", mock.listenerCount === 0 && activeTimers.size === 0);

    // 6d. close() cancels a long pending drain immediately and cleans up its timer & listener.
    const slowMock = new MockAulaTransport(def);
    const slowDriver = new AulaDriver(def, slowMock, core, { replyTimeoutMs: 5000, ackTimeoutMs: 5000, drainTimeoutMs: 60_000 });
    await slowDriver.open();
    slowMock.intercept = () => true; // never replies
    const slowAc = new AbortController();
    const slowRead = slowDriver.getLighting(slowAc.signal);
    await new Promise(resolve => setImmediate(resolve));
    slowAc.abort();
    await rejects("6d1. slow in-flight read aborts immediately", () => slowRead, isAbortError);
    const t0 = Date.now();
    await slowDriver.close();
    check("6d2. close() cancels pending drain promptly with zero leaked timers/listeners",
      Date.now() - t0 < 200 && slowMock.closed && slowMock.listenerCount === 0 && activeTimers.size === 0,
      `elapsed=${Date.now() - t0}ms listeners=${slowMock.listenerCount} timers=${activeTimers.size}`);
  } finally {
    globalThis.setTimeout = origSetTimeout;
    globalThis.clearTimeout = origClearTimeout;
  }
}

// AULA lighting and settings must validate the entire patch before touching the device.
{
  const t = new MockAulaTransport(def);
  const d = new AulaDriver(def, t, core, FAST_TIMING);
  await d.open();
  const sent = t.sent.length;
  for (const bad of [
    { brightness: NaN }, { speed: 1.5 }, { effect: Infinity }, { option: 2 },
    { staticColor: 8 }, { effectColor: -1 }, { sleepMinutes: 300 }, { on: 1 as unknown as boolean },
  ]) {
    await rejects("invalid lighting " + Object.keys(bad), () => d.setLighting(bad));
  }
  await rejects("bad OS mode", () => d.setDeviceSettings({ osMode: "other" as "win" }));
  await rejects("bad Win lock", () => d.setDeviceSettings({ winLock: 1 as unknown as boolean }));
  await rejects("bad rate in combined patch", () => d.setDeviceSettings({ osMode: "mac", pollingRate: 9999 }));
  await rejects("invalid late lighting option fails before restoring actuation", () => importBackup(d, validateBackup({
    format: "kaekey-backup", version: 1, keyboardId: def.id, driver: def.driver,
    keys: { esc: { actuation: 1.4 } }, lighting: { option: 2 },
  })), e => e instanceof BackupValidationError && e.path === "lighting.option");
  check("invalid settings cause no I/O", t.sent.length === sent && t.isMac === 0 && t.winLock === 0);
  await d.close();
}

{
  const t = new MockAulaTransport(def);
  const d = new AulaDriver(def, t, core, FAST_TIMING);
  await d.open();
  const lock = () => d.setDeviceSettings({ winLock: true });
  await Promise.all([lock(), lock()]);
  check("overlapping Win-lock requests toggle only once", t.winLock === 1 &&
    t.sent.filter(r => r[2] === CMD.generic && r[4] === ORDER.winLock && r[5] === 1).length === 1);
  const result = await d.setDeviceSettings({ osMode: "mac", winLock: false, pollingRate: 2000 });
  check("polling change is last and signals reconnect", result?.reconnects === true && t.isMac === 1 &&
    t.winLock === 0 && t.sent.at(-1)?.[4] === ORDER.polling);
  await d.close();
}

for (const reverse of [false, true]) {
  const t = new MockAulaTransport(def);
  const d = new AulaDriver(def, t, core, FAST_TIMING);
  await d.open();
  const edits = [{ brightness: 1 }, { speed: 4 }];
  if (reverse) edits.reverse();
  const results = await Promise.allSettled(edits.map(change => d.setLighting(change)));
  check("concurrent lighting edits both complete", results.every(r => r.status === "fulfilled"));
  const { settings } = await d.getLighting();
  check("both lighting edits survive", settings.brightness === 1 && settings.speed === 4);

  // Pause the first takeover during read-back, then start a second live frame.
  let writes = 0;
  const verifying = new Promise<PendingSend>(resolve => {
    t.intercept = p => {
      if (p.cmd !== CMD.prgb) return false;
      if (p.report[4] === 1) writes++;
      else if (writes === 1) { t.intercept = null; resolve(p); return true; }
      return false;
    };
  });
  const first = d.rgbLiveSet({ a: [1, 2, 3] });
  const held = await verifying;
  const second = d.rgbLiveSet({ a: [4, 5, 6] });
  const change = d.setLighting({ brightness: 2 });
  held.deliver();
  await Promise.all([first, second, change]);
  check("live mode keeps takeover until release", t.lightingPayload[39] === 21);
  await d.rgbLiveRelease();
  check("release restores original effect plus edits made while live",
    t.lightingPayload[39] === 1 && t.lightingPayload[38] === 2 && t.lightingPayload[40] === 4);
  await d.close();
}

// Force three write/read-back mismatches and ensure the next queued edit can succeed.
{
  const t = new MockAulaTransport(def);
  const d = new AulaDriver(def, t, core, FAST_TIMING);
  await d.open();
  let attempts = 0;
  t.intercept = p => {
    if (p.cmd === CMD.prgb && p.report[4] === 1 && attempts < 3) {
      attempts++;
      t.lightingPayload[38] = 3;
    }
    return false;
  };
  const failed = d.setLighting({ brightness: 1 });
  const next = d.setLighting({ brightness: 2 });
  await rejects("write verification exhausts its retries", () => failed, e => String(e).includes("didn't accept"));
  await next;
  check("next lighting operation succeeds after failed verification", attempts === 3 && t.lightingPayload[38] === 2);
  await d.setLighting({ colors: [[1, 2, 3], [4, 5, 6]] });
  await d.setLighting({ colors: [[7, 8, 9]] });
  const palette = (await d.getLighting()).settings.colors;
  check("short palette edit preserves other slots", palette[0][0] === 7 && palette[1][0] === 4);
  await d.close();
}

// ---- 7. Live RGB takeover & close() cleanup ---------------------------------

{
  await driver.rgbLiveSet({ a: [255, 0, 0] });
  check("7a. rgbLiveSet switches lighting to custom takeover", mock.lightingPayload[39] === 21);
  await driver.close();
  check("7b. close() restores saved lighting and closes transport",
    mock.lightingPayload[39] === 1 && mock.closed && mock.listenerCount === 0);

  // If rgbLiveRelease fails during close(), transport.close() is still called.
  const failCloseMock = new MockAulaTransport(def);
  const failCloseDriver = new AulaDriver(def, failCloseMock, core, FAST_TIMING);
  await failCloseDriver.open();
  await failCloseDriver.rgbLiveSet({ a: [0, 255, 0] });
  failCloseMock.failNextSend = new Error("USB disconnected");
  await rejects("7c. close() surfaces rgbLiveRelease failure", () => failCloseDriver.close());
  check("7d. transport.close() still ran in finally despite release failure", failCloseMock.closed);
  const before = failCloseMock.sent.length;
  await failCloseDriver.close();
  check("failed close never repeats release", failCloseMock.sent.length === before);

}

// Close between takeover and verification while another live frame waits.
{
  const t = new MockAulaTransport(def);
  const d = new AulaDriver(def, t, core, { replyTimeoutMs: 60_000 });
  await d.open();
  const verification = new Promise<PendingSend>(resolve => {
    t.intercept = p => {
      if (p.cmd !== CMD.prgb || p.report[4] !== 0 || t.lightingPayload[39] !== 21) return false;
      resolve(p);
      return true;
    };
  });
  const frames = Promise.allSettled([d.rgbLiveSet({ a: [1, 2, 3] }), d.rgbLiveSet({ b: [4, 5, 6] })]);
  const stale = await verification;
  const before = t.sent.length;
  await d.close();
  check("close interrupts takeover and queued frame", (await frames).every(r => r.status === "rejected" && isAbortError(r.reason)));
  check("close sends one restore without waiting for stale verification",
    t.closed && t.listenerCount === 0 && t.sent.length === before + 1 && t.lightingPayload[39] === 1);
  const next = new MockAulaTransport(def);
  const fresh = new AulaDriver(def, next, core, FAST_TIMING);
  await fresh.open();
  next.lightingPayload[38] = 4;
  next.intercept = () => { stale.deliver(); return false; };
  const { settings } = await fresh.getLighting();
  check("stale verification cannot affect a new session", settings.brightness === 4 && settings.effect === 1 &&
    t.sent.length === before + 1);
  await fresh.close();
}

{
  const t = new MockAulaTransport(def);
  const d = new AulaDriver(def, t, core, FAST_TIMING);
  await d.open();
  await d.rgbLiveSet({ a: [1, 2, 3] });
  t.failNextSend = new Error("temporary release failure");
  await rejects("explicit release can fail", () => d.rgbLiveRelease());
  await d.rgbLiveRelease();
  check("explicit release remains retryable", t.lightingPayload[39] === 1);
  await d.rgbLiveSet({ a: [1, 2, 3] });
  t.send = () => new Promise(() => {});
  clock.timers.enable({ apis: ["setTimeout"] });
  try {
    const closing = d.close();
    await new Promise(resolve => setImmediate(resolve));
    clock.timers.tick(1000);
    await rejects("a hung restore is bounded", () => closing, e => String(e).includes("timed out"));
    await d.close();
    check("transport closes even when restoration hangs", t.closed && t.listenerCount === 0);
  } finally {
    clock.timers.reset();
  }
}

// Reject invalid late sections before applying the earlier actuation step.
{
  const t = new MockAulaTransport(def);
  const d = new AulaDriver(def, t, core, FAST_TIMING);
  await d.open();
  const palette = Array.from({ length: 8 }, (): [number, number, number] => [255, 0, 0]);
  const base = { format: "kaekey-backup", version: 1, keyboardId: def.id, driver: def.driver,
    keys: { esc: { actuation: 1.4 } } };
  for (const section of [
    { lighting: { colors: palette } },
    { advancedKeys: [{ type: "depth_duel", key: "a", other: "a" }] },
    { advancedKeys: [{ type: "multi_point", key: "q", codes: [4, 5, 6, 7], depths: [1, 1.5, 2, 3] }] },
  ]) {
    const start = t.sent.length;
    const bad = validateBackup({ ...base, ...section });
    await rejects("invalid target section " + JSON.stringify(section), () => importBackup(d, bad),
      e => e instanceof BackupValidationError && !!e.path?.startsWith(section.lighting ? "lighting.colors" : "advancedKeys[0]"));
    check("only palette discovery allowed", t.sent.slice(start).every(r => r[2] === CMD.prgb && r[4] === 0));
    check("invalid section leaves Escape untouched", t.getField(keyCode("esc"), FIELD.actuation) === 2000);
  }
  const sent = t.sent.length;
  await rejects("direct setter rejects eight colors", () => d.setLighting({ colors: palette }));
  await rejects("direct setter rejects non-byte channels", () => d.setLighting({ colors: [[256, 0, 0]] }));
  check("invalid direct palettes cause no I/O", t.sent.length === sent);
  await importBackup(d, validateBackup({ ...base, lighting: { colors: palette.slice(0, 7) } }));
  check("seven colors fit the AULA palette", (await d.getLighting()).settings.colors.every(c => c[0] === 255));
  await d.close();
}

// Disabled RT can have zero (unset) distances on the wire.
{
  const t = new MockAulaTransport(def);
  const d = new AulaDriver(def, t, core, FAST_TIMING);
  await d.open();
  t.setField(keyCode("esc"), FIELD.rtPress, 0);
  t.setField(keyCode("esc"), FIELD.rtRelease, 0);
  const snapshot = validateBackup(JSON.parse(JSON.stringify(await exportBackup(d))));
  await d.setRapidTrigger(["esc"], { enabled: true, press: 0.2, release: 0.4 });
  await importBackup(d, snapshot);
  const esc = (await d.getKeySettings()).esc;
  check("disabled RT round-trip leaves unset distances alone", !esc.rt && esc.rtPress === 0.2 && esc.rtRelease === 0.4);
  snapshot.keys!.esc.rt = true;
  const sent = t.sent.length;
  await rejects("enabled RT still rejects zero distances", () => importBackup(d, snapshot),
    (e) => e instanceof Error && e.message.includes("keys.esc.rtPress"));
  check("invalid RT fails before writes", t.sent.length === sent);
  await d.close();
}

// ---- 8. Demo -> AulaDriver backup round-trip & release-point support --------

{
  const demo = new DemoDriver(def);
  await demo.open();
  const escId = demo.keyIds[0];
  check("8a. AULA Demo sets releasePoint=false and omits release from settings",
    demo.releasePoint === false && (await demo.getKeySettings())[escId].release === undefined);
  await rejects("8b. AULA Demo rejects independent release in setDeadzones",
    () => demo.setDeadzones([escId], { release: 1.5 }));

  await demo.setActuation([escId], 1.75);
  await demo.setDeadzones([escId], { top: 0.2, bottom: 0.25 });
  await demo.setRapidTrigger([escId], { enabled: true, press: 0.25, release: 0.35 });

  const exported = validateBackup(JSON.parse(JSON.stringify(await exportBackup(demo))));
  check("8c. AULA Demo export omits independent release field", exported.keys?.[escId]?.release === undefined);

  const bkMock = new MockAulaTransport(def);
  const bkDriver = new AulaDriver(def, bkMock, core, FAST_TIMING);
  await bkDriver.open();
  const beforeEsc = (await bkDriver.getKeySettings())[escId];
  check("8d. AulaDriver starts with esc actuation 2.00 mm", beforeEsc.actuation === 2.0);

  const res = await importBackup(bkDriver, exported);
  const afterEsc = (await bkDriver.getKeySettings())[escId];
  check("8e. WIN68 HE MAX Demo backup restores cleanly into AulaDriver without warnings",
    res.warnings.length === 0
    && afterEsc.actuation === 1.75
    && afterEsc.topDeadzone === 0.2
    && afterEsc.bottomDeadzone === 0.25
    && afterEsc.rt === true
    && afterEsc.rtPress === 0.25
    && afterEsc.rtRelease === 0.35,
    JSON.stringify({ warnings: res.warnings, afterEsc }));

  // Legacy backup containing `release` alongside deadzones + RT release sensitivity
  const legacy = structuredClone(exported);
  legacy.keys![escId] = {
    actuation: 1.5,
    release: 1.1,
    topDeadzone: 0.3,
    bottomDeadzone: 0.15,
    rt: true,
    rtPress: 0.2,
    rtRelease: 0.4,
  };
  const legRes = await importBackup(bkDriver, legacy);
  const afterLegacy = (await bkDriver.getKeySettings())[escId];
  check("8f. legacy backup with release warns once and preserves actuation, deadzones, and RT release",
    legRes.warnings.length === 1
    && legRes.warnings[0].toLowerCase().includes("release")
    && afterLegacy.actuation === 1.5
    && afterLegacy.topDeadzone === 0.3
    && afterLegacy.bottomDeadzone === 0.15
    && afterLegacy.rt === true
    && afterLegacy.rtRelease === 0.4,
    JSON.stringify({ warnings: legRes.warnings, afterLegacy }));

  // Release-only change sends zero mutating packets and emits warning
  const sentBefore = bkMock.sent.length;
  const relOnlyRes = await importBackup(bkDriver, {
    format: "kaekey-backup",
    version: 1,
    exportedAt: "",
    keyboardId: def.id,
    keyboardName: def.name,
    driver: "aula",
    keys: { [escId]: { release: 1.25 } as unknown as (typeof legacy.keys)[string] },
  });
  check("8g. release-only backup on AULA sends zero writes and emits warning",
    bkMock.sent.length === sentBefore && relOnlyRes.warnings.length === 1,
    `sentDelta=${bkMock.sent.length - sentBefore} warnings=${JSON.stringify(relOnlyRes.warnings)}`);

  await bkDriver.close();
  await demo.close();
}

// ---- 9. Layer index & keymap batch validation (zero sends on invalid input) -

{
  const t = new MockAulaTransport(def);
  const d = new AulaDriver(def, t, core, FAST_TIMING);
  await d.open();
  const escId = d.keyIds[0];
  const escCode = keyCode(escId);
  const origLayer0Val = t.getField(escCode, FIELD.layer0);
  const sentBefore = t.sent.length;

  for (const badLayer of [-1, 1.5, Number.NaN, Number.POSITIVE_INFINITY, Number.NEGATIVE_INFINITY, d.layers]) {
    await rejects(`9a. getKeymap rejects invalid layer ${String(badLayer)}`, () => d.getKeymap(badLayer));
    await rejects(`9b. setKeymap rejects invalid layer ${String(badLayer)}`, () => d.setKeymap(badLayer, { [escId]: 4 }));
  }
  await rejects("9c. setKeymap rejects mixed valid/unknown key batch", () =>
    d.setKeymap(0, { [escId]: 99, __bogus__: 4 }));
  check("9d. invalid AULA keymap reads/writes perform zero HID sends and leave fields untouched",
    t.sent.length === sentBefore && t.getField(escCode, FIELD.layer0) === origLayer0Val,
    `sentDelta=${t.sent.length - sentBefore}`);

  // Valid first (0) and last (layers - 1) layers succeed
  await d.setKeymap(0, { [escId]: 42 });
  await d.setKeymap(d.layers - 1, { [escId]: 43 });
  const kmFirst = await d.getKeymap(0);
  const kmLast = await d.getKeymap(d.layers - 1);
  check("9e. valid first (0) and last (layers-1) AULA layers read and write cleanly",
    kmFirst[escId] === 42 && kmLast[escId] === 43,
    JSON.stringify({ first: kmFirst[escId], last: kmLast[escId] }));

  await d.close();
}

console.log(`aula driver: ${pass} passed, ${fails.length} failed`);
if (fails.length) {
  for (const f of fails) console.error("  FAIL", f);
  process.exit(1);
}
