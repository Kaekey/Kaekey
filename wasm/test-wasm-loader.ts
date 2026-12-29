// Unit tests for src/lib/core/wasm-loader.ts:
// URL & BufferSource loading, invalid ABI version, missing exports, minBufSize check,
// memory growth safety (WebAssembly.Memory.grow()), HTTP failure, and lazyAsync retry after failure.
//   node wasm/test-wasm-loader.ts

import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { AulaCore, CoreError } from "../src/lib/core/aula-core.ts";
import { EpomakerCore, EpomakerCoreError } from "../src/lib/core/epomaker-core.ts";
import { SayoCoreError, SayoDeviceCore } from "../src/lib/core/sayodevice-core.ts";
import { lazyAsync } from "../src/lib/async.ts";
import { loadWasmCore } from "../src/lib/core/wasm-loader.ts";

const here = dirname(fileURLToPath(import.meta.url));
const aulaWasm = readFileSync(join(here, "../public/wasm/aula_core.wasm"));
const epomakerWasm = readFileSync(join(here, "../public/wasm/epomaker_core.wasm"));
const sayoWasm = readFileSync(join(here, "../public/wasm/sayodevice_core.wasm"));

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

/** Build a tiny valid WASM module exporting `memory` (1 page), `abi_version() -> abi`, and `buf_size() -> bufSize`. */
function buildMinimalWasm(abi: number, bufSize: number, opts: { omitBufSize?: boolean } = {}): Uint8Array {
  const lebU = (n: number): number[] => {
    const out: number[] = [];
    do {
      let b = n & 0x7f;
      n >>>= 7;
      if (n) b |= 0x80;
      out.push(b);
    } while (n);
    return out;
  };
  const lebS = (n: number): number[] => {
    const out: number[] = [];
    let more = true;
    while (more) {
      let b = n & 0x7f;
      n >>= 7;
      if ((n === 0 && (b & 0x40) === 0) || (n === -1 && (b & 0x40) !== 0)) more = false;
      else b |= 0x80;
      out.push(b);
    }
    return out;
  };
  const str = (s: string) => {
    const b = [...new TextEncoder().encode(s)];
    return [...lebU(b.length), ...b];
  };
  const sec = (id: number, body: number[]) => [id, ...lebU(body.length), ...body];

  // Type section: 1 type () -> i32
  const typeSec = sec(1, [1, 0x60, 0, 1, 0x7f]);
  // Function section: 2 functions of type 0
  const funcSec = sec(3, [2, 0, 0]);
  // Memory section: 1 memory, min 1 page
  const memSec = sec(5, [1, 0x00, 1]);
  // Export section: memory, abi_version, and optionally buf_size
  const exports: number[][] = [
    [...str("memory"), 0x02, 0],
    [...str("abi_version"), 0x00, 0],
  ];
  if (!opts.omitBufSize) exports.push([...str("buf_size"), 0x00, 1]);
  const expSec = sec(7, [exports.length, ...exports.flat()]);
  // Code section: fn0 returns abi, fn1 returns bufSize
  const fnBody = (val: number) => {
    const body = [0, 0x41, ...lebS(val), 0x0b];
    return [...lebU(body.length), ...body];
  };
  const codeSec = sec(10, [2, ...fnBody(abi), ...fnBody(bufSize)]);

  return new Uint8Array([0x00, 0x61, 0x73, 0x6d, 0x01, 0x00, 0x00, 0x00, ...typeSec, ...funcSec, ...memSec, ...expSec, ...codeSec]);
}

// ---- 1. BufferSource loading & family-specific error mapping ----------------

