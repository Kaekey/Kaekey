// Unit tests for LocalServerDriver and its JSON API helper (mock fetch in Node).
//   npm run test:driver:local-server

import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { FeatureNotImplemented, isAbortError } from "../src/lib/drivers/base.ts";
import { LocalServerDriver, api, serverDevices } from "../src/lib/drivers/local-server.ts";
import type { KeyboardDefinition } from "../src/lib/types.ts";

const here = dirname(fileURLToPath(import.meta.url));
const aulaDef: KeyboardDefinition = JSON.parse(
  readFileSync(join(here, "../public/keyboards/aula-win68-he-max.json"), "utf8"),
);
const BASE = "http://127.0.0.1:8765/api/";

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

const origFetch = globalThis.fetch;
function withFetch(fn: (input: RequestInfo | URL, init?: RequestInit) => Promise<Response>, run: () => Promise<void>) {
  globalThis.fetch = fn as typeof fetch;
  return run().finally(() => {
    globalThis.fetch = origFetch;
  });
}

{
  const bodies: unknown[] = [];
  await withFetch(async (_url, init) => {
    bodies.push(JSON.parse(String(init?.body)));
    return new Response(null, { status: 204 });
  }, async () => {
    const driver = new LocalServerDriver(aulaDef, "aula:0", BASE);
    await rejects("unsupported release rejects the whole update", () =>
      driver.setDeadzones(["esc"], { top: 0.2, release: 1.5 }));
    check("unsupported release sends no HTTP request", bodies.length === 0);
    await driver.setDeadzones(["esc"], { top: 0.2 });
    check("supported deadzone fields still reach HTTP", JSON.stringify(bodies) === '[{"keys":["esc"],"top":0.2}]');
  });
}

// ---- 1. AbortError preservation (before headers, during body, on errors) ----

await withFetch(async (_url, init) => {
  if (init?.signal?.aborted) throw new DOMException("aborted", "AbortError");
  return new Response(JSON.stringify({}), { status: 200 });
}, async () => {
  const ac = new AbortController();
  ac.abort();
  await rejects("1a. api() preserves AbortError before headers", () => api(BASE, "GET", "keys", undefined, { signal: ac.signal }), isAbortError);
});

await withFetch(async () => ({
  ok: true,
  status: 200,
  text: async () => { throw new DOMException("aborted during text()", "AbortError"); },
}) as unknown as Response, async () => {
  const ac = new AbortController();
  await rejects("1b. api() preserves AbortError during res.text() body read",
    () => api(BASE, "GET", "keys", undefined, { signal: ac.signal }), isAbortError);
});

await withFetch(async () => ({
  ok: true,
  status: 200,
  json: async () => { throw new DOMException("aborted during json()", "AbortError"); },
}) as unknown as Response, async () => {
  const ac = new AbortController();
  await rejects("1c. api() preserves AbortError during res.json() body read (minimal mock)",
    () => api(BASE, "GET", "keys", undefined, { signal: ac.signal }), isAbortError);
});

await withFetch(async () => ({
  ok: false,
  status: 500,
  text: async () => { throw new DOMException("aborted during error read", "AbortError"); },
}) as unknown as Response, async () => {
  const ac = new AbortController();
  await rejects("1d. api() preserves AbortError during error body read",
    () => api(BASE, "GET", "keys", undefined, { signal: ac.signal }), isAbortError);
});

// ---- 2. Empty command responses vs missing / malformed read data ------------

await withFetch(async (_url, init) => {
  if (init?.method === "POST") return new Response(null, { status: 204 });
  return new Response(null, { status: 204 });
}, async () => {
  const postRes = await api(BASE, "POST", "keys/actuation", { keys: ["a"], mm: 1.5 });
  check("2a. POST 204 No Content succeeds as valid empty command response", postRes === undefined);
  await rejects("2b. GET 204 No Content rejects as missing read data", () => api(BASE, "GET", "keys"),
    (e) => e instanceof Error && /empty/i.test(e.message));
});

