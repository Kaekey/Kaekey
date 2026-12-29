// Unit tests for the extracted AppState subsystems: preference storage, undo/redo + write tracker,
// telemetry polling/fan-out, and reconnect / auto-connect candidate selection.
// Run with: node wasm/test-app-state.ts

import { readFileSync } from "node:fs";
import { runnerImport } from "vite";
import { svelte } from "@sveltejs/vite-plugin-svelte";
import type { Driver } from "../src/lib/drivers/base.ts";
import { DemoDriver } from "../src/lib/drivers/demo.ts";
import type { DriverEntry, PairedDevice } from "../src/lib/drivers/registry.ts";
import { ReconnectWindow, findUniquePairedHardware } from "../src/lib/state/connection.ts";
import { HistoryController, createRestoreKeys } from "../src/lib/state/history.ts";
import { KeycodeCatalogLoader } from "../src/lib/state/keycodes.ts";
import {
  createPrefsStore,
  mergeAppearancePrefs,
  purgeCustomSwitchLabels,
  readAppearancePrefs,
  readCustomSwitches,
  readLocalProfileNames,
  readPcbThickness,
  readSwitchLabels,
  readSwitchView,
  writeCustomSwitches,
  writeLocalProfileName,
  writePcbThickness,
  writeSwitchLabels,
  writeSwitchView,
  type StorageBackend,
} from "../src/lib/state/prefs-store.ts";
import { TelemetryHub, startTelemetryPolling, type TelemetryFocus } from "../src/lib/state/telemetry.ts";
import { STANDARD_PCB_MM, type CatalogSwitch } from "../src/lib/switch-catalog-core.ts";
import type { KeyboardDefinition, KeyMap, KeySettings } from "../src/lib/types.ts";

let pass = 0;
const fails: string[] = [];
function check(name: string, cond: boolean, detail = "") {
  if (cond) pass++;
  else fails.push(detail ? `${name}: ${detail}` : name);
}

function makeMemoryStorage(initial: Record<string, string> = {}): StorageBackend & { dump: () => Record<string, string> } {
  const data = new Map(Object.entries(initial));
  return {
    getItem: (k) => data.get(k) ?? null,
    setItem: (k, v) => { data.set(k, v); },
    removeItem: (k) => { data.delete(k); },
    dump: () => Object.fromEntries(data),
  };
}

