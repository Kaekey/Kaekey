// Unit tests for LiveRgbController: frame retry tolerance, mode switching, route-leave teardown,
// driver-disconnect isolation, and failure-recovery rgbLiveRelease() retries.
// Run with: node wasm/test-live-rgb-controller.ts

import {
  LiveRgbController,
  createFrameSender,
  releaseLiveWithRetry,
  type LiveMode,
  type LiveRgbDriver,
} from "../src/lib/live-rgb-controller.ts";
import type { KeyMap, Rgb } from "../src/lib/types.ts";

let pass = 0;
const fails: string[] = [];
function check(name: string, cond: boolean, detail = "") {
  if (cond) pass++;
  else fails.push(detail ? `${name}: ${detail}` : name);
}

function makeFakeDriver(opts: { failSets?: number; failReleases?: number; hasLive?: boolean } = {}) {
  let setCalls = 0;
  let releaseCalls = 0;
  let failSetsLeft = opts.failSets ?? 0;
  let failReleasesLeft = opts.failReleases ?? 0;
  const driver: LiveRgbDriver = {
    wireless: false,
    has: (f) => f === "rgb_live" && (opts.hasLive ?? true),
    async rgbLiveSet() {
      setCalls++;
      if (failSetsLeft > 0) {
        failSetsLeft--;
        throw new Error(`set fail #${setCalls}`);
      }
    },
    async rgbLiveRelease() {
      releaseCalls++;
      if (failReleasesLeft > 0) {
        failReleasesLeft--;
        throw new Error(`release fail #${releaseCalls}`);
      }
    },
  };
  return { driver, get setCalls() { return setCalls; }, get releaseCalls() { return releaseCalls; } };
}

// ---------------------------------------------------------------------------
// 1. createFrameSender tolerates transient errors and throws on consecutive threshold
// ---------------------------------------------------------------------------
{
  const drv = makeFakeDriver({ failSets: 2 });
  const send = createFrameSender(drv.driver, 3, 0);
  await send({ a: [255, 0, 0] }); // fail 1 (swallowed)
  await send({ a: [255, 0, 0] }); // fail 2 (swallowed)
  await send({ a: [255, 0, 0] }); // succeeds -> resets failure counter
  check("1a. transient frame failures recover without throwing", drv.setCalls === 3);

  const drv2 = makeFakeDriver({ failSets: 5 });
  const send2 = createFrameSender(drv2.driver, 3, 0);
  await send2({ a: [1, 2, 3] });
  await send2({ a: [1, 2, 3] });
  let threw = false;
  try { await send2({ a: [1, 2, 3] }); } catch { threw = true; }
  check("1b. throws once consecutive failures hit threshold", threw && drv2.setCalls === 3);
}

// ---------------------------------------------------------------------------
// 2. releaseLiveWithRetry retries transient release failures
// ---------------------------------------------------------------------------
{
  const drv = makeFakeDriver({ failReleases: 2 });
  const ok = await releaseLiveWithRetry(drv.driver, () => true, 3, 0);
  check("2a. releaseLiveWithRetry succeeds on 3rd attempt", ok && drv.releaseCalls === 3);

  const drv2 = makeFakeDriver({ failReleases: 5 });
  const ok2 = await releaseLiveWithRetry(drv2.driver, () => false, 3, 0);
  check("2b. releaseLiveWithRetry stops immediately when driver is no longer active", !ok2 && drv2.releaseCalls === 0);
}

