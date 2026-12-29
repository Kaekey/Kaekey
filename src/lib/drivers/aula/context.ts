// Shared serialized request/reply I/O, per-key field access, and key maps for AULA HE drivers.

import type { AulaCore, KeyRecord, Request } from "../../core/aula-core.ts";
import { FIELD } from "../../core/aula-core.ts";
import type { ReportTransport } from "../../transport/types.ts";
import type { KeyboardDefinition } from "../../types.ts";
import { makeAbortError } from "../base.ts";
import { ACK_TIMEOUT_MS, BATCH, DRAIN_TIMEOUT_MS, REPLY_TIMEOUT_MS, chunks } from "./constants.ts";

export interface AulaTiming {
  replyTimeoutMs?: number;
  ackTimeoutMs?: number;
  drainTimeoutMs?: number;
}

export interface ExchangeOptions {
  optional?: boolean;
  signal?: AbortSignal;
}

export class AulaContext {
  readonly definition: KeyboardDefinition;
  readonly core: AulaCore;
  readonly transport: ReportTransport;
  readonly replyTimeoutMs: number;
  readonly ackTimeoutMs: number;
  readonly drainTimeoutMs: number;
  /** key id -> the keyboard's own matrix keycode (how CMD 0x23 and 0x2A address keys). */
  readonly code = new Map<string, number>();
  readonly idByCode = new Map<number, string>();
  /** key id -> matrix (row, col), from the keyboard's DEFKEY table (see loadMatrix). */
  readonly pos = new Map<string, [number, number]>();

  /** Serializes compound read-modify-write operations (e.g. FIELD.mode updates) around exchange(). */
  private opQueue: Promise<unknown> = Promise.resolve();
  /** Serializes individual HID request/reply exchanges on the wire. */
  private queue: Promise<unknown> = Promise.resolve();
  private activeDrainCancel: (() => void) | null = null;

