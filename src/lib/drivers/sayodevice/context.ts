// Shared serialized request/reply I/O, AbortSignal cancellation with bounded late-reply draining,
// and key index maps for SayoDevice v2 drivers.

import type { AnalogKeyRecord, SayoDeviceCore, SayoRequest } from "../../core/sayodevice-core.ts";
import type { ReportTransport } from "../../transport/types.ts";
import type { KeyboardDefinition } from "../../types.ts";
import { makeAbortError } from "../base.ts";
import { DriverSession } from "../session.ts";
import { DRAIN_TIMEOUT_MS, REPLY_TIMEOUT_MS } from "./constants.ts";

export interface SayoDeviceTiming {
  replyTimeoutMs?: number;
  drainTimeoutMs?: number;
}

function requestIdentity(req: Pick<SayoRequest, "cmd" | "index">): string {
  return `${req.cmd}:${req.index}`;
}

export class SayoDeviceContext {
  readonly core: SayoDeviceCore;
  readonly transport: ReportTransport;
  readonly definition: KeyboardDefinition;
  /** key id -> 0-based SayoDevice analog key index (cmd 0x1c / 0x15). */
  readonly index = new Map<string, number>();
  readonly idByIndex = new Map<number, string>();

  private readonly replyTimeoutMs: number;
  private readonly drainTimeoutMs: number;
  readonly session = new DriverSession();

  constructor(
    definition: KeyboardDefinition,
    transport: ReportTransport,
    core: SayoDeviceCore,
    timing: SayoDeviceTiming = {},
  ) {
    this.definition = definition;
    this.transport = transport;
    this.core = core;
    this.replyTimeoutMs = timing.replyTimeoutMs ?? REPLY_TIMEOUT_MS;
    this.drainTimeoutMs = timing.drainTimeoutMs ?? DRAIN_TIMEOUT_MS;
    for (const k of definition.layout.flat()) {
      if (typeof k.index !== "number" || !Number.isInteger(k.index) || k.index < 0 || k.index > 255) {
        throw new Error(`key "${k.id}" has no valid integer "index" in ${definition.id}`);
      }
      this.index.set(k.id, k.index);
      this.idByIndex.set(k.index, k.id);
    }
  }

  /** Resolve a key id from the definition, throwing on unknown ids. */
  indexOf(id: string): number {
    const idx = this.index.get(id);
    if (idx == null) throw new Error(`unknown key "${id}"`);
    return idx;
  }

  /** Serialize a multi-step operation (e.g. read-modify-write + SaveAll) end-to-end.
   *  Never call `serialize()` recursively from inside an already-serialized callback. */
  serialize<T>(fn: () => Promise<T>, signal?: AbortSignal): Promise<T> {
    return this.session.serialize(fn, signal);
  }

  /**
   * Send one request and wait for its matching Report ID 0x22 reply. Strictly one in flight.
   *
   * Cancellation semantics:
   * - Pre-aborted or queued aborts reject immediately with `AbortError` and send nothing.
   * - In-flight aborts reject the caller promptly with `AbortError` while holding the wire queue
   *   for up to `drainTimeoutMs` so a late matching reply is consumed instead of satisfying the
   *   next request with the same `(cmd, index)`.
   * - A reply timeout or expired drain blocks that command and index until reconnect.
   */
  async ask(req: SayoRequest, signal?: AbortSignal): Promise<Uint8Array> {
    const command = `0x${req.cmd.toString(16)} (index ${req.index})`;
    return (await this.session.exchange(this.transport, {
      report: req.report,
      identity: requestIdentity(req),
      signal,
      replyTimeoutMs: this.replyTimeoutMs,
      drainTimeoutMs: this.drainTimeoutMs,
      collect: (data) => (this.core.matches(req, data) ? data : null),
      timeoutError: () => new Error(`keyboard didn't answer command ${command}`),
      desyncError: () => new Error(`SayoDevice command ${command} lost synchronization, reconnect the device`),
    }))!;
  }

  async readAnalogKey(keyIndex: number, signal?: AbortSignal): Promise<AnalogKeyRecord> {
    if (signal?.aborted) throw makeAbortError();
    const reply = await this.ask(this.core.getAnalogKey2(keyIndex), signal);
    return this.core.decodeAnalogKey2(reply, keyIndex);
  }

  async writeAnalogKey(keyIndex: number, record: AnalogKeyRecord): Promise<AnalogKeyRecord> {
    const reply = await this.ask(this.core.setAnalogKey2(keyIndex, record));
    return this.core.decodeAnalogKey2(reply, keyIndex);
  }

  async saveAll(): Promise<void> {
    const reply = await this.ask(this.core.saveAll());
    this.core.decodeSaveAll(reply);
  }
}
