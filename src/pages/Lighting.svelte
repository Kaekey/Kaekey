<script lang="ts">
  import AngleDial from "../components/AngleDial.svelte";
  import Card from "../components/Card.svelte";
  import FeatureGate from "../components/FeatureGate.svelte";
  import Slider from "../components/Slider.svelte";
  import Toggle from "../components/Toggle.svelte";
  import { isAbortError, type Driver } from "../lib/drivers/base";
  import { buildZoneTemplate, type ZoneTemplateId } from "../lib/key-groups";
  import { isAnimatedLightingPreview, previewSpeedHz, renderLightingPreview } from "../lib/lighting-preview";
  import { type AudioVisMode, renderAudioVisualizer, sampleScreenToKeys } from "../lib/live-fx";
  import { app } from "../lib/state.svelte";
  import {
    CAPTURE_ENDED, captureSupport, SCREEN_GRID, startAudioCapture, startScreenCapture,
    type CaptureSession, type CaptureSupport,
  } from "../lib/native-capture";
  import { desktop, saveFile } from "../lib/platform";
  import { toast } from "../lib/toasts.svelte";
  import type {
    EffectDirectionControl, KeyMap, LightingInfo, LightingSettings, Rgb, SideLightingInfo, SideLightingSettings,
  } from "../lib/types";
  import { hexToRgb, hslToRgb, plural, rgbToHex as toHex } from "../lib/util";
  import { keyCenters, renderAngledWave } from "../lib/wave";

  const swatches = ["#ff3b5c", "#ff9f1a", "#ffe14d", "#3ddc84", "#22d3ee", "#7c5cff", "#ff5cf0", "#ffffff"];
  const ZONE_TEMPLATES: { id: ZoneTemplateId; label: string; title: string }[] = [
    { id: "wasd", label: "WASD accent", title: "Highlight WASD in your chosen colour over a soft complementary base" },
    { id: "gaming", label: "Gaming zones", title: "Highlight WASD, FPS/MOBA ability keys and arrows in two accent tones" },
    { id: "modifiers", label: "Modifiers accent", title: "Accent modifiers, F-row and navigation keys against a subtle alpha base" },
    { id: "two-tone", label: "Two-tone gradient", title: "Smooth horizontal gradient from your chosen colour across the board" },
    { id: "heatmap", label: "Actuation heatmap", title: "Colour every key by its current actuation depth (fast = red/orange, deep = blue)" },
    { id: "clear", label: "Clear all (off)", title: "Turn all keys black (off) so you can paint only specific zones" },
  ];
  const allKeys = $derived(app.def!.layout.flat());
  const centers = $derived(keyCenters(app.def!.layout));

  const DEFAULT_ANGLE_2WAY: EffectDirectionControl = {
    kind: "angle",
    angles: [
      { value: 0, angle: 0, label: "Left → Right" },
      { value: 1, angle: 180, label: "Right → Left" },
    ],
  };

  // ---- saved lighting -------------------------------------------------------
  let info = $state<LightingInfo | null>(null);
  let loadError = $state<string | null>(null);
  let customSlot = $state(0);
  const s = $derived(info?.settings);
  const customSlotCount = $derived(Math.max(1, info?.customSlots ?? 1));
  const isStatic = $derived(s?.effect === info?.staticEffect);
  const isCustom = $derived(s?.effect === info?.customEffect);
  const dirControl = $derived<EffectDirectionControl | null>(
    !info || !s
      ? null
      : (info.effectDirections
          ? (info.effectDirections[s.effect] ?? null)
          : (!isStatic && !isCustom ? DEFAULT_ANGLE_2WAY : null)),
  );
  const currentOpt = $derived(s?.option ?? (s?.direction ? 1 : 0));
  const currentAngle = $derived(
    dirControl?.kind === "angle"
      ? (dirControl.angles.find((a) => a.value === currentOpt)?.angle ?? dirControl.angles[0].angle)
      : 0,
  );

  // ---- light bar & side strips (rgb_side) -----------------------------------
  let sideInfo = $state<SideLightingInfo | null>(null);
  let sideError = $state<string | null>(null);
  const side = $derived(sideInfo?.settings);
  const sideIsStatic = $derived(side?.effect === sideInfo?.staticEffect);
  const sideAlwaysRainbow = $derived(!!(side && sideInfo?.alwaysRainbow?.includes(side.effect)));

  async function loadLighting(signal?: AbortSignal) {
    const drv = app.driver;
    if (!drv?.has("rgb_effects")) { info = null; loadError = null; return; }
    loadError = null;
    try {
      const l = await drv.getLighting(signal);
      if (signal?.aborted) return;
      info = l;
      if (l.settings.effect === l.customEffect && l.settings.option != null) {
        customSlot = Math.max(0, Math.min(Math.max(1, l.customSlots ?? 1) - 1, l.settings.option));
      }
    } catch (e) {
      if (signal?.aborted || isAbortError(e)) return;
      info = null;
      loadError = (e as Error).message;
    }
  }

  async function loadSideLighting(signal?: AbortSignal) {
    const drv = app.driver;
    if (!drv?.has("rgb_side")) { sideInfo = null; sideError = null; return; }
    sideError = null;
    try {
      const l = await drv.getSideLighting(signal);
      if (signal?.aborted) return;
      sideInfo = l;
    } catch (e) {
      if (signal?.aborted || isAbortError(e)) return;
      sideInfo = null;
      sideError = (e as Error).message;
    }
  }

  $effect(() => {
    void app.revision; // reload after undo / profile switch
    void app.driver;
    const ac = new AbortController();
    void loadLighting(ac.signal);
    void loadSideLighting(ac.signal);
    return () => ac.abort();
  });

  async function set(change: Partial<LightingSettings>, label: string) {
    if (!info) return;
    const before = $state.snapshot(info.settings);
    const prev = Object.fromEntries(Object.keys(change).map((k) => [k, before[k as keyof LightingSettings]])) as Partial<LightingSettings>;
    Object.assign(info.settings, change); // optimistic
    const ok = await app.apply(label, (d) => d.setLighting(change), { reload: false, undo: (d) => d.setLighting(prev) });
    if (!ok) info.settings = before;
  }

  async function selectCustomSlot(slot: number) {
    customSlot = slot;
    if (info && s && isCustom && s.on) {
      await set({ option: slot }, `Custom slot ${slot + 1}`);
    }
  }

  function setSlot(i: number, hex: string) {
    const colors = $state.snapshot(info!.settings.colors);
    colors[i] = hexToRgb(hex);
    set({ colors }, `Colour ${i + 1} set`);
  }

  async function setSide(change: Partial<SideLightingSettings>, label: string) {
    if (!sideInfo) return;
    const before = $state.snapshot(sideInfo.settings);
    const prev = Object.fromEntries(Object.keys(change).map((k) => [k, before[k as keyof SideLightingSettings]])) as Partial<SideLightingSettings>;
    Object.assign(sideInfo.settings, change); // optimistic
    const ok = await app.apply(label, (d) => d.setSideLighting(change), { reload: false, undo: (d) => d.setSideLighting(prev) });
    if (!ok) sideInfo.settings = before;
  }

  // ---- unified live RGB streams (Wave, Screen Sync, Audio Visualizer) -------
  type LiveMode = "none" | "wave" | "screen" | "audio";
  let liveMode = $state<LiveMode>("none");
  const waveRunning = $derived(liveMode === "wave");
  const screenRunning = $derived(liveMode === "screen");
  const audioRunning = $derived(liveMode === "audio");

  // ---- passive board lighting preview (Static, saved Custom, animated effects) ----
  let savedCustomColors = $state.raw<KeyMap<Rgb>>({});
  const hasLiveTakeover = $derived(liveMode !== "none" || Object.keys(app.liveColors).length > 0);

  // Read the active saved per-key custom slot from hardware whenever Custom (per-key) is shown.
  $effect(() => {
    void app.revision;
    const drv = app.driver;
    const slot = customSlot;
    if (!drv?.has("rgb_effects") || !isCustom) return;
    let cancelled = false;
    void drv.getKeyColors(slot).then((colors) => {
      if (!cancelled && app.driver === drv) savedCustomColors = colors;
    }).catch(() => undefined);
    return () => { cancelled = true; };
  });

  // Drive app.previewColors from the keyboard's active LightingInfo whenever no live takeover is active.
  $effect(() => {
    const curInfo = info;
    const pts = centers;
    const custom = savedCustomColors;
    const takeover = hasLiveTakeover;
    if (!curInfo || !pts.length) {
      app.previewColors = {};
      return;
    }
    if (takeover) return;

    const snap = $state.snapshot(curInfo);
    const reducedMotion = typeof window !== "undefined"
      && window.matchMedia?.("(prefers-reduced-motion: reduce)").matches;
    if (!isAnimatedLightingPreview(snap) || reducedMotion) {
      app.previewColors = renderLightingPreview(pts, snap, 0, custom);
      return;
    }

    let rafId = 0;
    let phase = 0;
    let lastTs = performance.now();
    let lastDraw = 0;
    const speedHz = previewSpeedHz(snap.settings, snap.maxSpeed);

    const tick = (now: number) => {
      const dt = Math.min(0.1, Math.max(0, (now - lastTs) / 1000));
      lastTs = now;
      phase = (phase + dt * speedHz) % 1;
      if (now - lastDraw >= 33) {
        lastDraw = now;
        app.previewColors = renderLightingPreview(pts, snap, phase, custom);
      }
      rafId = requestAnimationFrame(tick);
    };
    app.previewColors = renderLightingPreview(pts, snap, 0, custom);
    rafId = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(rafId);
  });

  $effect(() => () => { app.previewColors = {}; });

  // Wave controls
  let waveAngle = $state(45);
  let waveSpeed = $state(0.8);        // cycles per second
  let waveBrightness = $state(100);   // percent
  let waveRainbow = $state(true);
  let waveColor = $state("#7c5cff");

  // Screen Color Sync (Ambilight) controls
  let screenBrightness = $state(100); // percent
  let screenSaturation = $state(1.3); // 0.5..2.0

  // Audio Visualizer controls
  const AUDIO_MODES: { value: AudioVisMode; label: string }[] = [
    { value: "bars", label: "Upright" },
    { value: "separate", label: "Separate" },
    { value: "intersect", label: "Intersect" },
    { value: "pulse", label: "Pulse" },
    { value: "wave", label: "Ripple" },
  ];
  let audioVisMode = $state<AudioVisMode>("bars");
  let audioSensitivity = $state(1.4);
  let audioBrightness = $state(100);
  let audioRainbow = $state(true);
  let audioColor = $state("#22d3ee");

  let liveToken = 0;
  let liveLoop: Promise<void> | null = null;
  /** Screen / audio capture (desktop app only; see lib/native-capture.ts). */
  let activeCapture: CaptureSession | null = null;
  let capture = $state<CaptureSupport>({ screen: false, screenPicker: false, mic: false, system: false });
  if (desktop) void captureSupport().then((s) => (capture = s));

  function cleanupMedia() {
    if (activeCapture) {
      void activeCapture.stop();
      activeCapture = null;
    }
  }

  /** A capture read failed: the stream ended from the system side (or broke). */
  function captureEnded(what: string, err: unknown) {
    const msg = err instanceof Error ? err.message : String(err);
    void stopLive(true, msg === CAPTURE_ENDED ? `${what} stopped` : `${what} stopped: ${msg}`);
  }

  async function stopLive(release = true, toastLabel?: string) {
    const prevMode = liveMode;
    liveMode = "none";
    liveToken++;
    cleanupMedia();
    if (liveLoop) {
      await liveLoop.catch(() => undefined);
      liveLoop = null;
    }
    if (release && prevMode !== "none" && app.driver?.has("rgb_live")) {
      const msg = toastLabel ?? (
        prevMode === "wave" ? "Live wave stopped"
        : prevMode === "screen" ? "Screen sync stopped"
        : "Audio visualizer stopped"
      );
      await app.apply(msg, async (d) => {
        await d.rgbLiveRelease();
        app.liveColors = {};
      }, { reload: false });
    }
  }

  /** A live stream that fails partway (HID error, sleeping keyboard) must still leave live mode:
   *  otherwise the driver keeps holding the lighting and later lighting changes never reach it. */
  async function releaseAfterFailure(drv: Driver, what: string, err: unknown) {
    app.liveColors = {};
    toast(`${what} stopped: ${err instanceof Error ? err.message : String(err)}`, "error");
    // Give the keyboard its own lighting back, or it stays frozen on the last live frame. Retried:
    // whatever made the stream fail (a busy or briefly unresponsive keyboard) may still be passing.
    for (let attempt = 0; attempt < 3 && app.driver === drv; attempt++) {
      try { await drv.rgbLiveRelease(); return; } catch { await new Promise((r) => setTimeout(r, 400)); }
    }
  }

  /** Live frames tolerate a few failed writes in a row (a busy keyboard, a USB hiccup); only a
   *  run of failures ends the effect. */
  const MAX_FRAME_FAILURES = 8;
  function frameSender(drv: Driver) {
    let failures = 0;
    return async (frame: KeyMap<Rgb>) => {
      try {
        await drv.rgbLiveSet(frame);
        failures = 0;
      } catch (e) {
        if (++failures >= MAX_FRAME_FAILURES) throw e;
        await new Promise((r) => setTimeout(r, 100));
      }
    };
  }

  // Lets the app stop the live effect before it quits (see App.svelte).
  $effect(() => {
    const stop = () => stopLive(false);
    app.liveStop = stop;
    return () => { if (app.liveStop === stop) app.liveStop = null; };
  });

  async function startWave() {
    const drv = app.driver;
    if (!drv?.has("rgb_live") || waveRunning) return;
    if (liveMode !== "none") await stopLive(false);
    liveMode = "wave";
    const myToken = ++liveToken;
    const frameIntervalMs = drv.wireless ? 180 : 50; // ~20 fps wired, ~5.5 fps on 2.4 GHz wireless
    let phase = 0;
    let lastTs = performance.now();

    const sendFrame = frameSender(drv);
    liveLoop = (async () => {
      try {
        while (liveMode === "wave" && liveToken === myToken && app.driver === drv) {
          const now = performance.now();
          const dt = Math.min(0.25, (now - lastTs) / 1000);
          lastTs = now;
          phase = (phase + dt * waveSpeed) % 1;

          const frame = renderAngledWave(centers, {
            angleDeg: waveAngle,
            phase,
            rainbow: waveRainbow,
            color: hexToRgb(waveColor),
            brightness: waveBrightness / 100,
          });
          app.liveColors = frame;
          await sendFrame(frame);

          const elapsed = performance.now() - now;
          await new Promise<void>((r) => setTimeout(r, Math.max(10, frameIntervalMs - elapsed)));
        }
      } catch (e) {
        if (liveToken === myToken) void releaseAfterFailure(drv, "Live wave", e);
      } finally {
        if (liveToken === myToken) liveMode = "none";
      }
    })();
  }

  async function startScreenSync() {
    const drv = app.driver;
    if (!drv?.has("rgb_live") || screenRunning || !capture.screen) return;
    if (liveMode !== "none") await stopLive(false);
    const myToken = ++liveToken;

    let session: CaptureSession | null;
    try {
      session = await startScreenCapture(); // the system asks which screen to share
    } catch (e) {
      toast(`Couldn't start screen sync: ${(e as Error).message}`, "error");
      return;
    }
    if (!session) return; // cancelled
    if (liveToken !== myToken || app.driver !== drv) { void session.stop(); return; }

    activeCapture = session;
    liveMode = "screen";
    toast("Screen sync started", "ok", 1600);
    const screenIntervalMs = drv.wireless ? 180 : 50;
    const { width: w, height: h } = SCREEN_GRID;

    const sendFrame = frameSender(drv);
    liveLoop = (async () => {
      try {
        while (liveMode === "screen" && liveToken === myToken && app.driver === drv) {
          const now = performance.now();
          let rgba: Uint8Array;
          try {
            rgba = await session.read();
          } catch (e) {
            if (liveToken === myToken) captureEnded("Screen sync", e);
            return;
          }
          if (liveToken !== myToken) break;
          if (rgba.length === w * h * 4) { // empty until the first frame arrives
            const frame = sampleScreenToKeys(centers, rgba, w, h, {
              brightness: screenBrightness / 100,
              saturation: screenSaturation,
            });
            app.liveColors = frame;
            await sendFrame(frame);
          }
          const elapsed = performance.now() - now;
          await new Promise<void>((r) => setTimeout(r, Math.max(15, screenIntervalMs - elapsed)));
        }
      } catch (e) {
        if (liveToken === myToken) void releaseAfterFailure(drv, "Screen sync", e);
      } finally {
        if (liveToken === myToken) {
          cleanupMedia();
          liveMode = "none";
        }
      }
    })();
  }

  async function startAudioVis(source: "mic" | "system") {
    const drv = app.driver;
    if (!drv?.has("rgb_live") || audioRunning || !capture[source]) return;
    if (liveMode !== "none") await stopLive(false);
    const myToken = ++liveToken;

    let session: CaptureSession;
    try {
      session = await startAudioCapture(source);
    } catch (e) {
      toast(`Couldn't start audio visualizer: ${(e as Error).message}`, "error");
      return;
    }
    if (liveToken !== myToken || app.driver !== drv) { void session.stop(); return; }

    activeCapture = session;
    liveMode = "audio";
    toast(source === "mic" ? "Audio visualizer started (Mic)" : "Audio visualizer started (System audio)", "ok", 1600);
    const audioIntervalMs = drv.wireless ? 180 : 42;

    let phase = 0;
    let lastTs = performance.now();
    const sendFrame = frameSender(drv);
    liveLoop = (async () => {
      try {
        while (liveMode === "audio" && liveToken === myToken && app.driver === drv) {
          const now = performance.now();
          const dt = Math.min(0.25, (now - lastTs) / 1000);
          lastTs = now;
          phase = (phase + dt * 0.25) % 1;

          let bins: Uint8Array;
          try {
            bins = await session.read();
          } catch (e) {
            if (liveToken === myToken) captureEnded("Audio visualizer", e);
            return;
          }
          if (liveToken !== myToken) break;
          const frame = renderAudioVisualizer(centers, bins, {
            mode: audioVisMode,
            brightness: audioBrightness / 100,
            rainbow: audioRainbow,
            color: hexToRgb(audioColor),
            sensitivity: audioSensitivity,
            phase,
          });
          app.liveColors = frame;
          await sendFrame(frame);

          const elapsed = performance.now() - now;
          await new Promise<void>((r) => setTimeout(r, Math.max(12, audioIntervalMs - elapsed)));
        }
      } catch (e) {
        if (liveToken === myToken) void releaseAfterFailure(drv, "Audio visualizer", e);
      } finally {
        if (liveToken === myToken) {
          cleanupMedia();
          liveMode = "none";
        }
      }
    })();
  }

  // Stop any live stream (or pending capture picker) cleanly on page leave or driver disconnect/switch.
  $effect(() => {
    const drv = app.driver;
    return () => {
      liveToken++;
      if (liveMode === "none") return;
      liveMode = "none";
      cleanupMedia();
      const loop = liveLoop;
      liveLoop = null;
      (loop ?? Promise.resolve()).finally(() => {
        if (drv && app.driver === drv && drv.has("rgb_live")) {
          drv.rgbLiveRelease().catch(() => undefined);
          app.liveColors = {};
        }
      });
    };
  });

  let rgbImportInput = $state<HTMLInputElement | undefined>();
  let copyTargetSlot = $state(1);
  $effect(() => {
    if (customSlotCount > 1 && (copyTargetSlot === customSlot || copyTargetSlot >= customSlotCount)) {
      copyTargetSlot = (customSlot + 1) % customSlotCount;
    }
  });

  // ---- live colours (paint keys) -------------------------------------------
  async function push(colors: KeyMap<Rgb>, label: string) {
    if (liveMode !== "none") await stopLive(false);
    const prev = $state.snapshot(app.liveColors);
    const next = { ...prev, ...colors };
    await app.apply(label, async (d) => {
      await d.rgbLiveSet(next);
      app.liveColors = next;
    }, {
      reload: false,
      undo: async (d) => {
        if (Object.keys(prev).length) {
          await d.rgbLiveSet(prev);
          app.liveColors = prev;
        } else {
          await d.rgbLiveRelease();
          app.liveColors = {};
        }
      },
    });
  }
  const paint = (ids: string[]) => Object.fromEntries(ids.map((id) => [id, hexToRgb(app.ui.color)]));

  function rainbow() {
    // Hue follows each key's horizontal position.
    const colors: KeyMap<Rgb> = {};
    const width = Math.max(...app.def!.layout.map((row) => row.reduce((sum, k) => sum + (k.x ?? 0) + (k.w ?? 1), 0)));
    for (const row of app.def!.layout) {
      let x = 0;
      for (const k of row) {
        x += k.x ?? 0;
        colors[k.id] = hslToRgb((x / width) * 360, 1, 0.5);
        x += k.w ?? 1;
      }
    }
    push(colors, "Rainbow");
  }

  function applyZoneTemplate(id: ZoneTemplateId, label: string) {
    if (!app.def) return;
    const colors = buildZoneTemplate(app.def, id, hexToRgb(app.ui.color), app.settings);
    push(colors, `Applied “${label}” template`);
  }

  /** Keep the painted colours: save them per key to the selected slot and switch to the custom effect. */
  async function savePainted() {
    if (!info || info.customEffect == null) return;
    if (liveMode !== "none") await stopLive(false);
    const slot = customSlot;
    const painted = $state.snapshot(app.liveColors);
    let before: { colors: KeyMap<Rgb>; lighting: LightingSettings } | null = null;
    const slotLabel = customSlotCount > 1 ? ` to slot ${slot + 1}` : " to the keyboard";
    const ok = await app.apply(`Saved ${plural(Object.keys(painted).length, "key colour")}${slotLabel}`, async (d: Driver) => {
      before ??= { colors: await d.getKeyColors(slot), lighting: (await d.getLighting()).settings };
      await d.setKeyColors(painted, slot);
      await d.setLighting({ effect: info!.customEffect, option: slot, on: true });
      await d.rgbLiveRelease();
    }, { reload: false, undo: async (d) => {
      if (!before) return;
      await d.setKeyColors(Object.fromEntries(Object.keys(painted).map((id) => [id, before!.colors[id]])), slot);
      await d.setLighting({ effect: before.lighting.effect, option: before.lighting.option, on: before.lighting.on });
    } });
    if (ok) {
      app.liveColors = {};
      app.revision++;
    }
  }

  async function duplicateCustomSlot() {
    if (!app.driver?.has("rgb_effects") || customSlotCount <= 1) return;
    const src = customSlot;
    const dst = copyTargetSlot === src ? (src + 1) % customSlotCount : copyTargetSlot;
    let prevDst: KeyMap<Rgb> | null = null;
    let srcColors: KeyMap<Rgb> | null = null;
    await app.apply(`Copied Slot ${src + 1} → Slot ${dst + 1}`, async (d) => {
      srcColors ??= Object.keys(app.liveColors).length ? $state.snapshot(app.liveColors) : await d.getKeyColors(src);
      prevDst ??= await d.getKeyColors(dst);
      await d.setKeyColors(srcColors, dst);
    }, {
      reload: false,
      undo: async (d) => { if (prevDst) await d.setKeyColors(prevDst, dst); },
    });
  }

  async function exportRgbSlot() {
    if (!app.driver) return;
    try {
      const colors = Object.keys(app.liveColors).length
        ? $state.snapshot(app.liveColors)
        : (app.driver.has("rgb_effects") ? await app.driver.getKeyColors(customSlot) : {});
      const payload = {
        format: "kaekey-rgb",
        version: 1,
        keyboardId: app.def?.id,
        slot: customSlot,
        exportedAt: new Date().toISOString(),
        colors,
      };
      if (await saveFile(`kaekey-rgb-slot-${customSlot + 1}.json`, JSON.stringify(payload, null, 2))) {
        toast(`Exported per-key RGB (Slot ${customSlot + 1})`, "ok", 1800);
      }
    } catch (e) {
      toast(`Export failed: ${(e as Error).message}`, "error");
    }
  }

  async function onRgbFileSelected(e: Event) {
    const input = e.currentTarget as HTMLInputElement;
    const file = input.files?.[0];
    input.value = "";
    if (!file) return;
    try {
      const raw = JSON.parse(await file.text()) as { format?: string; colors?: Record<string, unknown> };
      if (!raw || (raw.format !== "kaekey-rgb" && raw.format !== "viber-rgb") || !raw.colors || typeof raw.colors !== "object") {
        throw new Error('Expected a "kaekey-rgb" JSON file');
      }
      const validIds = new Set(allKeys.map((k) => k.id));
      const imported: KeyMap<Rgb> = {};
      for (const [id, col] of Object.entries(raw.colors)) {
        if (!validIds.has(id) || !Array.isArray(col) || col.length < 3) continue;
        imported[id] = [
          Math.max(0, Math.min(255, Math.round(Number(col[0]) || 0))),
          Math.max(0, Math.min(255, Math.round(Number(col[1]) || 0))),
          Math.max(0, Math.min(255, Math.round(Number(col[2]) || 0))),
        ];
      }
      if (!Object.keys(imported).length) throw new Error("No matching key colours found for this keyboard");
      await push(imported, `Loaded ${plural(Object.keys(imported).length, "key colour")} from file`);
    } catch (err) {
      toast(`Import failed: ${(err as Error).message}`, "error");
    }
  }

  async function showSaved() {
    if (liveMode !== "none") await stopLive(false);
    const slot = customSlot;
    await app.apply(null, async (d) => {
      const saved = await d.getKeyColors(slot);
      await d.rgbLiveSet(saved);
      app.liveColors = saved;
    }, { reload: false });
  }

  async function stopPainting() {
    if (liveMode !== "none") {
      await stopLive(true);
      return;
    }
    await app.apply("Painting stopped", async (d) => {
      await d.rgbLiveRelease();
      app.liveColors = {};
    }, { reload: false });
  }
