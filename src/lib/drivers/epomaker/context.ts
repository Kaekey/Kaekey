// Shared serialized feature-report I/O context and key-slot maps for Epomaker RY5088 drivers.

import { EpomakerCore, TOTAL_MATRIX_SLOTS } from "../../core/epomaker-core.ts";
import type { FeatureReportTransport } from "../../transport/types.ts";
import type { KeyboardDefinition } from "../../types.ts";
import { makeAbortError } from "../base.ts";
import { sleep } from "./constants.ts";

function isExactPacketEcho(reply: Uint8Array, req: Uint8Array): boolean {
  if (reply.length < 64 || req.length < 64) return false;
  for (let i = 0; i < 64; i++) {
    if (reply[i] !== req[i]) return false;
  }
  return true;
}

export interface EpomakerTiming {
  sendDelayMs?: number;
  readDelayMs?: number;
  telemetrySendDelayMs?: number;
  telemetryReadDelayMs?: number;
  vendorSleepMs?: number;
  flashCommitMs?: number;
  livePacketDelayMs?: number;
  connectionLabel?: string;
}

export class EpomakerContext {
  readonly core: EpomakerCore;
  readonly transport: FeatureReportTransport;
  readonly slot = new Map<string, number>();
  readonly sync = new Map<string, number[]>();
  readonly idBySlot = new Map<number, string>();
  readonly defaultCode = new Map<number, number>();
  /** Non-empty 64-byte live-travel pages (each page covers 32 slots, 2 bytes/slot). */
  readonly liveTravelPages: readonly number[];
  readonly keysByTravelPage: ReadonlyMap<number, readonly [string, number][]>;
  readonly sendDelayMs: number;
  readonly readDelayMs: number;
  readonly telemetrySendDelayMs: number;
  readonly telemetryReadDelayMs: number;
  readonly vendorSleepMs: number;
  readonly flashCommitMs: number;
  readonly livePacketDelayMs: number;
  readonly connectionLabel?: string;

  private queue: Promise<unknown> = Promise.resolve();
  private readonly comboKey: string;
  /** Key used before the rename to Kaekey; read once and migrated. */
  private readonly legacyComboKey: string;
  private combos: Record<number, number[]> | null = null;
  /**
   * True when the firmware's global SUBOP 252 write-staging RAM buffer is known to match the last
   * committed table (deep sleep zeroes it, which is harmless). False on a new session or after an
   * aborted batch, so partial writes re-stage zero slots too and never leak uncommitted bytes.
   */
  switchStagingSynced = false;

  constructor(
    definition: KeyboardDefinition,
    transport: FeatureReportTransport,
    core: EpomakerCore,
    timing: EpomakerTiming = {},
  ) {
    this.transport = transport;
    this.core = core;
    this.sendDelayMs = timing.sendDelayMs ?? 10;
    this.readDelayMs = timing.readDelayMs ?? 10;
    // Live travel (0xE5 sub_op=0x09) reads directly from MCU RAM rather than flash, so it needs
    // far less settling time than general flash/EEPROM queries.
    this.telemetrySendDelayMs = timing.telemetrySendDelayMs ?? 0;
    this.telemetryReadDelayMs = timing.telemetryReadDelayMs ?? Math.min(2, this.readDelayMs);
    this.vendorSleepMs = timing.vendorSleepMs ?? 100;
    this.flashCommitMs = timing.flashCommitMs ?? 250;
    this.livePacketDelayMs = timing.livePacketDelayMs ?? 2;
    this.connectionLabel = timing.connectionLabel;
    this.comboKey = `kaekey.epomaker.comboBurst.${definition.id}`;
    this.legacyComboKey = `viber.epomaker.comboBurst.${definition.id}`;

    const byPage = new Map<number, [string, number][]>();
    for (const k of definition.layout.flat()) {
      if (typeof k.slot !== "number" || k.slot < 0 || k.slot >= TOTAL_MATRIX_SLOTS) {
        throw new Error(`key "${k.id}" has no valid numeric "slot" (0..127) in ${definition.id}`);
      }
      this.slot.set(k.id, k.slot);
      this.idBySlot.set(k.slot, k.id);
      const page = k.slot >> 5;
      const list = byPage.get(page);
      if (list) list.push([k.id, k.slot]);
      else byPage.set(page, [[k.id, k.slot]]);
      if (typeof k.code === "number") this.defaultCode.set(k.slot, k.code & 0xff);

      const rawSync = k.sync;
      const syncIndices = rawSync == null
        ? [k.slot]
        : (Array.isArray(rawSync) ? rawSync : [rawSync]);
      if (!syncIndices.length || syncIndices.some((v) => typeof v !== "number" || v < 0 || v >= TOTAL_MATRIX_SLOTS)) {
        throw new Error(`key "${k.id}" has invalid "sync" index in ${definition.id}`);
      }
      this.sync.set(k.id, syncIndices as number[]);
    }
    this.liveTravelPages = [...byPage.keys()].sort((a, b) => a - b);
    this.keysByTravelPage = byPage;
  }

  private checkAborted(signal?: AbortSignal) {
    if (signal?.aborted) throw makeAbortError();
  }

  serialize<T>(fn: () => Promise<T>, signal?: AbortSignal): Promise<T> {
    if (signal?.aborted) return Promise.reject(makeAbortError());
    const run = () => {
      this.checkAborted(signal);
      return fn();
    };
    const p = this.queue.then(run, run);
    this.queue = p.catch(() => undefined);
    return p;
  }