await withFetch(async () => new Response("", { status: 200 }), async () => {
  const postRes = await api(BASE, "POST", "rgb/release");
  check("2c. POST 200 empty body succeeds as valid empty command response", postRes === undefined);
  await rejects("2d. GET 200 empty body rejects as missing read data", () => api(BASE, "GET", "keys"),
    (e) => e instanceof Error && /empty/i.test(e.message));
  await rejects("2e. POST connect with empty body rejects (expectJson)", () =>
    new LocalServerDriver(aulaDef, "aula:0", BASE).open(),
    (e) => e instanceof Error && /empty/i.test(e.message));
});

await withFetch(async () => new Response("{broken json", { status: 200 }), async () => {
  await rejects("2f. GET 200 malformed JSON rejects", () => api(BASE, "GET", "keys"),
    (e) => e instanceof Error && /invalid JSON/i.test(e.message));
  await rejects("2g. POST 200 non-empty malformed JSON rejects", () => api(BASE, "POST", "keys/actuation", {}),
    (e) => e instanceof Error && /invalid JSON/i.test(e.message));
});

await withFetch(async () => new Response("null", { status: 200 }), async () => {
  await rejects("2h. GET 200 JSON null rejects as missing read data", () => api(BASE, "GET", "keys"),
    (e) => e instanceof Error && /empty/i.test(e.message));
});

await withFetch(async (url) => {
  const path = String(url).slice(BASE.length);
  if (path === "devices") return new Response(JSON.stringify({ not: "an array" }), { status: 200 });
  if (path === "keys") return new Response(JSON.stringify([1, 2, 3]), { status: 200 });
  if (path === "advanced-keys") return new Response(JSON.stringify({ bad: true }), { status: 200 });
  return new Response(JSON.stringify({ ok: true }), { status: 200 });
}, async () => {
  const drv = new LocalServerDriver(aulaDef, "aula:0", BASE);
  await rejects("2i. serverDevices rejects non-array payload", () => serverDevices(BASE));
  await rejects("2j. getKeySettings rejects array payload", () => drv.getKeySettings());
  await rejects("2k. getAdvancedKeys rejects non-array payload", () => drv.getAdvancedKeys());
});

// ---- 3. HTTP 501 feature mapping & error status handling --------------------

await withFetch(async (url) => {
  const path = String(url).slice(BASE.length);
  if (path === "macros") {
    return new Response(JSON.stringify({ feature: "macros", error: "not implemented" }), { status: 501 });
  }
  if (path === "unknown-501") {
    return new Response(JSON.stringify({ feature: "not_a_known_feature", error: "custom 501" }), { status: 501 });
  }
  if (path === "plain-500") {
    return new Response("Internal Server Error", { status: 500 });
  }
  return new Response(JSON.stringify({ error: "bad key list" }), { status: 400 });
}, async () => {
  const drv = new LocalServerDriver(aulaDef, "aula:0", BASE);
  await rejects("3a. HTTP 501 with known feature maps to FeatureNotImplemented", () => drv.getMacros(),
    (e) => e instanceof FeatureNotImplemented && e.feature === "macros");
  await rejects("3b. HTTP 501 with unknown feature throws plain Error", () => api(BASE, "GET", "unknown-501"),
    (e) => e instanceof Error && !(e instanceof FeatureNotImplemented) && e.message === "custom 501");
  await rejects("3c. HTTP 500 plain text falls back to status message", () => api(BASE, "GET", "plain-500"),
    (e) => e instanceof Error && e.message === "local server error 500");
  await rejects("3d. HTTP 400 surfaces JSON error field", () => api(BASE, "POST", "keys/actuation", {}),
    (e) => e instanceof Error && e.message === "bad key list");
});

// ---- 4. Unreachable server & serverDevices probe/filter ---------------------

