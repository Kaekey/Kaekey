// Shared serialized feature-report I/O context and key-slot maps for Epomaker RY5088 drivers.

import { EpomakerCore, TOTAL_MATRIX_SLOTS } from "../../core/epomaker-core.ts";
import type { FeatureReportTransport } from "../../transport/types.ts";
import type { KeyboardDefinition } from "../../types.ts";
import { makeAbortError } from "../base.ts";
import { sleep } from "./constants.ts";

export interface EpomakerTiming {
  sendDelayMs?: number;
  readDelayMs?: number;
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
  readonly comboBurstSlots = new Set<number>();
  readonly sendDelayMs: number;
  readonly readDelayMs: number;
  readonly vendorSleepMs: number;
  readonly flashCommitMs: number;
  readonly livePacketDelayMs: number;
  readonly connectionLabel?: string;

  private queue: Promise<unknown> = Promise.resolve();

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
    this.vendorSleepMs = timing.vendorSleepMs ?? 100;
    this.flashCommitMs = timing.flashCommitMs ?? 250;
    this.livePacketDelayMs = timing.livePacketDelayMs ?? 2;
    this.connectionLabel = timing.connectionLabel;

    for (const k of definition.layout.flat()) {
      if (typeof k.slot !== "number" || k.slot < 0 || k.slot >= TOTAL_MATRIX_SLOTS) {
        throw new Error(`key "${k.id}" has no valid numeric "slot" (0..127) in ${definition.id}`);
      }
      this.slot.set(k.id, k.slot);
      this.idBySlot.set(k.slot, k.id);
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

  async readMagneticBulkRaw(subOp: number, signal?: AbortSignal): Promise<Uint8Array> {
    const pages = this.core.bulkPages(subOp);
    const out = new Uint8Array(pages * 64);
    for (let p = 0; p < pages; p++) {
      const reply = await this.queryRaw(this.core.getMagneticBulk(subOp, p), signal);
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

  slotOf(id: string): number {
    const s = this.slot.get(id);
    if (s == null) throw new Error(`unknown key "${id}"`);
    return s;
  }
}