// ---------------------------------------------------------------------------
// 1. PrefsStore & legacy viber.* migration + switch/profile persistence
// ---------------------------------------------------------------------------
{
  const mem = makeMemoryStorage({ "viber.theme": "light", "viber.pcbDepth.board1": "2.0" });
  const store = createPrefsStore(mem);

  check("1a. migrates legacy viber.* key to kaekey.* on first read",
    store.get("theme") === "light" && mem.dump()["kaekey.theme"] === "light" && !("viber.theme" in mem.dump()));

  check("1b. readPcbThickness reads migrated value and clamps out-of-range",
    Math.abs(readPcbThickness(store, "board1") - 2.0) < 1e-6);

  const clamped = writePcbThickness(store, "board1", 9.9);
  check("1c. writePcbThickness clamps high values", clamped < 5 && readPcbThickness(store, "board1") === clamped);

  writePcbThickness(store, "board1", STANDARD_PCB_MM);
  check("1d. writing standard PCB depth clears storage key", !("kaekey.pcbDepth.board1" in mem.dump()));

  const app0 = readAppearancePrefs(store);
  const app1 = mergeAppearancePrefs(app0, {
    customAccent: "#ABCDEF",
    customBg: "not-hex",
    accentMode: "gradient",
    gradientId: "sunset",
    customGradientAngle: 90,
    corners: "sharp",
  });
  check("1e. mergeAppearancePrefs normalizes valid hex, gradient, corners and preserves fallback on invalid hex",
    app1.customAccent === "#abcdef" && app1.customBg === app0.customBg
    && app1.accentMode === "gradient" && app1.gradientId === "sunset"
    && app1.customGradientAngle === 90 && app1.corners === "sharp");

  store.set("appearance", JSON.stringify({ gradients: true, corners: "rounded", customGradientAngle: 45 }));
  const legacyApp = readAppearancePrefs(store);
  check("1e2. readAppearancePrefs migrates legacy gradients flag and restores corners/angle",
    legacyApp.accentMode === "gradient" && legacyApp.corners === "rounded" && legacyApp.customGradientAngle === 45);

  check("1e3. readSwitchView defaults to caps-off and writeSwitchView round-trips",
    readSwitchView(store) === "caps-off");
  writeSwitchView(store, "always");
  check("1e4. writeSwitchView persists non-default mode", readSwitchView(store) === "always");
  writeSwitchView(store, "caps-off");
  check("1e5. writeSwitchView clears default caps-off mode from storage",
    !("kaekey.switchView" in mem.dump()) && readSwitchView(store) === "caps-off");

  const trimmed = writeLocalProfileName(store, "board1", 1, "  FPS  ");
  check("1f. writeLocalProfileName trims and persists",
    trimmed === "FPS" && readLocalProfileNames(store, "board1")[1] === "FPS");
  writeLocalProfileName(store, "board1", 1, "   ");
  check("1g. blank profile name clears entry", !(1 in readLocalProfileNames(store, "board1")));

  // Switch labels & custom switch purge across profiles + legacy key
  const sw: CatalogSwitch = {
    id: "custom-1",
    name: "Custom Sw",
    brand: "DIY",
    origin: "custom",
    color: "#ffffff",
    housingColor: "#000000",
    travelMm: 3.5,
    initFluxGs: 100,
    bottomFluxGs: 650,
    sound: "creamy",
    polarity: "N-down",
  };
  writeCustomSwitches(store, [sw]);
  check("1h. custom switches round-trip through store", readCustomSwitches(store).length === 1);

  writeSwitchLabels(store, "board1", false, { w: "custom-1", a: "other-sw" }, 0);
  writeSwitchLabels(store, "board1", false, { w: "custom-1" }, 1);
  writeSwitchLabels(store, "board1", true, { d: "custom-1" }, 0);
  purgeCustomSwitchLabels(store, "board1", "custom-1", 4);
  check("1i. purgeCustomSwitchLabels removes deleted custom switch from all profiles and global key",
    !("w" in readSwitchLabels(store, "board1", false, 0))
    && readSwitchLabels(store, "board1", false, 0).a === "other-sw"
    && !("w" in readSwitchLabels(store, "board1", false, 1))
    && !("d" in readSwitchLabels(store, "board1", true, 0)));

  // Unavailable/throwing storage never throws
  const broken = createPrefsStore({
    getItem() { throw new Error("blocked"); },
    setItem() { throw new Error("blocked"); },
    removeItem() { throw new Error("blocked"); },
  });
  check("1j. throwing storage fails gracefully", broken.get("theme") === null);
}