// ---------------------------------------------------------------------------
// 3. LiveRgbController stop(), capture cleanup, and mode transitions
// ---------------------------------------------------------------------------
{
  const drv = makeFakeDriver();
  let activeDriver: LiveRgbDriver | null = drv.driver;
  const modes: LiveMode[] = [];
  const releases: Array<{ prev: string; label?: string }> = [];
  let lastColors: KeyMap<Rgb> = {};
  let captureStopped = 0;

  const ctrl = new LiveRgbController({
    getDriver: () => activeDriver,
    onModeChange: (m) => modes.push(m),
    onLiveColors: (c) => { lastColors = c; },
    onRelease: async (prev, label) => {
      releases.push({ prev, label });
      await drv.driver.rgbLiveRelease();
      lastColors = {};
    },
    releaseRetryMs: 0,
  });

  ctrl.run("screen", "Screen sync", drv.driver, async (ctx) => {
    ctx.emitColors({ a: [10, 20, 30] });
    await ctx.sendFrame({ a: [10, 20, 30] });
    while (ctx.isActive()) await new Promise((r) => setTimeout(r, 5));
  }, { capture: { stop: () => { captureStopped++; } } });

  await new Promise((r) => setTimeout(r, 15));
  check("3a. running stream updates mode and liveColors", ctrl.mode === "screen" && lastColors.a?.[0] === 10);

  await ctrl.stop(true, "Custom stop");
  check("3b. stop(true) stops capture, sets mode none, and calls onRelease once",
    ctrl.mode === "none" && captureStopped === 1 && releases.length === 1 && releases[0].prev === "screen" && releases[0].label === "Custom stop" && drv.releaseCalls === 1);

  // Repeated stop() is idempotent
  await ctrl.stop(true);
  check("3c. repeated stop() does not re-release", releases.length === 1 && drv.releaseCalls === 1);

  // Switching streams via stop(false) does NOT release hardware RGB
  ctrl.run("wave", "Live wave", drv.driver, async (ctx) => {
    while (ctx.isActive()) await new Promise((r) => setTimeout(r, 5));
  });
  await ctrl.stop(false);
  check("3d. stop(false) stops stream without triggering onRelease", ctrl.mode === "none" && releases.length === 1 && modes.at(-1) === "none");
}

// ---------------------------------------------------------------------------
// 4. Route-leave teardown vs driver-disconnect teardown
// ---------------------------------------------------------------------------
{
  const drv = makeFakeDriver();
  let activeDriver: LiveRgbDriver | null = drv.driver;
  let clearedColors = false;
  let captureStopped = 0;

  const ctrl = new LiveRgbController({
    getDriver: () => activeDriver,
    onLiveColors: (c) => { if (Object.keys(c).length === 0) clearedColors = true; },
    onRelease: async () => {},
    releaseRetryMs: 0,
  });

  ctrl.run("audio", "Audio visualizer", drv.driver, async (ctx) => {
    ctx.emitColors({ w: [1, 2, 3] });
    while (ctx.isActive()) await new Promise((r) => setTimeout(r, 5));
  }, { capture: { stop: () => { captureStopped++; } } });

  await new Promise((r) => setTimeout(r, 10));
  ctrl.teardownForDriver(drv.driver); // simulates leaving Lighting page while driver stays connected
  await new Promise((r) => setTimeout(r, 25));
  check("4a. route-leave teardown stops capture, clears liveColors, and releases rgb_live",
    ctrl.mode === "none" && captureStopped === 1 && clearedColors && drv.releaseCalls === 1);

  // Now simulate driver disconnect before teardown
  const drvOld = makeFakeDriver();
  activeDriver = drvOld.driver;
  ctrl.run("wave", "Live wave", drvOld.driver, async (ctx) => {
    while (ctx.isActive()) await new Promise((r) => setTimeout(r, 5));
  });
  await new Promise((r) => setTimeout(r, 10));
  activeDriver = null; // disconnected
  ctrl.teardownForDriver(drvOld.driver);
  await new Promise((r) => setTimeout(r, 25));
  check("4b. disconnect teardown skips rgbLiveRelease on stale driver", ctrl.mode === "none" && drvOld.releaseCalls === 0);
}

// ---------------------------------------------------------------------------
// 5. Mid-stream HID failure notifies UI and releases rgb_live with retry
// ---------------------------------------------------------------------------
{
  const drv = makeFakeDriver({ failSets: 5, failReleases: 1 });
  let errReported = "";
  let colorsCleared = false;
  const ctrl = new LiveRgbController({
    getDriver: () => drv.driver,
    onLiveColors: (c) => { colorsCleared = Object.keys(c).length === 0; },
    onRelease: async () => {},
    onStreamError: (what, err) => { errReported = `${what}:${(err as Error).message}`; },
    releaseAttempts: 3,
    releaseRetryMs: 0,
  });

  ctrl.run("wave", "Live wave", drv.driver, async (ctx) => {
    for (let i = 0; i < 4 && ctx.isActive(); i++) {
      await ctx.sendFrame({ a: [255, 255, 255] });
    }
  }, { maxFrameFailures: 2, frameRetryMs: 0 });

  await new Promise((r) => setTimeout(r, 30));
  check("5. mid-stream failure reports error, clears colors, retries rgbLiveRelease, and resets mode",
    ctrl.mode === "none" && colorsCleared && errReported.startsWith("Live wave:set fail") && drv.releaseCalls === 2);
}

console.log(`live rgb controller: ${pass} passed, ${fails.length} failed`);
if (fails.length) {
  for (const f of fails) console.error("  FAIL", f);
  process.exit(1);
}
