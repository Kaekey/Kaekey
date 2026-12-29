// Unit tests for shared driver & transport helpers:
// SerialQueue (FIFO ordering, failure recovery, pre-abort & queued-abort),
// withTimeout (timer cleanup on resolve/reject/timeout), and numeric/chunk helpers.
//   node wasm/test-shared-helpers.ts

import { isAbortError } from "../src/lib/drivers/base.ts";
import { SerialQueue, checkedIndex, checkedMm, checkedUm, chunks, clamp, requireFinite, round2, round3, u16le } from "../src/lib/drivers/shared.ts";
import { withTimeout } from "../src/lib/transport/types.ts";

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

// ---- 1. SerialQueue: strict FIFO, failure recovery, abort handling ----------

{
  const q = new SerialQueue();
  const order: string[] = [];
  let releaseFirst!: () => void;
  const firstGate = new Promise<void>((r) => { releaseFirst = r; });

  const p1 = q.enqueue(async () => {
    order.push("1:start");
    await firstGate;
    order.push("1:end");
    return 1;
  });
  const p2 = q.enqueue(async () => {
    order.push("2:fail");
    throw new Error("boom");
  });
  const p3 = q.enqueue(async () => {
    order.push("3:ok");
    return 3;
  });

  await Promise.resolve();
  check("1a. job 2 does not start before job 1 finishes", order.join(",") === "1:start");
  releaseFirst();

  check("1b. job 1 resolves with its return value", (await p1) === 1);
  await rejects("1c. job 2 propagates its error", () => p2, (e) => e instanceof Error && e.message === "boom");
  check("1d. job 3 recovers cleanly after job 2 failure in strict FIFO order",
    (await p3) === 3 && order.join(",") === "1:start,1:end,2:fail,3:ok", order.join(","));
}

{
  // Pre-aborted and abort-while-queued
  const q = new SerialQueue();
  let ranPre = false;
  const pre = new AbortController();
  pre.abort();
  await rejects("1e. pre-aborted job rejects immediately", () => q.enqueue(async () => { ranPre = true; }, pre.signal), isAbortError);
  check("1f. pre-aborted job never executes", !ranPre);

  let releaseBlocker!: () => void;
  const blockerGate = new Promise<void>((r) => { releaseBlocker = r; });
  const blocker = q.enqueue(async () => { await blockerGate; return "done"; });
  await Promise.resolve();

  let ranQueued = false;
  const queuedAc = new AbortController();
  const queued = q.enqueue(async () => { ranQueued = true; return "skipped"; }, queuedAc.signal);
  queuedAc.abort();
  await rejects("1g. queued job rejects immediately when aborted while waiting", () => queued, isAbortError);

  releaseBlocker();
  check("1h. blocker finishes normally and aborted queued job never runs", (await blocker) === "done" && !ranQueued);
  check("1i. queue remains usable after queued abort", (await q.enqueue(async () => 42)) === 42);
}

// ---- 2. withTimeout: timer cleanup on resolve, reject, and timeout ----------

{
  const origSet = globalThis.setTimeout;
  const origClear = globalThis.clearTimeout;
  const active = new Set<ReturnType<typeof setTimeout>>();
  globalThis.setTimeout = ((fn: (...a: unknown[]) => void, ms?: number, ...a: unknown[]) => {
    const id = origSet((...args: unknown[]) => { active.delete(id); fn(...args); }, ms, ...a);
    active.add(id);
    return id;
  }) as typeof setTimeout;
  globalThis.clearTimeout = ((id: ReturnType<typeof setTimeout>) => {
    active.delete(id);
    origClear(id);
  }) as typeof clearTimeout;

  try {
    const okVal = await withTimeout(Promise.resolve("fast"), 5000, "fast op");
    check("2a. withTimeout resolves and clears timer", okVal === "fast" && active.size === 0, `timers=${active.size}`);

    await rejects("2b. withTimeout propagates underlying rejection and clears timer",
      () => withTimeout(Promise.reject(new Error("io err")), 5000, "failing op"),
      (e) => e instanceof Error && e.message === "io err");
    check("2c. zero active timers after rejection", active.size === 0, `timers=${active.size}`);

    let settleLate!: (v: string) => void;
    const hanging = new Promise<string>((r) => { settleLate = r; });
    await rejects("2d. withTimeout rejects with descriptive message on deadline",
      () => withTimeout(hanging, 15, "HID feature read"),
      (e) => e instanceof Error && e.message === "HID feature read timed out after 15 ms");
    settleLate("late");
    check("2e. zero active timers after timeout", active.size === 0, `timers=${active.size}`);
  } finally {
    globalThis.setTimeout = origSet;
    globalThis.clearTimeout = origClear;
  }
}

