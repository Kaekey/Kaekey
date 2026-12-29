// Shared serialized request/reply I/O, per-key field access, and key maps for AULA HE drivers.

import type { AulaCore, KeyRecord, Request } from "../../core/aula-core.ts";
import { FIELD } from "../../core/aula-core.ts";
import type { ReportTransport } from "../../transport/types.ts";
import type { KeyboardDefinition } from "../../types.ts";
import { ACK_TIMEOUT_MS, BATCH, REPLY_TIMEOUT_MS, chunks } from "./constants.ts";

export interface AulaTiming {
  replyTimeoutMs?: number;
  ackTimeoutMs?: number;
}

export class AulaContext {
  readonly definition: KeyboardDefinition;
  readonly core: AulaCore;
  readonly transport: ReportTransport;
  readonly replyTimeoutMs: number;
  readonly ackTimeoutMs: number;
  /** key id -> the keyboard's own matrix keycode (how CMD 0x23 and 0x2A address keys). */
  readonly code = new Map<string, number>();
  readonly idByCode = new Map<number, string>();
  /** key id -> matrix (row, col), from the keyboard's DEFKEY table (see loadMatrix). */
  readonly pos = new Map<string, [number, number]>();

  /** Serializes compound read-modify-write operations (e.g. FIELD.mode updates) around exchange(). */
  private opQueue: Promise<unknown> = Promise.resolve();
  /** Serializes individual HID request/reply exchanges on the wire. */
  private queue: Promise<unknown> = Promise.resolve();

  constructor(definition: KeyboardDefinition, transport: ReportTransport, core: AulaCore, timing: AulaTiming = {}) {
    this.definition = definition;
    this.transport = transport;
    this.core = core;
    this.replyTimeoutMs = timing.replyTimeoutMs ?? REPLY_TIMEOUT_MS;
    this.ackTimeoutMs = timing.ackTimeoutMs ?? ACK_TIMEOUT_MS;
    for (const k of definition.layout.flat()) {
      if (typeof k.code !== "number") throw new Error(`key "${k.id}" has no numeric "code" in ${definition.id}`);
      this.code.set(k.id, k.code);
      this.idByCode.set(k.code, k.id);
    }
  }

  /** Serialize a multi-exchange read-modify-write operation without deadlocking exchange(). */
  serialize<T>(fn: () => Promise<T>): Promise<T> {
    const run = () => fn();
    const p = this.opQueue.then(run, run);
    this.opQueue = p.catch(() => undefined);
    return p;
  }

  // ---- request / reply ---------------------------------------------------------

  /** Send a request and collect its reply. Requests are strictly one at a time. An `optional`
   *  request (a write whose ack may be missing) resolves null instead of failing on timeout. */
  exchange(req: Request, { optional = false } = {}): Promise<Uint8Array | null> {
    const run = () => new Promise<Uint8Array | null>((resolve, reject) => {
      const parts: Uint8Array[] = [];
      let got = 0;
      const finish = (v: Uint8Array | null, err?: Error) => {
        off();
        clearTimeout(timer);
        err ? reject(err) : resolve(v);
      };
      const off = this.transport.onReport((data) => {
        if (!parts.length && !this.core.matches(req, data)) return; // unrelated report
        parts.push(data);
        got += data.length;
        if (got >= req.replySize) {
          const all = new Uint8Array(got);
          let o = 0;
          for (const p of parts) { all.set(p, o); o += p.length; }
          finish(all);
        }
      });
      const timer = setTimeout(() => optional ? finish(null)
        : finish(null, new Error(`keyboard didn't answer command 0x${req.cmd.toString(16)}`)),
        optional ? this.ackTimeoutMs : this.replyTimeoutMs);
      this.transport.send(req.report).catch((e) => finish(null, e));
    });
    const p = this.queue.then(run, run);
    this.queue = p.catch(() => undefined);
    return p;
  }

  /** A request whose reply is required. */
  async ask(req: Request): Promise<Uint8Array> {
    return (await this.exchange(req))!;
  }

  /** Value byte of a generic order's reply (polling code, Win/Mac flag, profile, Win-lock...). */
  async value(order: number, arg?: number): Promise<number> {
    return this.core.decodeValue(await this.ask(this.core.query(order, arg)), order);
  }

  // ---- keys --------------------------------------------------------------------

  codeOf(id: string): number {
    const c = this.code.get(id);
    if (c == null) throw new Error(`unknown key "${id}"`);
    return c;
  }

  /** Map every definition key to its matrix position (live RGB and telemetry address keys by it). */
  async loadMatrix() {
    const where = new Map<number, [number, number]>();
    for (const [a, b] of [[0, 1], [2, 3], [4, 5]]) {
      for (const [row, codes] of this.core.decodeDefkey(await this.ask(this.core.defkey(a, b)))) {
        codes.forEach((c, col) => { if (c) where.set(c, [row, col]); });
      }
    }
    const missing: string[] = [];
    for (const [id, c] of this.code) {
      const p = where.get(c);
      p ? this.pos.set(id, p) : missing.push(id);
    }
    if (missing.length) throw new Error(`this keyboard has no keys matching: ${missing.join(", ")} (wrong definition?)`);
  }

  // ---- per-key fields (CMD 0x23) -----------------------------------------------

  /** keycode -> field -> value, for every requested key and field. */
  async readFields(codes: number[], fields: number[]): Promise<Map<number, Map<number, number>>> {
    const out = new Map<number, Map<number, number>>(codes.map((c) => [c, new Map()]));
    const wanted: KeyRecord[] = fields.flatMap((field) => codes.map((key) => ({ key, field, value: 0 })));
    for (const batch of chunks(wanted, BATCH)) {
      for (const r of this.core.decodeKey(await this.ask(this.core.key(0, batch)))) out.get(r.key)?.set(r.field, r.value);
    }
    return out;
  }

  /** Saved by the keyboard right away. */
  async writeFields(records: KeyRecord[]) {
    for (const batch of chunks(records, BATCH)) await this.exchange(this.core.key(1, batch), { optional: true });
  }

  /** keycode -> mode field (touch mode high nibble, advanced-key type low nibble). */
  async modes(codes: number[]): Promise<Map<number, number>> {
    const f = await this.readFields(codes, [FIELD.mode]);
    return new Map(codes.map((c) => [c, f.get(c)?.get(FIELD.mode) ?? 0]));
  }
}