// ---------------------------------------------------------------------------
// 2. HistoryController & createRestoreKeys
// ---------------------------------------------------------------------------
{
  let ticks = 100;
  let lastSnapWrites = -1;
  const hc = new HistoryController({
    limit: 3,
    now: () => ++ticks,
    onChange: (snap) => { lastSnapWrites = snap.writesInFlight; },
  });

  // Overlapping writes stay in "writing" until all finish
  hc.beginWrite("Write A");
  hc.beginWrite("Write B");
  check("2a. overlapping writes track in-flight count", hc.writesInFlight === 2 && lastSnapWrites === 2 && hc.save.state === "writing");
  hc.endWrite("Write A");
  check("2b. first completion keeps state writing while second is still active", hc.writesInFlight === 1 && hc.save.state === "writing");
  hc.endWrite("Write B");
  check("2c. final completion marks saved", hc.writesInFlight === 0 && hc.save.state === "saved" && hc.save.label === "Write B");

  // Error + dismiss
  let retried = false;
  hc.beginWrite("Write C");
  hc.endWrite("Write C", { error: new Error("HID timeout"), retry: async () => { retried = true; } });
  check("2d. write failure records error and retry callback", hc.save.state === "error" && hc.save.error === "HID timeout" && typeof hc.save.retry === "function");
  await hc.save.retry?.();
  check("2e. retry callback executes", retried);
  hc.dismissSaveError();
  check("2f. dismissSaveError returns save state to idle", hc.save.state === "idle");

  // Skipped write (FeatureNotImplemented) resets to idle rather than saved
  hc.beginWrite("Unsupported");
  hc.endWrite("Unsupported", { skipped: true });
  check("2g. skipped write ends in idle", hc.save.state === "idle");

  // History cap & undo/redo transitions
  const noop = async () => {};
  hc.record({ label: "1", undo: noop, redo: noop });
  hc.record({ label: "2", undo: noop, redo: noop });
  hc.record({ label: "3", undo: noop, redo: noop });
  hc.record({ label: "4", undo: noop, redo: noop });
  check("2h. history respects limit and drops oldest", hc.past.map((e) => e.label).join(",") === "2,3,4");

  const u1 = hc.commitStep("undo");
  check("2i. undo moves latest entry to future", u1?.label === "4" && hc.past.map((e) => e.label).join(",") === "2,3" && hc.future.map((e) => e.label).join(",") === "4");

  const r1 = hc.commitStep("redo");
  check("2j. redo moves entry back to past", r1?.label === "4" && hc.past.map((e) => e.label).join(",") === "2,3,4" && hc.future.length === 0);

  hc.commitStep("undo");
  hc.record({ label: "5", undo: noop, redo: noop });
  check("2k. recording a new change clears future redo stack", hc.future.length === 0 && hc.past.at(-1)?.label === "5");

  hc.resetForDisconnect();
  check("2l. resetForDisconnect clears stacks and write state", hc.past.length === 0 && hc.future.length === 0 && hc.writesInFlight === 0 && hc.save.state === "idle");

  // createRestoreKeys batches keys with identical settings
  const calls: string[] = [];
  const fakeDriver = {
    has: (f: string) => f === "actuation" || f === "deadzones" || f === "rapid_trigger",
    switchTypes: [{ id: 1, name: "Sw" }],
    setActuation: async (ids: string[], mm: number) => { calls.push(`act:${ids.join("+")}=${mm}`); },
    setDeadzones: async (ids: string[], dz: { top?: number; bottom?: number; release?: number }) => { calls.push(`dz:${ids.join("+")}=${dz.top}/${dz.bottom}`); },
    setSwitchType: async (ids: string[], id: number) => { calls.push(`sw:${ids.join("+")}=${id}`); },
    setRapidTrigger: async (ids: string[], rt: { enabled: boolean; press?: number; release?: number }) => { calls.push(`rt:${ids.join("+")}=${rt.enabled}:${rt.press ?? ""}`); },
  } as unknown as Driver;

  const settings: KeyMap<KeySettings> = {
    a: { actuation: 1.2, rt: true, rtPress: 0.2, rtRelease: 0.3, topDeadzone: 0.1, bottomDeadzone: 0.1, switchType: 1 },
    s: { actuation: 1.2, rt: true, rtPress: 0.2, rtRelease: 0.3, topDeadzone: 0.1, bottomDeadzone: 0.1, switchType: 1 },
    d: { actuation: 2.0, rt: false, rtPress: 0.4, rtRelease: 0.4 },
  };
  const restore = createRestoreKeys(settings, ["a", "s", "d"]);
  await restore(fakeDriver);
  check("2m. createRestoreKeys groups identical keys into a single batch",
    calls.includes("act:a+s=1.2") && calls.includes("sw:a+s=1") && calls.includes("rt:a+s=true:0.2") && calls.includes("act:d=2") && calls.includes("rt:d=false:"));
  calls.length = 0;
  await createRestoreKeys({ d: { ...settings.d, release: 1.2 } }, ["d"])(fakeDriver);
  check("unsupported release alone skips the deadzone write", !calls.some(c => c.startsWith("dz:")));
}