{
  // Wrong core fed to wrong wrapper triggers family-specific error subclass
  await rejects("1a. AulaCore rejects mismatched exports with CoreError",
    () => AulaCore.load(epomakerWasm), (e) => e instanceof CoreError && e.message.includes("missing exports"));
  await rejects("1b. EpomakerCore rejects mismatched exports with EpomakerCoreError",
    () => EpomakerCore.load(aulaWasm), (e) => e instanceof EpomakerCoreError && e.message.includes("missing exports"));
  await rejects("1c. SayoDeviceCore rejects mismatched exports with SayoCoreError",
    () => SayoDeviceCore.load(aulaWasm), (e) => e instanceof SayoCoreError && e.message.includes("missing exports"));

  // Invalid ABI version check
  const wrongAbi = buildMinimalWasm(99, 256);
  await rejects("1d. loadWasmCore rejects invalid ABI version",
    () => loadWasmCore(wrongAbi, {
      label: "test core",
      abiVersion: 3,
      requiredExports: ["abi_version", "buf_size"],
      makeError: (m) => new CoreError(m),
    }),
    (e) => e instanceof CoreError && e.message === "test core ABI 99, expected 3");

  // Missing required export check
  const missingBuf = buildMinimalWasm(3, 256, { omitBufSize: true });
  await rejects("1e. loadWasmCore rejects missing export by name",
    () => loadWasmCore(missingBuf, {
      label: "test core",
      abiVersion: 3,
      requiredExports: ["abi_version", "buf_size"],
      makeError: (m) => new CoreError(m),
    }),
    (e) => e instanceof CoreError && e.message.includes("buf_size"));

  // Minimum buf_size check
  const smallBuf = buildMinimalWasm(1, 128);
  await rejects("1f. loadWasmCore rejects buf_size below minBufSize",
    () => loadWasmCore(smallBuf, {
      label: "sayodevice core",
      abiVersion: 1,
      requiredExports: ["abi_version", "buf_size"],
      minBufSize: 1023,
      makeError: (m) => new SayoCoreError(m),
    }),
    (e) => e instanceof SayoCoreError && e.message.includes("128 < 1023"));
}

// ---- 2. URL loading (success + HTTP error) ----------------------------------

{
  const origFetch = globalThis.fetch;
  try {
    globalThis.fetch = (async (url) => {
      if (String(url).includes("missing")) return new Response("not found", { status: 404 });
      return new Response(aulaWasm, { status: 200 });
    }) as typeof fetch;

    const loaded = await AulaCore.load("https://example.test/wasm/aula_core.wasm");
    check("2a. AulaCore.load(url) loads and encodes sync report", loaded.sync().report.length === 64);

    await rejects("2b. AulaCore.load(url) rejects HTTP 404 with CoreError",
      () => AulaCore.load("https://example.test/wasm/missing.wasm"),
      (e) => e instanceof CoreError && e.message.includes("404"));
  } finally {
    globalThis.fetch = origFetch;
  }
}

// ---- 3. Memory growth safety (WebAssembly.Memory.grow()) --------------------

{
  const validMod = buildMinimalWasm(1, 256);
  const loaded = await loadWasmCore(validMod, {
    label: "grow core",
    abiVersion: 1,
    requiredExports: ["abi_version", "buf_size"],
    makeError: (m) => new Error(m),
  });
  const before = loaded.view(0, 8);
  before.set([1, 2, 3, 4, 5, 6, 7, 8]);
  // Growing linear memory detaches the previous ArrayBuffer!
  loaded.exports.memory.grow(1);
  const after = loaded.view(0, 8);
  after[7] = 99;
  check("3a. view() stays valid after WebAssembly.Memory.grow() and preserves bytes",
    after.length === 8 && after[0] === 1 && after[7] === 99 && loaded.exports.memory.buffer.byteLength >= 131072);

  // Also test real SayoDeviceCore / AulaCore / EpomakerCore remain functional after memory.grow(1)
  const loadedAula = await loadWasmCore(aulaWasm, {
    label: "protocol core",
    abiVersion: 3,
    requiredExports: ["abi_version", "buf_size", "tx_ptr", "enc_sync"],
    makeError: (m) => new CoreError(m),
  });
  loadedAula.exports.memory.grow(1);
  const n = loadedAula.exports.enc_sync();
  const tx = loadedAula.view(loadedAula.exports.tx_ptr(), n);
  check("3b. real aula_core.wasm encodes cleanly after memory.grow(1)", n === 64 && tx[0] === 0x5c && tx[2] === 0x01);

  // Also check sayoWasm loads cleanly through SayoDeviceCore
  const sayo = await SayoDeviceCore.load(sayoWasm);
  check("3c. SayoDeviceCore.load(BufferSource) succeeds", sayo.deviceInfo().report.length === 1023);
}

// ---- 4. lazyAsync caches success and retries after failed load --------------

{
  let calls = 0;
  const loader = lazyAsync(async () => {
    calls++;
    if (calls === 1) throw new Error("network offline");
    return `loaded-on-${calls}`;
  });

  await rejects("4a. lazyAsync surfaces first load error", () => loader(),
    (e) => e instanceof Error && e.message === "network offline");
  const v1 = await loader();
  const v2 = await loader();
  check("4b. lazyAsync retries after failure and caches subsequent success",
    v1 === "loaded-on-2" && v2 === "loaded-on-2" && calls === 2,
    `v1=${v1} v2=${v2} calls=${calls}`);
}

console.log(`wasm loader: ${pass} passed, ${fails.length} failed`);
if (fails.length) {
  for (const f of fails) console.error("  FAIL", f);
  process.exit(1);
}