await withFetch(async () => {
  throw new TypeError("fetch failed");
}, async () => {
  const drv = new LocalServerDriver(aulaDef, "aula:0", BASE);
  await rejects("4a. unreachable server during open() gives friendly error", () => drv.open(),
    (e) => e instanceof Error && e.message.includes("isn't running"));
  await rejects("4b. unreachable server during getKeySettings() gives friendly error", () => drv.getKeySettings(),
    (e) => e instanceof Error && e.message.includes("isn't running"));
});

{
  let seenProbe = "";
  await withFetch(async (_url, init) => {
    const h = (init?.headers ?? {}) as Record<string, string>;
    seenProbe = h["X-Kaekey-Probe"] ?? "";
    return new Response(JSON.stringify([
      { id: "aula:0", keyboard: "aula-win68-he-max", name: "AULA", driver: "aula", target: "/dev/hidraw0", demo: false },
      { id: "aula@demo", keyboard: "aula-win68-he-max", name: "AULA Demo", driver: "demo", target: null, demo: true },
    ]), { status: 200 });
  }, async () => {
    const devs = await serverDevices(BASE, { probe: true });
    check("4c. serverDevices sends probe header and filters demo entries",
      seenProbe === "1" && devs.length === 1 && devs[0].id === "aula:0");
  });
}

// ---- 5. close(): idempotency, unreachable server, cleanup failure -----------

{
  const calls: { method: string; path: string }[] = [];
  let disconnectMode: "ok" | "unreachable" | "fail500" = "ok";

  await withFetch(async (url, init) => {
    const path = String(url).slice(BASE.length);
    const method = init?.method ?? "GET";
    calls.push({ method, path });
    if (path === "connect") {
      return new Response(JSON.stringify({
        connected: true,
        capabilities: ["actuation", "rgb_live"],
        switch_ids: [11, 1],
        info: { model: "WIN68HE MAX" },
      }), { status: 200 });
    }
    if (path === "disconnect") {
      if (disconnectMode === "unreachable") throw new TypeError("ECONNREFUSED");
      if (disconnectMode === "fail500") return new Response(JSON.stringify({ error: "HID close failed" }), { status: 500 });
      return new Response(JSON.stringify({ connected: false }), { status: 200 });
    }
    return new Response(JSON.stringify({ ok: true }), { status: 200 });
  }, async () => {
    // 5a. close() before open() is a no-op
    const d0 = new LocalServerDriver(aulaDef, "aula:0", BASE);
    await d0.close();
    check("5a. close() before open() sends zero requests", calls.length === 0);

    // 5b. Sequential repeated close() only sends POST disconnect once (no separate rgb/release)
    calls.length = 0;
    const d1 = new LocalServerDriver(aulaDef, "aula:0", BASE);
    await d1.open();
    await d1.rgbLiveSet({ a: [255, 0, 0] });
    await d1.close();
    await d1.close();
    const disconnects1 = calls.filter((c) => c.path === "disconnect");
    const releases1 = calls.filter((c) => c.path === "rgb/release");
    check("5b. repeated close() sends single disconnect and relies on server disconnect contract",
      disconnects1.length === 1 && releases1.length === 0,
      JSON.stringify(calls));

    // 5c. Concurrent double close() deduplicates in-flight disconnect
    calls.length = 0;
    await d1.open();
    await Promise.all([d1.close(), d1.close()]);
    check("5c. concurrent close() sends single POST disconnect",
      calls.filter((c) => c.path === "disconnect").length === 1);

    // 5d. Unreachable server during close() resolves cleanly and marks disconnected
    calls.length = 0;
    disconnectMode = "unreachable";
    await d1.open();
    await d1.close();
    await d1.close();
    check("5d. close() tolerates unreachable server and stays idempotent",
      calls.filter((c) => c.path === "disconnect").length === 1);

    // 5e. Server-reported cleanup failure (HTTP 500) surfaces error and clears connected state
    calls.length = 0;
    disconnectMode = "fail500";
    await d1.open();
    await rejects("5e1. close() surfaces server HTTP 500 cleanup failure", () => d1.close(),
      (e) => e instanceof Error && e.message === "HID close failed");
    await d1.close();
    check("5e2. second close() after cleanup failure is a no-op",
      calls.filter((c) => c.path === "disconnect").length === 1);
  });
}