// Compile the real Svelte state module without starting a browser or a listener.
{
  const { module: { app } } = await runnerImport<typeof import("../src/lib/state.svelte.ts")>(
    "./src/lib/state.svelte.ts", { plugins: [svelte()], define: { localStorage: "undefined" } },
  );
  const entry = { id: "demo", label: "Demo", demo: DemoDriver } as DriverEntry;
  const board = (id: string): KeyboardDefinition =>
    JSON.parse(readFileSync(new URL(`../public/keyboards/${id}.json`, import.meta.url), "utf8"));
  app.loadKeycodes = async () => {}; // No catalog fetch in Node.
  for (const id of ["aula-win68-he-max", "epomaker-g84-he-jis"]) {
    await app.connectDemo(entry, board(id), { quiet: true });
    check(id + " starts with a clean clipboard", app.copiedKey === null);
    const driver = app.driver!;
    const before = { ...app.settings!.esc };
    const source = { actuation: 1.4, release: 1.2, topDeadzone: 0.2, bottomDeadzone: 0.3,
      rt: true, rtPress: 0.2, rtRelease: 0.35 };
    const matches = (s: KeySettings) => s.actuation === source.actuation && s.topDeadzone === 0.2 &&
      s.bottomDeadzone === 0.3 && s.rt && s.rtRelease === 0.35 && s.release === (driver.releasePoint ? 1.2 : undefined);
    app.settings!.a = { ...source };
    app.selection.add("a");
    app.copySelectedKey();
    app.selection.clear();
    app.selection.add("esc");
    await app.pasteToSelectedKeys();
    check(id + " paste applies only supported fields", matches((await driver.getKeySettings()).esc));
    await app.undo();
    const undone = (await driver.getKeySettings()).esc;
    check(id + " undo restores actuation, release and deadzones", undone.actuation === before.actuation &&
      undone.release === before.release && undone.topDeadzone === before.topDeadzone && !undone.rt);
    await app.redo();
    check(id + " redo preserves RT release sensitivity", matches((await driver.getKeySettings()).esc));
    await driver.setActuation(["esc"], before.actuation);
    await createRestoreKeys({ esc: source }, ["esc"])(driver);
    check(id + " restore applies only supported fields", matches((await driver.getKeySettings()).esc));
  }
  await app.disconnect({ quiet: true });
  check("disconnect clears clipboard", app.copiedKey === null);
}

// ---------------------------------------------------------------------------
// 3. TelemetryHub & startTelemetryPolling (route change abort + focus + errors)
// ---------------------------------------------------------------------------
{
  const hub = new TelemetryHub();
  const seen: string[] = [];
  const off = hub.subscribe((f, t, p) => seen.push(`${Object.keys(f).join(",")}:${t}:${p}`));
  hub.emit({ a: 1.5 }, 10, true);
  off();
  hub.emit({ a: 2.0 }, 20, false);
  check("3a. TelemetryHub delivers synchronously and unsubscribes cleanly", seen.length === 1 && seen[0] === "a:10:true" && hub.listenerCount === 0);

  // Route change during an in-flight telemetry poll aborts signal and drops late frame
  let abortedObserved = false;
  let resolveInFlight: ((frame: KeyMap<number>) => void) | null = null;
  let pollCalls = 0;
  const receivedFrames: Array<{ frame: KeyMap<number>; partial: boolean }> = [];
  let focus: TelemetryFocus | null = { keyId: "w", locked: false, active: true };

  const stop = startTelemetryPolling({
    driver: {
      wireless: false,
      telemetry(signal?: AbortSignal, focusKeyId?: string) {
        pollCalls++;
        if (signal) signal.addEventListener("abort", () => { abortedObserved = true; });
        return new Promise<KeyMap<number>>((resolve) => {
          resolveInFlight = resolve;
          // Record that focus key was requested on active press
          if (focusKeyId !== "w") throw new Error(`unexpected focus ${focusKeyId}`);
        });
      },
    },
    isTester: true,
    getFocus: () => focus,
    onFrame: (frame, _now, partial) => receivedFrames.push({ frame, partial }),
    pollMs: 5,
  });

  await new Promise((r) => setTimeout(r, 10));
  stop(); // simulates route change leaving KeyTester while poll is in flight
  resolveInFlight?.({ w: 2.5 });
  await new Promise((r) => setTimeout(r, 25));

  check("3b. route-change stop aborts in-flight poll and discards late frame",
    abortedObserved && pollCalls === 1 && receivedFrames.length === 0);

  // Consecutive error threshold stops polling and notifies onStopped
  let stoppedErr: unknown = null;
  let errCount = 0;
  const stopErr = startTelemetryPolling({
    driver: {
      wireless: false,
      async telemetry() {
        errCount++;
        throw new Error(`boom-${errCount}`);
      },
    },
    isTester: false,
    getFocus: () => null,
    onFrame: () => {},
    onStopped: (e) => { stoppedErr = e; },
    pollMs: 2,
    errorRetryMs: 5,
    maxConsecutiveErrors: 3,
  });
  await new Promise((r) => setTimeout(r, 60));
  stopErr();
  check("3c. polling stops after maxConsecutiveErrors and invokes onStopped",
    errCount === 3 && stoppedErr instanceof Error && stoppedErr.message === "boom-3");
}

