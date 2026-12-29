// Shared serialized request/reply I/O, AbortSignal handling, and key index maps for SayoDevice drivers.

import type { AnalogKeyRecord, SayoDeviceCore, SayoRequest } from "../../core/sayodevice-core.ts";
import type { ReportTransport } from "../../transport/types.ts";
import type { KeyboardDefinition } from "../../types.ts";
import { makeAbortError } from "../base.ts";
import { SerialQueue } from "../shared.ts";
import { REPLY_TIMEOUT_MS } from "./constants.ts";

export class SayoDeviceContext {
  readonly core: SayoDeviceCore;
  readonly transport: ReportTransport;
  readonly definition: KeyboardDefinition;
  /** key id -> 0-based SayoDevice analog key index (cmd 0x1c / 0x15). */
  readonly index = new Map<string, number>();
  readonly idByIndex = new Map<number, string>();

  private readonly wireQueue = new SerialQueue();
  /** Outer operation queue serializing compound read-modify-write + SaveAll sequences.
   *  Separate from `wireQueue` so compound operations never deadlock on their own inner `ask()` calls. */
  private readonly opQueue = new SerialQueue();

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

  /** Serialize a multi-step operation (e.g. read-modify-write + SaveAll) end-to-end.
   *  Never call `serialize()` recursively from inside an already-serialized callback. */
  serialize<T>(fn: () => Promise<T>, signal?: AbortSignal): Promise<T> {
    return this.opQueue.enqueue(fn, signal);
  }

  /** Send one request and wait for its matching Report ID 0x22 reply. Strictly one in flight. */
  ask(req: SayoRequest, signal?: AbortSignal): Promise<Uint8Array> {
    return this.wireQueue.enqueue(() => new Promise<Uint8Array>((resolve, reject) => {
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
    }), signal);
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