// ---- 6. Cancellable Driver.getKeyColors(slot?, signal?) ---------------------

{
  const seenUrls: string[] = [];
  let mode: "ok" | "body-abort" = "ok";
  await withFetch(async (input, init) => {
    const url = String(input);
    seenUrls.push(url);
    if (init?.signal?.aborted) throw new DOMException("aborted", "AbortError");
    if (url.endsWith("/connect")) {
      return new Response(JSON.stringify({ connected: true, capabilities: ["rgb_effects"] }), { status: 200 });
    }
    if (url.endsWith("/disconnect")) {
      return new Response(JSON.stringify({ connected: false }), { status: 200 });
    }
    if (mode === "body-abort") {
      return {
        ok: true,
        status: 200,
        async text() { throw new DOMException("aborted", "AbortError"); },
        async json() { throw new DOMException("aborted", "AbortError"); },
      } as unknown as Response;
    }
    return new Response(JSON.stringify({ a: url.includes("slot=2") ? [1, 2, 3] : [9, 8, 7] }), { status: 200 });
  }, async () => {
    const drv: import("../src/lib/drivers/base.ts").Driver = new LocalServerDriver(aulaDef, "aula:0", BASE);
    await drv.open();
    seenUrls.length = 0;

    // Pre-abort
    const preAc = new AbortController();
    preAc.abort();
    await rejects("6a. getKeyColors pre-abort rejects with AbortError", () => drv.getKeyColors(2, preAc.signal), isAbortError);

    // Body decode abort
    mode = "body-abort";
    const bodyAc = new AbortController();
    await rejects("6b. getKeyColors preserves AbortError during HTTP body read",
      () => drv.getKeyColors(undefined, bodyAc.signal), isAbortError);

    // Normal completion for omitted and explicit slot
    mode = "ok";
    const cDefault = await drv.getKeyColors();
    const cSlot2 = await drv.getKeyColors(2);
    check("6c. getKeyColors succeeds for omitted and explicit slots after abort",
      cDefault.a.join(",") === "9,8,7" && cSlot2.a.join(",") === "1,2,3"
      && seenUrls.some((u) => u.endsWith("/key-colors"))
      && seenUrls.some((u) => u.endsWith("/key-colors?slot=2")),
      JSON.stringify({ cDefault, cSlot2, seenUrls }));

    await drv.close();
  });
}

// ---- 7. setDeviceSettings reconnect propagation & request serialization -----