  constructor(definition: KeyboardDefinition, transport: ReportTransport, core: AulaCore, timing: AulaTiming = {}) {
    this.definition = definition;
    this.transport = transport;
    this.core = core;
    this.replyTimeoutMs = timing.replyTimeoutMs ?? REPLY_TIMEOUT_MS;
    this.ackTimeoutMs = timing.ackTimeoutMs ?? ACK_TIMEOUT_MS;
    this.drainTimeoutMs = timing.drainTimeoutMs ?? DRAIN_TIMEOUT_MS;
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

  /** Stop waiting for any late reply from a previously aborted in-flight exchange (e.g. on close). */
  cancelPendingDrain() {
    this.activeDrainCancel?.();
  }

  // ---- request / reply ---------------------------------------------------------

  /** Send a request and collect its reply. Requests are strictly one at a time. An `optional`
   *  request (a write whose ack may be missing) resolves null instead of failing on timeout.
   *  When `signal` aborts an already-dispatched request, the caller rejects immediately with
   *  AbortError while the queue drains the remaining reply bytes (bounded by `drainTimeoutMs`)
   *  so late reports cannot corrupt the next same-command exchange. */
  exchange(req: Request, { optional = false, signal }: ExchangeOptions = {}): Promise<Uint8Array | null> {
    if (signal?.aborted) return Promise.reject(makeAbortError());

    return new Promise<Uint8Array | null>((resolveCaller, rejectCaller) => {
      let callerSettled = false;
      let started = false;

      const settleCaller = (v: Uint8Array | null, err?: Error) => {
        if (callerSettled) return;
        callerSettled = true;
        if (signal) signal.removeEventListener("abort", onQueuedAbort);
        err ? rejectCaller(err) : resolveCaller(v);
      };

      const onQueuedAbort = () => {
        if (started) return;
        settleCaller(null, makeAbortError());
      };
      if (signal) signal.addEventListener("abort", onQueuedAbort, { once: true });

      const run = () => new Promise<void>((releaseQueue) => {
        if (callerSettled || signal?.aborted) {
          settleCaller(null, makeAbortError());
          releaseQueue();
          return;
        }
        started = true;
        if (signal) signal.removeEventListener("abort", onQueuedAbort);

        const parts: Uint8Array[] = [];
        let got = 0;
        let wireDone = false;
        let draining = false;
        let timer: ReturnType<typeof setTimeout> | null = null;

        const clearTimer = () => {
          if (timer !== null) {
            clearTimeout(timer);
            timer = null;
          }
        };

        const finishWire = (v: Uint8Array | null, err?: Error) => {
          if (wireDone) return;
          wireDone = true;
          if (this.activeDrainCancel === cancelDrain) this.activeDrainCancel = null;
          off();
          clearTimer();
          if (signal) signal.removeEventListener("abort", onInFlightAbort);
          if (!draining) settleCaller(v, err);
          releaseQueue();
        };

        const cancelDrain = () => finishWire(null);

        const onInFlightAbort = () => {
          if (wireDone || draining) return;
          draining = true;
          if (signal) signal.removeEventListener("abort", onInFlightAbort);
          this.activeDrainCancel = cancelDrain;
          clearTimer();
          timer = setTimeout(() => finishWire(null), this.drainTimeoutMs);
          settleCaller(null, makeAbortError());
        };
        if (signal) signal.addEventListener("abort", onInFlightAbort, { once: true });

        const off = this.transport.onReport((data) => {
          if (wireDone) return;
          if (!parts.length && !this.core.matches(req, data)) return; // unrelated report
          parts.push(data);
          got += data.length;
          if (got >= req.replySize) {
            if (draining) {
              finishWire(null);
              return;
            }
            const all = new Uint8Array(got);
            let o = 0;
            for (const p of parts) { all.set(p, o); o += p.length; }
            finishWire(all);
          }
        });

        timer = setTimeout(
          () => optional
            ? finishWire(null)
            : finishWire(null, new Error(`keyboard didn't answer command 0x${req.cmd.toString(16)}`)),
          optional ? this.ackTimeoutMs : this.replyTimeoutMs,
        );

        try {
          this.transport.send(req.report).catch((e) => {
            finishWire(null, e instanceof Error ? e : new Error(String(e)));
          });
        } catch (e) {
          finishWire(null, e instanceof Error ? e : new Error(String(e)));
        }
      });

      const next = this.queue.then(run, run);
      this.queue = next.catch(() => undefined);
    });
  }

  /** A request whose reply is required. */
  async ask(req: Request, signal?: AbortSignal): Promise<Uint8Array> {
    return (await this.exchange(req, { signal }))!;
  }

  /** Value byte of a generic order's reply (polling code, Win/Mac flag, profile, Win-lock...). */
  async value(order: number, arg?: number, signal?: AbortSignal): Promise<number> {
    return this.core.decodeValue(await this.ask(this.core.query(order, arg), signal), order);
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
  async readFields(codes: number[], fields: number[], signal?: AbortSignal): Promise<Map<number, Map<number, number>>> {
    if (signal?.aborted) throw makeAbortError();
    const out = new Map<number, Map<number, number>>(codes.map((c) => [c, new Map()]));
    const wanted: KeyRecord[] = fields.flatMap((field) => codes.map((key) => ({ key, field, value: 0 })));
    for (const batch of chunks(wanted, BATCH)) {
      if (signal?.aborted) throw makeAbortError();
      for (const r of this.core.decodeKey(await this.ask(this.core.key(0, batch), signal))) out.get(r.key)?.set(r.field, r.value);
    }
    return out;
  }

  /** Saved by the keyboard right away. */
  async writeFields(records: KeyRecord[]) {
    for (const batch of chunks(records, BATCH)) await this.exchange(this.core.key(1, batch), { optional: true });
  }

  /** keycode -> mode field (touch mode high nibble, advanced-key type low nibble). */
  async modes(codes: number[], signal?: AbortSignal): Promise<Map<number, number>> {
    const f = await this.readFields(codes, [FIELD.mode], signal);
    return new Map(codes.map((c) => [c, f.get(c)?.get(FIELD.mode) ?? 0]));
  }
}