// ---- 3. Pure helpers --------------------------------------------------------

check("3a. chunks splits arrays evenly and handles remainder",
  JSON.stringify(chunks([1, 2, 3, 4, 5], 2)) === "[[1,2],[3,4],[5]]");
check("3b. clamp bounds values", clamp(-1, 0, 5) === 0 && clamp(9, 0, 5) === 5 && clamp(3, 0, 5) === 3);
check("3c. round2 / round3 / u16le",
  round2(1.236) === 1.24 && round3(1.2346) === 1.235 && u16le(new Uint8Array([0x34, 0x12]), 0) === 0x1234 && u16le(new Uint8Array([1]), 0) === 0);
check("3d. checkedUm converts valid mm and rejects out-of-range / NaN", checkedUm(0.1, 0.1, 3.4, "actuation") === 100);
check("3d2. checkedMm returns original mm value and preserves µm boundary rounding",
  checkedMm(0.1, 0.1, 3.4, "actuation") === 0.1
  && checkedMm(3.4, 0.1, 3.4, "actuation") === 3.4
  && checkedMm(0.0996, 0.1, 3.4, "actuation") === 0.0996 // rounds to 100 µm == min
  && checkedMm(3.4004, 0.1, 3.4, "actuation") === 3.4004 // rounds to 3400 µm == max
  && checkedMm(0, 0, 1, "top dead zone") === 0);
let threwBad = 0;
for (const bad of [Number.NaN, Number.POSITIVE_INFINITY, Number.NEGATIVE_INFINITY, 0.05, 0.0994, 3.4006, 3.5]) {
  try { checkedUm(bad, 0.1, 3.4, "actuation"); } catch { threwBad++; }
  try { checkedMm(bad, 0.1, 3.4, "actuation"); } catch { threwBad++; }
}
try { requireFinite(Number.NaN, "x"); } catch { threwBad++; }
try { requireFinite(Number.NEGATIVE_INFINITY, "x"); } catch { threwBad++; }
check("3e. checkedUm, checkedMm, and requireFinite reject all boundary/non-finite invalid inputs",
  threwBad === 16, `threw=${threwBad}`);

check("3f. checkedIndex accepts valid first (0) and last (count-1) indices",
  checkedIndex(0, 4, "layer") === 0 && checkedIndex(3, 4, "layer") === 3);
let badIdx = 0;
for (const bad of [-1, 1.5, Number.NaN, Number.POSITIVE_INFINITY, Number.NEGATIVE_INFINITY, 4]) {
  try { checkedIndex(bad, 4, "layer"); } catch { badIdx++; }
}
let emptyMsg = "";
try { checkedIndex(0, 0, "switch"); } catch (e) { emptyMsg = (e as Error).message; }
check("3g. checkedIndex rejects fractional, negative, non-finite, upper-bound, and zero-count inputs",
  badIdx === 6 && /not supported/i.test(emptyMsg), `badIdx=${badIdx} emptyMsg=${emptyMsg}`);

console.log(`shared helpers: ${pass} passed, ${fails.length} failed`);
if (fails.length) {
  for (const f of fails) console.error("  FAIL", f);
  process.exit(1);
}