{
  const seenBodies: unknown[] = [];
  let mode: "reconnect" | "omitted" | "false" | "empty200" | "empty204" | "http500" = "reconnect";
  await withFetch(async (input, init) => {
    const path = String(input).slice(BASE.length);
    if (path === "device" && init?.method === "POST") {
      seenBodies.push(JSON.parse(String(init.body)));
      if (mode === "reconnect") return new Response(JSON.stringify({ ok: true, reconnects: true }), { status: 200 });
      if (mode === "omitted") return new Response(JSON.stringify({ ok: true }), { status: 200 });
      if (mode === "false") return new Response(JSON.stringify({ ok: true, reconnects: false }), { status: 200 });
      if (mode === "empty200") return new Response("", { status: 200 });
      if (mode === "empty204") return new Response(null, { status: 204 });
      return new Response(JSON.stringify({ error: "polling failed" }), { status: 500 });
    }
    return new Response(JSON.stringify({ ok: true }), { status: 200 });
  }, async () => {
    const drv = new LocalServerDriver(aulaDef, "aula:0", BASE);

    mode = "reconnect";
    const r1 = await drv.setDeviceSettings({
      pollingRate: 2000,
      sleepTimers: { backlightOffMin: 5, deepSleepMin: 15 },
    });
    check("7a. setDeviceSettings returns { reconnects: true } when server explicitly sets reconnects: true",
      r1?.reconnects === true, JSON.stringify(r1));
    check("7a2. setDeviceSettings preserves snake_case request serialization including sleep_timers",
      JSON.stringify(seenBodies[0]) === JSON.stringify({
        polling_rate: 2000,
        sleep_timers: { backlight_off_min: 5, deep_sleep_min: 15 },
      }),
      JSON.stringify(seenBodies[0]));

    mode = "omitted";
    check("7b. setDeviceSettings treats omitted reconnects flag as undefined",
      (await drv.setDeviceSettings({ pollingRate: 1000 })) === undefined);

    mode = "false";
    check("7c. setDeviceSettings treats reconnects: false as undefined",
      (await drv.setDeviceSettings({ pollingRate: 1000 })) === undefined);

    mode = "empty200";
    check("7d. setDeviceSettings treats empty HTTP 200 as undefined",
      (await drv.setDeviceSettings({ osMode: "mac" })) === undefined);

    mode = "empty204";
    check("7e. setDeviceSettings treats HTTP 204 as undefined",
      (await drv.setDeviceSettings({ osMode: "win" })) === undefined);

    mode = "http500";
    await rejects("7f. setDeviceSettings preserves HTTP errors",
      () => drv.setDeviceSettings({ pollingRate: 4000 }),
      (e) => e instanceof Error && e.message === "polling failed");
  });
}

// ---- 8. Boundary validation of malformed server responses -------------------

