// Shared serialized request/reply I/O, AbortSignal handling, and key index maps for SayoDevice drivers.

import type { AnalogKeyRecord, SayoDeviceCore, SayoRequest } from "../../core/sayodevice-core.ts";
import type { ReportTransport } from "../../transport/types.ts";
import type { KeyboardDefinition } from "../../types.ts";
import { makeAbortError } from "../base.ts";
import { REPLY_TIMEOUT_MS } from "./constants.ts";

export class SayoDeviceContext {
  readonly core: SayoDeviceCore;
  readonly transport: ReportTransport;
  readonly definition: KeyboardDefinition;
  /** key id -> 0-based SayoDevice analog key index (cmd 0x1c / 0x15). */
  readonly index = new Map<string, number>();
  readonly idByIndex = new Map<number, string>();

  private queue: Promise<unknown> = Promise.resolve();

  constructor(definition: KeyboardDefinition, transport: ReportTransport, core: SayoDeviceCore) {
    this.definition = definition;
    this.transport = transport;
    this.core = core;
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

  /** Send one request and wait for its matching Report ID 0x22 reply. Strictly one in flight. */
  ask(req: SayoRequest, signal?: AbortSignal): Promise<Uint8Array> {
    const run = () => new Promise<Uint8Array>((resolve, reject) => {
      if (signal?.aborted) { reject(makeAbortError()); return; }
      const finish = (v: Uint8Array | null, err?: Error) => {
        off();
        clearTimeout(timer);
        if (signal) signal.removeEventListener("abort", onAbort);
        err ? reject(err) : resolve(v!);
      };
      const onAbort = () => finish(null, makeAbortError());
      if (signal) signal.addEventListener("abort", onAbort, { once: true });
      const off = this.transport.onReport((data) => {
        if (!this.core.matches(req, data)) return; // ignore unsolicited push frames / unrelated reports
        finish(data);
      });
      const timer = setTimeout(
        () => finish(null, new Error(`keyboard didn't answer command 0x${req.cmd.toString(16)}`)),
        REPLY_TIMEOUT_MS,
      );
      this.transport.send(req.report).catch((e) => finish(null, e instanceof Error ? e : new Error(String(e))));
    });
    const p = this.queue.then(run, run);
    this.queue = p.catch(() => undefined);
    return p;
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