  async sendRaw(packet: Uint8Array, delayMs = this.sendDelayMs) {
    if (delayMs > 0) await sleep(delayMs);
    await this.transport.sendFeature(packet);
  }

  async queryRaw(packet: Uint8Array, signal?: AbortSignal): Promise<Uint8Array> {
    // Check abort only before starting a send+receive pair so we never leave an orphan reply in flight.
    this.checkAborted(signal);
    await this.sendRaw(packet);
    if (this.readDelayMs > 0) await sleep(this.readDelayMs);
    return this.transport.receiveFeature();
  }

  /** Fast RAM-read query for live travel telemetry, with echo-retry if the MCU was momentarily busy. */
  async queryTelemetryRaw(packet: Uint8Array, signal?: AbortSignal): Promise<Uint8Array> {
    for (let attempt = 0; attempt < 3; attempt++) {
      this.checkAborted(signal);
      await this.sendRaw(packet, this.telemetrySendDelayMs);
      const waitMs = attempt === 0
        ? this.telemetryReadDelayMs
        : Math.max(4, this.telemetryReadDelayMs * 2);
      if (waitMs > 0) await sleep(waitMs);
      const reply = await this.transport.receiveFeature();
      if (!isExactPacketEcho(reply, packet) || attempt === 2) return reply;
    }
    return this.transport.receiveFeature();
  }

  async readMagneticBulkRaw(subOp: number, signal?: AbortSignal): Promise<Uint8Array> {
    const pages = this.core.bulkPages(subOp);
    const out = new Uint8Array(pages * 64);
    for (let p = 0; p < pages; p++) {
      const req = this.core.getMagneticBulk(subOp, p);
      let reply: Uint8Array | null = null;
      for (let attempt = 0; attempt < 4; attempt++) {
        const cand = await this.queryRaw(req, signal);
        if (!isExactPacketEcho(cand, req)) {
          reply = cand;
          break;
        }
        if (attempt < 3 && this.vendorSleepMs > 0) await sleep(Math.min(60, this.vendorSleepMs));
      }
      if (!reply) {
        throw new Error(`keyboard echoed 0xE5 bulk read (sub-op ${subOp}, page ${p}) — device busy`);
      }
      out.set(reply.subarray(0, 64), p * 64);
    }
    return out;
  }

  async readMatrixPagesRaw(profile: number, layer: number, signal?: AbortSignal): Promise<Uint8Array> {
    const flat = new Uint8Array(8 * 64);
    for (let p = 0; p < 8; p++) {
      const reply = await this.queryRaw(this.core.getKeyMatrix(profile, layer, p), signal);
      flat.set(reply.subarray(0, 64), p * 64);
    }
    return flat;
  }

  async readFnPagesRaw(sysCode: number, fnLayer: number, signal?: AbortSignal): Promise<Uint8Array> {
    const flat = new Uint8Array(8 * 64);
    for (let p = 0; p < 8; p++) {
      const reply = await this.queryRaw(this.core.getFnMatrix(sysCode, fnLayer, p), signal);
      flat.set(reply.subarray(0, 64), p * 64);
    }
    return flat;
  }

  // ---- Combo Burst bookkeeping ------------------------------------------------
  // A 2-key Combo Burst is stored on layer 0 as [0, a, b, 0]: the same bytes as a modifier remap
  // (mask, key). Only the write's length byte differs, and it can't be read back. So the driver
  // remembers which keys it made Combo Bursts, per profile, and keeps that in localStorage when it's
  // available so it survives a reload. Keys it doesn't know about are read as remaps: misreading a
  // remap as a combo would let "clear" reset a real remap to the default key.

  private comboMap(): Record<number, number[]> {
    if (!this.combos) {
      this.combos = {};
      try {
        const ls = globalThis.localStorage;
        let raw = ls?.getItem(this.comboKey);
        if (raw == null) {
          raw = ls?.getItem(this.legacyComboKey);
          if (raw != null) { ls?.setItem(this.comboKey, raw); ls?.removeItem(this.legacyComboKey); }
        }
        if (raw) this.combos = JSON.parse(raw) as Record<number, number[]>;
      } catch { /* storage unavailable or corrupt: start empty */ }
    }
    return this.combos;
  }

  isComboBurst(profile: number, slot: number): boolean {
    return this.comboMap()[profile]?.includes(slot) ?? false;
  }

  /** Record (or forget) that `slot` holds a Combo Burst on `profile`. Returns whether it was one. */
  markComboBurst(profile: number, slot: number, on: boolean): boolean {
    const map = this.comboMap();
    const set = new Set(map[profile] ?? []);
    const was = set.has(slot);
    if (on) set.add(slot); else set.delete(slot);
    if (was === on) return was;
    if (set.size) map[profile] = [...set].sort((a, b) => a - b); else delete map[profile];
    try { globalThis.localStorage?.setItem(this.comboKey, JSON.stringify(map)); } catch { /* best effort */ }
    return was;
  }

  /** Layer-0 slot bytes hold a Combo Burst: 3 keys (b3 set) or a 2-key combo this driver recorded. */
  holdsComboBurst(profile: number, slot: number, b0: number, b1: number, b2: number, b3: number): boolean {
    return b0 === 0 && b1 !== 0 && b2 !== 0 && (b3 !== 0 || this.isComboBurst(profile, slot));
  }

  slotOf(id: string): number {
    const s = this.slot.get(id);
    if (s == null) throw new Error(`unknown key "${id}"`);
    return s;
  }
}