{
  const malformedCases: Array<{
    name: string;
    endpoint: string;
    field: string;
    payload: unknown;
    call: (drv: LocalServerDriver) => Promise<unknown>;
  }> = [
    {
      name: "8a. getLighting rejects effects: {}",
      endpoint: "lighting",
      field: "effects",
      payload: { settings: { effect: 0 }, effects: {}, sleep_options: [0, 5] },
      call: (d) => d.getLighting(),
    },
    {
      name: "8b. getLighting rejects non-object settings",
      endpoint: "lighting",
      field: "settings",
      payload: { settings: [], effects: ["Static"], sleep_options: [0] },
      call: (d) => d.getLighting(),
    },
    {
      name: "8c. getLighting rejects non-array sleep_options",
      endpoint: "lighting",
      field: "sleep_options",
      payload: { settings: { effect: 0 }, effects: ["Static"], sleep_options: "never" },
      call: (d) => d.getLighting(),
    },
    {
      name: "8d. getSideLighting rejects effects: 42",
      endpoint: "side-lighting",
      field: "effects",
      payload: { settings: { effect: 0 }, effects: 42, max_brightness: 4, max_speed: 4 },
      call: (d) => d.getSideLighting(),
    },
    {
      name: "8e. getSideLighting rejects missing max_brightness",
      endpoint: "side-lighting",
      field: "max_brightness",
      payload: { settings: { effect: 0 }, effects: ["Off"], max_speed: 4 },
      call: (d) => d.getSideLighting(),
    },
    {
      name: "8f. getSideLighting rejects missing max_speed",
      endpoint: "side-lighting",
      field: "max_speed",
      payload: { settings: { effect: 0 }, effects: ["Off"], max_brightness: 4 },
      call: (d) => d.getSideLighting(),
    },
    {
      name: "8g. getMacros rejects slots: {}",
      endpoint: "macros",
      field: "slots",
      payload: { count: 4, max_bytes: 256, slots: {} },
      call: (d) => d.getMacros(),
    },
    {
      name: "8h. getMacros rejects non-array slot events",
      endpoint: "macros",
      field: "slots[0].events",
      payload: { count: 1, max_bytes: 64, slots: [{ slot: 0, repeat: 1, events: {} }] },
      call: (d) => d.getMacros(),
    },
    {
      name: "8i. getMacros rejects missing count",
      endpoint: "macros",
      field: "count",
      payload: { max_bytes: 64, slots: [] },
      call: (d) => d.getMacros(),
    },
    {
      name: "8j. getDeviceSettings rejects array payload",
      endpoint: "device",
      field: "device",
      payload: [],
      call: (d) => d.getDeviceSettings(),
    },
  ];

  for (const tc of malformedCases) {
    await withFetch(async () => new Response(JSON.stringify(tc.payload), { status: 200 }), async () => {
      const drv = new LocalServerDriver(aulaDef, "aula:0", BASE);
      await rejects(tc.name, () => tc.call(drv),
        (e) => e instanceof Error && !(e instanceof TypeError)
          && e.message.includes(tc.endpoint)
          && e.message.includes(tc.field));
    });
  }

  // Valid payloads and cancellation still succeed on validated endpoints
  await withFetch(async (input, init) => {
    if (init?.signal?.aborted) throw new DOMException("aborted", "AbortError");
    const path = String(input).slice(BASE.length);
    if (path === "lighting") {
      return new Response(JSON.stringify({
        settings: { effect: 1, brightness: 3, speed: 2, color_index: 0, colors: [[255, 0, 0]] },
        effects: ["Static", "Custom"],
        sleep_options: [0, 5, 10],
        custom_slots: 2,
      }), { status: 200 });
    }
    if (path === "side-lighting") {
      return new Response(JSON.stringify({
        settings: { on: true, effect: 0, brightness: 2, speed: 1, rainbow: false, color: [1, 2, 3] },
        effects: ["Static", "Wave"],
        static_effect: 0,
        always_rainbow: [1],
        min_brightness: 0,
        max_brightness: 4,
        max_speed: 4,
      }), { status: 200 });
    }
    if (path === "macros") {
      return new Response(JSON.stringify({
        count: 2,
        max_bytes: 128,
        slots: [{ slot: 0, repeat: 1, bytes_used: 8, events: [{ code: 4, down: true, delay_ms: 10 }] }],
      }), { status: 200 });
    }
    if (path === "device") {
      return new Response(JSON.stringify({
        polling_rate: 1000,
        polling_rates: [1000, 2000],
        sleep_timers: { backlight_off_min: 3 },
      }), { status: 200 });
    }
    return new Response(JSON.stringify({ ok: true }), { status: 200 });
  }, async () => {
    const drv = new LocalServerDriver(aulaDef, "aula:0", BASE);
    const lighting = await drv.getLighting();
    const side = await drv.getSideLighting();
    const macros = await drv.getMacros();
    const device = await drv.getDeviceSettings();
    check("8k. valid lighting/side-lighting/macros/device payloads parse cleanly",
      lighting.customEffect === 1 && lighting.customSlots === 2
      && side.maxBrightness === 4 && side.maxSpeed === 4 && side.alwaysRainbow?.[0] === 1
      && macros.slots[0].events[0].delayMs === 10 && macros.slots[0].bytesUsed === 8
      && device.pollingRate === 1000 && device.sleepTimers?.backlightOffMin === 3);

    const ac = new AbortController();
    ac.abort();
    await rejects("8l. validated endpoints preserve AbortError", () => drv.getLighting(ac.signal), isAbortError);
    await rejects("8m. getSideLighting preserves AbortError", () => drv.getSideLighting(ac.signal), isAbortError);
    await rejects("8n. getMacros preserves AbortError", () => drv.getMacros(ac.signal), isAbortError);
  });
}

console.log(`local server: ${pass} passed, ${fails.length} failed`);
if (fails.length) {
  for (const f of fails) console.error("  FAIL", f);
  process.exit(1);
}