// ---------------------------------------------------------------------------
// 4. ReconnectWindow & findUniquePairedHardware
// ---------------------------------------------------------------------------
{
  let fakeNow = 1_000;
  const win = new ReconnectWindow(10_000, () => fakeNow);
  check("4a. ReconnectWindow starts inactive", !win.isActive());
  win.expect();
  check("4b. ReconnectWindow active right after expect()", win.isActive());
  fakeNow = 11_000;
  check("4c. ReconnectWindow expires at duration boundary", !win.isActive());
  win.expect();
  win.clear();
  check("4d. ReconnectWindow clear() deactivates immediately", !win.isActive());

  const defA = { id: "board-a" } as KeyboardDefinition;
  const defB = { id: "board-b" } as KeyboardDefinition;
  const pairedA = { id: "p1", label: "Board A", def: defA, connect: async () => null } as PairedDevice;
  const pairedB = { id: "p2", label: "Board B", def: defB, connect: async () => null } as PairedDevice;

  const demoEntry = { id: "demo", label: "Demo", demo: class {} as never, supported: () => true } as unknown as DriverEntry;
  const serverEntry = { id: "local-server", label: "Server", supported: () => true, paired: async () => [pairedB] } as unknown as DriverEntry;
  const hidEntrySingle = { id: "webhid", label: "WebHID", supported: () => true, paired: async () => [pairedA] } as unknown as DriverEntry;
  const hidEntryDouble = { id: "webhid", label: "WebHID", supported: () => true, paired: async () => [pairedA, pairedB] } as unknown as DriverEntry;

  const unique = await findUniquePairedHardware([demoEntry, serverEntry, hidEntrySingle], [defA, defB]);
  check("4e. findUniquePairedHardware skips demo & local-server and returns unique hardware device",
    unique?.entry.id === "webhid" && unique.device.def.id === "board-a");

  const ambiguous = await findUniquePairedHardware([hidEntryDouble], [defA, defB]);
  check("4f. findUniquePairedHardware returns null when multiple hardware devices are paired", ambiguous === null);
}

