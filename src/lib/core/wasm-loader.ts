// Shared WebAssembly core loading, ABI/export validation, and memory-growth-safe buffer views.
// Keeps ABI versions, error subclasses, and framing local to each protocol core.

export type WasmFn = (...args: number[]) => number;
export type WasmExports = Record<string, WasmFn> & { memory: WebAssembly.Memory };
export type WasmSource = string | URL | BufferSource;

export interface WasmLoadSpec {
  /** Human label used in diagnostic messages (e.g. "protocol core", "epomaker core"). */
  label: string;
  /** Expected return value of `abi_version()`. */
  abiVersion: number;
  /** Required function exports in addition to `memory`. */
  requiredExports: readonly string[];
  /** Optional minimum `buf_size()` required by this core. */
  minBufSize?: number;
  /** Family-specific error factory so each core retains its own error subclass. */
  makeError: (message: string) => Error;
}

export interface LoadedWasmCore {
  readonly exports: WasmExports;
  readonly bufSize: number;
  /** Fresh Uint8Array view over linear memory (remains valid after WebAssembly.Memory.grow()). */
  view(ptr: number, len: number): Uint8Array;
}

/** Load a sans-I/O WASM protocol core from a URL or BufferSource and validate its exports & ABI. */
export async function loadWasmCore(source: WasmSource, spec: WasmLoadSpec): Promise<LoadedWasmCore> {
  let bytes: BufferSource;
  if (typeof source === "string" || source instanceof URL) {
    const res = await fetch(source);
    if (!res.ok) throw spec.makeError(`failed to fetch ${spec.label} (${res.status})`);
    bytes = await res.arrayBuffer();
  } else {
    bytes = source;
  }
  const { instance } = await WebAssembly.instantiate(bytes, {});
  const exports = instance.exports as unknown as WasmExports;
  const missing = spec.requiredExports.filter((n) => typeof exports[n] !== "function");
  if (missing.length || !(exports.memory instanceof WebAssembly.Memory)) {
    throw spec.makeError(`${spec.label} is missing exports: ${missing.join(", ") || "memory"}`);
  }
  const v = exports.abi_version();
  if (v !== spec.abiVersion) {
    throw spec.makeError(`${spec.label} ABI ${v}, expected ${spec.abiVersion}`);
  }
  const bufSize = exports.buf_size();
  if (spec.minBufSize != null && bufSize < spec.minBufSize) {
    throw spec.makeError(`${spec.label} buf_size ${bufSize} < ${spec.minBufSize}`);
  }
  return {
    exports,
    bufSize,
    view: (ptr: number, len: number) => new Uint8Array(exports.memory.buffer, ptr, len),
  };
}

/** Cache an async loader once resolved; clear the cached promise on failure so the next call retries. */
export function lazyAsync<T>(load: () => Promise<T>): () => Promise<T> {
  let pending: Promise<T> | null = null;
  return () => (pending ??= load().catch((e) => { pending = null; throw e; }));
}