</script>

<div class="page">
  <div class="grid two">
    <FeatureGate feature="rgb_effects">
      <Card title="Lighting effect">
        {#snippet actions()}
          {#if s}<Toggle label="Lighting on" checked={s.on} onchange={(on) => set({ on }, on ? "Lighting on" : "Lighting off")} />{/if}
        {/snippet}
        {#if info && s}
          <div class="choice-grid" role="radiogroup" aria-label="Effect">
            {#each info.effects as name, i}
              <button class="choice" class:active={s.effect === i} role="radio" aria-checked={s.effect === i} disabled={!s.on}
                onclick={() => set({ effect: i }, `Effect: ${name}`)}>{name}</button>
            {/each}
          </div>
          <div class="fields">
            <div class="field"><span>Brightness</span>
              <Slider min={0} max={info.maxBrightness} step={1} value={s.brightness} label="Brightness" unit="" disabled={!s.on}
                onchange={(v) => set({ brightness: v }, `Brightness ${v}`)} /></div>
            <div class="field"><span>Speed</span>
              <Slider min={0} max={info.maxSpeed} step={1} value={s.speed} label="Speed" unit="" disabled={!s.on || isStatic || isCustom}
                onchange={(v) => set({ speed: v }, `Speed ${v}`)} /></div>
          </div>

          {#if dirControl?.kind === "angle"}
            <div class="field">
              <span>Direction</span>
              <AngleDial
                label="Effect direction"
                angle={currentAngle}
                snaps={dirControl.angles}
                disabled={!s.on}
                onchange={(deg, snapVal) => {
                  const opt = snapVal ?? 0;
                  set({ option: opt, direction: opt === 1 }, `Direction ${deg}°`);
                }}
              />
            </div>
          {:else if dirControl?.kind === "variant"}
            <div class="field">
              <span>Pattern style</span>
              <div class="segmented wrap" role="radiogroup" aria-label="Pattern style">
                {#each dirControl.options as opt}
                  <button
                    class:active={currentOpt === opt.value}
                    role="radio"
                    aria-checked={currentOpt === opt.value}
                    disabled={!s.on}
                    onclick={() => set({ option: opt.value, direction: opt.value === 1 }, `Style: ${opt.label}`)}
                  >{opt.label}</button>
                {/each}
              </div>
            </div>
          {:else if isCustom && customSlotCount > 1}
            <div class="field">
              <span>Custom per-key slot</span>
              <div class="segmented" role="radiogroup" aria-label="Active custom slot">
                {#each { length: customSlotCount } as _, idx}
                  <button class:active={customSlot === idx} role="radio" aria-checked={customSlot === idx}
                    disabled={!s.on} onclick={() => selectCustomSlot(idx)}>Slot {idx + 1}</button>
                {/each}
              </div>
            </div>
          {/if}

          <div class="row between wrap gap">
            <label class="row gap"><span class="muted small">Turn off after</span>
              <select class="input" aria-label="Sleep timer" value={s.sleepMinutes}
                onchange={(e) => set({ sleepMinutes: +e.currentTarget.value }, "Sleep timer set")}>
                {#each info.sleepOptions as m}<option value={m}>{m ? `${m} min idle` : "Never"}</option>{/each}
              </select></label>
          </div>
        {:else if loadError}
          <div class="row between wrap gap">
            <p class="note warn-text">Couldn't read lighting: {loadError}</p>
            <button type="button" class="btn small" onclick={() => loadLighting()}>Retry</button>
          </div>
        {:else}
          <p class="muted">Reading lighting…</p>
        {/if}
      </Card>
    </FeatureGate>

    {#if info && s && app.driver?.has("rgb_effects")}
      <Card title="Colours">
        <div class="slots">
          {#each s.colors as c, i}
            <label class="slot" class:active={(isStatic && s.staticColor === i) || (!isStatic && s.effectColor === i + 1)}>
              <input type="color" value={toHex(c)} aria-label="Colour slot {i + 1}" onchange={(e) => setSlot(i, e.currentTarget.value)} />
              {i + 1}
            </label>
          {/each}
        </div>
        {#if isStatic}
          <span class="label">Static colour</span>
          <div class="segmented color-seg" role="radiogroup" aria-label="Static colour">
            {#each s.colors as _, i}
              <button class:active={s.staticColor === i} role="radio" aria-checked={s.staticColor === i}
                onclick={() => set({ staticColor: i }, `Static colour ${i + 1}`)}>{i + 1}</button>
            {/each}
            <button class:active={s.staticColor === 7} role="radio" aria-checked={s.staticColor === 7}
              onclick={() => set({ staticColor: 7 }, "Multicolour")}>Multi</button>
          </div>
        {:else if !isCustom}
          <span class="label">Effect colour</span>
          <div class="segmented color-seg" role="radiogroup" aria-label="Effect colour">
            <button class:active={s.effectColor === 0} role="radio" aria-checked={s.effectColor === 0}
              onclick={() => set({ effectColor: 0 }, "Rainbow colours")}>Rainbow</button>
            {#each s.colors as _, i}
              <button class:active={s.effectColor === i + 1} role="radio" aria-checked={s.effectColor === i + 1}
                onclick={() => set({ effectColor: i + 1 }, `Effect colour ${i + 1}`)}>{i + 1}</button>
            {/each}
          </div>
        {/if}
      </Card>
    {/if}

    {#if app.driver?.has("rgb_side")}
      <Card title="Light bar & side strips"
        desc="Controls the side strips and logo light bar together (same as Fn + Del; charging status overrides the front bar).">
        {#snippet actions()}
          {#if side}<Toggle label="Light bar on" checked={side.on} onchange={(on) => setSide({ on }, on ? "Light bar on" : "Light bar off")} />{/if}
        {/snippet}
        {#if sideInfo && side}
          <div class="choice-grid" role="radiogroup" aria-label="Light bar effect">
            {#each sideInfo.effects as name, i}
              <button class="choice" class:active={side.effect === i} role="radio" aria-checked={side.effect === i} disabled={!side.on}
                onclick={() => setSide({ effect: i }, `Light bar: ${name}`)}>{name}</button>
            {/each}
          </div>
          <div class="fields">
            <div class="field"><span>Brightness</span>
              <Slider min={sideInfo.minBrightness ?? 0} max={sideInfo.maxBrightness} step={1} value={side.brightness} label="Light bar brightness" unit="" disabled={!side.on}
                onchange={(v) => setSide({ brightness: v }, `Light bar brightness ${v}`)} /></div>
            <div class="field"><span>Speed</span>
              <Slider min={0} max={sideInfo.maxSpeed} step={1} value={side.speed} label="Light bar speed" unit="" disabled={!side.on || sideIsStatic}
                onchange={(v) => setSide({ speed: v }, `Light bar speed ${v}`)} /></div>
          </div>
          {#if !sideAlwaysRainbow}
            <div class="row between wrap gap">
              <label class="row gap">
                <Toggle label="Light bar rainbow" checked={side.rainbow} disabled={!side.on}
                  onchange={(rainbow) => setSide({ rainbow }, rainbow ? "Light bar rainbow" : "Light bar fixed colour")} />
                <span>Rainbow</span>
              </label>
              {#if !side.rainbow}
                <div class="row gap">
                  <input type="color" aria-label="Light bar colour" value={toHex(side.color)} disabled={!side.on}
                    onchange={(e) => setSide({ color: hexToRgb(e.currentTarget.value), rainbow: false }, "Light bar colour set")} />
                  <code>{toHex(side.color).toUpperCase()}</code>
                </div>
              {/if}
            </div>
            {#if !side.rainbow}
              <div class="swatches">
                {#each swatches as sw}
                  <button class="swatch" style:background={sw} aria-label="Use {sw} for light bar" disabled={!side.on}
                    onclick={() => setSide({ color: hexToRgb(sw), rainbow: false }, "Light bar colour set")}></button>
                {/each}
              </div>
            {/if}
          {:else}
            <p class="note">Neon automatically cycles through all colours.</p>
          {/if}
        {:else if sideError}
          <div class="row between wrap gap">
            <p class="note warn-text">Couldn't read light bar: {sideError}</p>
            <button type="button" class="btn small" onclick={() => loadSideLighting()}>Retry</button>
          </div>
        {:else}
          <p class="muted">Reading light bar…</p>
        {/if}
      </Card>
    {/if}

    <FeatureGate feature="rgb_live">
      <Card title="Live angled wave (360°)">
        {#snippet actions()}
          <div class="row gap">
            {#if waveRunning}<span class="badge ok">Live</span>{/if}
            <button class="btn small" class:primary={!waveRunning}
              onclick={() => (waveRunning ? stopLive(true) : startWave())}>
              {waveRunning ? "Stop" : "Start"}
            </button>
          </div>
        {/snippet}
        <AngleDial
          label="Wave angle"
          angle={waveAngle}
          oninput={(deg) => (waveAngle = deg)}
          onchange={(deg) => (waveAngle = deg)}
        />
        <div class="fields">
          <div class="field"><span>Speed</span>
            <Slider min={0.2} max={2.5} step={0.1} value={waveSpeed} label="Wave speed" unit="Hz"
              oninput={(v) => (waveSpeed = v)} onchange={(v) => (waveSpeed = v)} /></div>
          <div class="field"><span>Brightness</span>
            <Slider min={10} max={100} step={5} value={waveBrightness} label="Wave brightness" unit="%"
              oninput={(v) => (waveBrightness = v)} onchange={(v) => (waveBrightness = v)} /></div>
        </div>
        <div class="row between wrap gap">
          <label class="row gap">
            <Toggle label="Rainbow wave" checked={waveRainbow} onchange={(on) => (waveRainbow = on)} />
            <span>Rainbow</span>
          </label>
          {#if !waveRainbow}
            <div class="row gap">
              <input type="color" aria-label="Wave colour" bind:value={waveColor} />
              <code>{waveColor.toUpperCase()}</code>
            </div>
          {/if}
        </div>
        {#if !waveRainbow}
          <div class="swatches">
            {#each swatches as sw}
              <button class="swatch" style:background={sw} aria-label="Use {sw} for wave" onclick={() => (waveColor = sw)}></button>
            {/each}
          </div>
        {/if}
        <p class="note">Hold Shift while dragging the dial for 15° steps. Stopping restores your saved keyboard effect.{#if app.driver?.wireless} In 2.4 GHz mode, live frame rate is paced for wireless stability; plug in USB for ~20 FPS.{/if}</p>
      </Card>
    </FeatureGate>

    <FeatureGate feature="rgb_live">
      <Card title="Paint keys">
        <div class="row gap">
          <input type="color" aria-label="Colour" bind:value={app.ui.color} />
          <code>{app.ui.color.toUpperCase()}</code>
        </div>
        <div class="swatches">
          {#each swatches as sw}
            <button class="swatch" style:background={sw} aria-label="Use {sw}" onclick={() => (app.ui.color = sw)}></button>
          {/each}
        </div>
        <div class="row gap wrap">
          <button class="btn primary" disabled={!app.selection.size}
            onclick={() => push(paint([...app.selection]), `Painted ${plural(app.selection.size, "key")}`)}>Paint selected</button>
          <button class="btn" onclick={() => push(paint(allKeys.map((k) => k.id)), "Filled all keys")}>Fill all</button>
          <button class="btn" onclick={rainbow}>Rainbow</button>
          <button class="btn ghost" onclick={stopPainting}>Stop painting</button>
        </div>
        <div class="field">
          <span>Zone templates <small class="muted">(uses picked colour above)</small></span>
          <div class="row gap wrap">
            {#each ZONE_TEMPLATES as tpl (tpl.id)}
              <button type="button" class="btn small" title={tpl.title}
                onclick={() => applyZoneTemplate(tpl.id, tpl.label)}>{tpl.label}</button>
            {/each}
          </div>
        </div>
        {#if app.driver?.has("rgb_effects") && info?.customEffect != null}
          {#if customSlotCount > 1}
            <div class="field">
              <span>Onboard per-key slot</span>
              <div class="segmented" role="radiogroup" aria-label="Per-key colour slot">
                {#each { length: customSlotCount } as _, idx}
                  <button class:active={customSlot === idx} role="radio" aria-checked={customSlot === idx}
                    onclick={() => selectCustomSlot(idx)}>Slot {idx + 1}</button>
                {/each}
              </div>
            </div>
          {/if}
          <div class="row gap wrap">
            <button class="btn" disabled={!Object.keys(app.liveColors).length} onclick={savePainted}>
              {customSlotCount > 1 ? `Save painted keys to Slot ${customSlot + 1}` : "Save painted keys to keyboard"}
            </button>
            <button class="btn ghost" onclick={showSaved}>
              {customSlotCount > 1 ? `Load Slot ${customSlot + 1}` : "Load saved colours"}
            </button>
          </div>
          {#if customSlotCount > 1}
            <div class="row gap wrap small">
              <span class="muted">Copy Slot {customSlot + 1} to</span>
              <select class="input" aria-label="Destination RGB slot" bind:value={copyTargetSlot}>
                {#each { length: customSlotCount } as _, idx}
                  {#if idx !== customSlot}
                    <option value={idx}>Slot {idx + 1}</option>
                  {/if}
                {/each}
              </select>
              <button class="btn small ghost" onclick={duplicateCustomSlot}>Copy slot</button>
            </div>
          {/if}
          <div class="row gap wrap">
            <button class="btn small ghost" onclick={exportRgbSlot}>Export RGB JSON</button>
            <button class="btn small ghost" onclick={() => rgbImportInput?.click()}>Import RGB JSON…</button>
            <input bind:this={rgbImportInput} type="file" accept="application/json,.json" hidden onchange={onRgbFileSelected} />
          </div>
          <p class="note">Saving switches the effect to “{info.effects[info.customEffect]}”, which shows the saved per-key colours.</p>
        {/if}
      </Card>
    </FeatureGate>

    <!-- Screen sync and the audio visualizer capture natively: desktop app only. -->
    {#if desktop}
      <FeatureGate feature="rgb_live">
        <Card title="Screen colour sync (Ambilight)">
          {#snippet actions()}
            <div class="row gap">
              <span class="badge exp">Experimental</span>
              {#if screenRunning}<span class="badge ok">Live</span>{/if}
              <button class="btn small" class:primary={!screenRunning} disabled={!screenRunning && !capture.screen}
                onclick={() => (screenRunning ? stopLive(true) : startScreenSync())}>
                {screenRunning ? "Stop" : "Share screen"}
              </button>
            </div>
          {/snippet}
          <div class="fields">
            <div class="field"><span>Brightness</span>
              <Slider min={10} max={100} step={5} value={screenBrightness} label="Screen sync brightness" unit="%"
                oninput={(v) => (screenBrightness = v)} onchange={(v) => (screenBrightness = v)} /></div>
            <div class="field"><span>Saturation boost</span>
              <Slider min={0.5} max={2.0} step={0.1} value={screenSaturation} label="Screen sync saturation" unit="×"
                oninput={(v) => (screenSaturation = v)} onchange={(v) => (screenSaturation = v)} /></div>
          </div>
          <p class="note">{!capture.screen ? "Not available on this operating system yet. "
            : capture.screenPicker ? "Your system asks which screen to share (on some desktops only the first time). "
            : "Mirrors your main display. "}Processed locally on your computer; no video leaves your machine. Stopping restores your saved effect.{#if app.driver?.wireless} In 2.4 GHz mode, live frame rate is paced for wireless stability; plug in USB for ~20 FPS.{/if}</p>
        </Card>
      </FeatureGate>

      <FeatureGate feature="rgb_live">
        <Card title="Audio visualizer">
          {#snippet actions()}
            <div class="row gap wrap">
              <span class="badge exp">Experimental</span>
              {#if audioRunning}
                <span class="badge ok">Live</span>
                <button class="btn small" onclick={() => stopLive(true)}>Stop</button>
              {:else}
                <button class="btn small primary" disabled={!capture.system} onclick={() => startAudioVis("system")}>System audio</button>
                <button class="btn small" disabled={!capture.mic} onclick={() => startAudioVis("mic")}>Mic</button>
              {/if}
            </div>
          {/snippet}
          <div class="field">
            <span>Visualizer style</span>
            <div class="segmented wrap" role="radiogroup" aria-label="Audio visualizer style">
              {#each AUDIO_MODES as m (m.value)}
                <button class:active={audioVisMode === m.value} role="radio" aria-checked={audioVisMode === m.value}
                  onclick={() => (audioVisMode = m.value)}>{m.label}</button>
              {/each}
            </div>
          </div>
          <div class="fields">
            <div class="field"><span>Sensitivity</span>
              <Slider min={0.5} max={2.5} step={0.1} value={audioSensitivity} label="Audio sensitivity" unit="×"
                oninput={(v) => (audioSensitivity = v)} onchange={(v) => (audioSensitivity = v)} /></div>
            <div class="field"><span>Brightness</span>
              <Slider min={10} max={100} step={5} value={audioBrightness} label="Audio brightness" unit="%"
                oninput={(v) => (audioBrightness = v)} onchange={(v) => (audioBrightness = v)} /></div>
          </div>
          <div class="row between wrap gap">
            <label class="row gap">
              <Toggle label="Rainbow visualizer" checked={audioRainbow} onchange={(on) => (audioRainbow = on)} />
              <span>Rainbow</span>
            </label>
            {#if !audioRainbow}
              <div class="row gap">
                <input type="color" aria-label="Visualizer colour" bind:value={audioColor} />
                <code>{audioColor.toUpperCase()}</code>
              </div>
            {/if}
          </div>
          {#if !audioRainbow}
            <div class="swatches">
              {#each swatches as sw}
                <button class="swatch" style:background={sw} aria-label="Use {sw} for audio visualizer" onclick={() => (audioColor = sw)}></button>
              {/each}
            </div>
          {/if}
          <p class="note">{capture.system || capture.mic
            ? "System audio follows your default output device; Mic uses your default input. "
            : "Not available on this operating system yet. "}Stopping restores your saved effect.{#if app.driver?.wireless} In 2.4 GHz mode, live frame rate is paced for wireless stability — plug in USB for ~24 FPS.{/if}</p>
        </Card>
      </FeatureGate>
    {/if}
  </div>
</div>