// ---------------------------------------------------------------------------
// 5. KeycodeCatalogLoader: device switch, late responses, HTTP/JSON errors, disconnect
// ---------------------------------------------------------------------------
{
  const loader = new KeycodeCatalogLoader();
  const fetchedUrls: string[] = [];

  // 5a. Epomaker -> SayoDevice (keycodeSet=null) while Epomaker fetch is still in flight
  let resolveSlowEpo: ((res: Response) => void) | null = null;
  const slowFetch = (async (url: string | URL | Request) => {
    fetchedUrls.push(String(url));
    return new Promise<Response>((resolve) => { resolveSlowEpo = resolve; });
  }) as typeof fetch;

  const pEpo = loader.load("epomaker", { baseUrl: "/", fetchImpl: slowFetch });
  // Switch to SayoDevice (keycodeSet = null) before Epomaker fetch finishes
  const sayoRes = await loader.load(null, { baseUrl: "/", fetchImpl: slowFetch });
  check("5a1. SayoDevice (keycodeSet=null) issues no fetch and leaves keycodes/transparentCode empty",
    !sayoRes.stale && !sayoRes.error && fetchedUrls.length === 1
    && loader.current.keycodes.length === 0 && loader.current.transparentCode === null);

  // Now Epomaker fetch finishes late — must be ignored!
  resolveSlowEpo!(new Response(JSON.stringify({ keycodes: [{ code: 4, name: "A", group: "Letters" }], transparent: 0 }), { status: 200 }));
  const epoResult = await pEpo;
  check("5a2. late Epomaker response after switching to SayoDevice is ignored as stale",
    epoResult.stale && loader.current.keycodes.length === 0 && loader.current.transparentCode === null);

  // 5b. Normal load populates keycodes + transparentCode, and clear() (disconnect) resets both
  const okFetch = (async () =>
    new Response(JSON.stringify({ keycodes: [{ code: 4, name: "A", group: "Letters" }], transparent: 1 }), { status: 200 })
  ) as typeof fetch;
  const okRes = await loader.load("aula", { baseUrl: "/", fetchImpl: okFetch });
  check("5b1. valid catalog loads keycodes and transparentCode",
    !okRes.stale && !okRes.error && loader.current.keycodes.length === 1 && loader.current.transparentCode === 1);
  loader.clear();
  check("5b2. disconnect clear() resets keycodes and transparentCode",
    loader.current.keycodes.length === 0 && loader.current.transparentCode === null);

  // 5c. HTTP error clears previous keycodes & transparentCode and surfaces HTTP status
  await loader.load("aula", { baseUrl: "/", fetchImpl: okFetch });
  const errFetch = (async () => new Response("Not Found", { status: 404, statusText: "Not Found" })) as typeof fetch;
  const httpRes = await loader.load("missing", { baseUrl: "/", fetchImpl: errFetch });
  check("5c. HTTP 404 clears keycodes/transparentCode and returns error",
    !httpRes.stale && !!httpRes.error?.message.includes("404")
    && loader.current.keycodes.length === 0 && loader.current.transparentCode === null);

  // 5d. Malformed JSON and invalid payload shape clear state and return error
  const badJsonFetch = (async () => new Response("{bad json", { status: 200 })) as typeof fetch;
  const badJsonRes = await loader.load("aula", { baseUrl: "/", fetchImpl: badJsonFetch });
  check("5d1. malformed JSON clears state and returns error",
    !badJsonRes.stale && !!badJsonRes.error && loader.current.keycodes.length === 0 && loader.current.transparentCode === null);

  const badShapeFetch = (async () => new Response(JSON.stringify({ keycodes: "oops" }), { status: 200 })) as typeof fetch;
  const badShapeRes = await loader.load("aula", { baseUrl: "/", fetchImpl: badShapeFetch });
  check("5d2. invalid payload shape clears state and returns error",
    !badShapeRes.stale && !!badShapeRes.error && loader.current.keycodes.length === 0 && loader.current.transparentCode === null);

  // 5e. Reconnect to valid catalog succeeds cleanly after errors
  const reconRes = await loader.load("aula", { baseUrl: "/", fetchImpl: okFetch });
  check("5e. reconnect loads valid catalog cleanly after prior errors",
    !reconRes.stale && !reconRes.error && loader.current.keycodes.length === 1 && loader.current.transparentCode === 1);
}

console.log(`app state: ${pass} passed, ${fails.length} failed`);
if (fails.length) {
  for (const f of fails) console.error("  FAIL", f);
  process.exit(1);
}
