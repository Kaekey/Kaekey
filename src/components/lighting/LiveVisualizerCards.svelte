<script lang="ts">
  import type { Snippet } from "svelte";
  import AngleDial from "../AngleDial.svelte";
  import Card from "../Card.svelte";
  import FeatureGate from "../FeatureGate.svelte";
  import Slider from "../Slider.svelte";
  import Toggle from "../Toggle.svelte";
  import { type AudioVisMode, renderAudioVisualizer, sampleScreenToKeys } from "../../lib/live-fx";
  import { LiveRgbController, type LiveMode } from "../../lib/live-rgb-controller";
  import {
    CAPTURE_ENDED, captureSupport, SCREEN_GRID, startAudioCapture, startScreenCapture,
    type CaptureSession, type CaptureSupport,
  } from "../../lib/native-capture";
  import { desktop } from "../../lib/platform";
  import { app } from "../../lib/state.svelte";
  import { toast } from "../../lib/toasts.svelte";
  import { hexToRgb } from "../../lib/util";
  import { keyCenters, renderAngledWave } from "../../lib/wave";

  interface Props {
    swatches: readonly string[];
    /** Optional grid cards placed between the Wave card and the desktop Screen/Audio visualizer cards. */
    afterWave?: Snippet;
  }

  let { swatches, afterWave }: Props = $props();

  const centers = $derived(keyCenters(app.def!.layout));

  let liveMode = $state<LiveMode>("none");
  const waveRunning = $derived(liveMode === "wave");
  const screenRunning = $derived(liveMode === "screen");
  const audioRunning = $derived(liveMode === "audio");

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

  /** Screen / audio capture (desktop app only; see lib/native-capture.ts). */
  let capture = $state<CaptureSupport>({ screen: false, screenPicker: false, mic: false, system: false });
  if (desktop) void captureSupport().then((s) => (capture = s));

  const controller = new LiveRgbController({
    getDriver: () => app.driver,
    onModeChange: (m) => { liveMode = m; },
    onLiveColors: (colors) => { app.liveColors = colors; },
    onRelease: async (prevMode, toastLabel) => {
      const msg = toastLabel ?? (
        prevMode === "wave" ? "Live wave stopped"
        : prevMode === "screen" ? "Screen sync stopped"
        : "Audio visualizer stopped"
      );
      await app.apply(msg, async (d) => {
        await d.rgbLiveRelease();
        app.liveColors = {};
      }, { reload: false });
    },
    onStreamError: (what, err) => {
      toast(`${what} stopped: ${err instanceof Error ? err.message : String(err)}`, "error");
    },
  });

  export function isLiveRunning(): boolean {
    return liveMode !== "none";
  }

  export function stopLive(release = true, toastLabel?: string): Promise<void> {
    return controller.stop(release, toastLabel);
  }

  function captureEnded(what: string, err: unknown) {
    const msg = err instanceof Error ? err.message : String(err);
    void controller.stop(true, msg === CAPTURE_ENDED ? `${what} stopped` : `${what} stopped: ${msg}`);
  }

  // Lets the app stop the live effect before it quits (see App.svelte).
  $effect(() => {
    const stop = () => controller.stop(false);
    app.liveStop = stop;
    return () => { if (app.liveStop === stop) app.liveStop = null; };
  });

  // Stop any live stream (or pending capture picker) cleanly on page leave or driver disconnect/switch.
  $effect(() => {
    const drv = app.driver;
    return () => controller.teardownForDriver(drv);
  });

  async function startWave() {
    const drv = app.driver;
    if (!drv?.has("rgb_live") || waveRunning) return;
    if (liveMode !== "none") await controller.stop(false);
    const frameIntervalMs = drv.wireless ? 180 : 50; // ~20 fps wired, ~5.5 fps on 2.4 GHz wireless
    let phase = 0;
    let lastTs = performance.now();

    controller.run("wave", "Live wave", drv, async (ctx) => {
      while (ctx.isActive()) {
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
        ctx.emitColors(frame);
        await ctx.sendFrame(frame);

        const elapsed = performance.now() - now;
        await new Promise<void>((r) => setTimeout(r, Math.max(10, frameIntervalMs - elapsed)));
      }
    });
  }

  async function startScreenSync() {
    const drv = app.driver;
    if (!drv?.has("rgb_live") || screenRunning || !capture.screen) return;
    if (liveMode !== "none") await controller.stop(false);
    const myToken = controller.nextToken();

    let session: CaptureSession | null;
    try {
      session = await startScreenCapture(); // the system asks which screen to share
    } catch (e) {
      toast(`Couldn't start screen sync: ${(e as Error).message}`, "error");
      return;
    }
    if (!session) return; // cancelled
    if (controller.currentToken !== myToken || app.driver !== drv) { void session.stop(); return; }

    toast("Screen sync started", "ok", 1600);
    const screenIntervalMs = drv.wireless ? 180 : 50;
    const { width: w, height: h } = SCREEN_GRID;

    controller.run("screen", "Screen sync", drv, async (ctx) => {
      while (ctx.isActive()) {
        const now = performance.now();
        let rgba: Uint8Array;
        try {
          rgba = await session.read();
        } catch (e) {
          if (controller.currentToken === ctx.token) captureEnded("Screen sync", e);
          return;
        }
        if (controller.currentToken !== ctx.token) break;
        if (rgba.length === w * h * 4) { // empty until the first frame arrives
          const frame = sampleScreenToKeys(centers, rgba, w, h, {
            brightness: screenBrightness / 100,
            saturation: screenSaturation,
          });
          ctx.emitColors(frame);
          await ctx.sendFrame(frame);
        }
        const elapsed = performance.now() - now;
        await new Promise<void>((r) => setTimeout(r, Math.max(15, screenIntervalMs - elapsed)));
      }
    }, { token: myToken, capture: session });
  }

  async function startAudioVis(source: "mic" | "system") {
    const drv = app.driver;
    if (!drv?.has("rgb_live") || audioRunning || !capture[source]) return;
    if (liveMode !== "none") await controller.stop(false);
    const myToken = controller.nextToken();

    let session: CaptureSession;
    try {
      session = await startAudioCapture(source);
    } catch (e) {
      toast(`Couldn't start audio visualizer: ${(e as Error).message}`, "error");
      return;
    }
    if (controller.currentToken !== myToken || app.driver !== drv) { void session.stop(); return; }

    toast(source === "mic" ? "Audio visualizer started (Mic)" : "Audio visualizer started (System audio)", "ok", 1600);
    const audioIntervalMs = drv.wireless ? 180 : 42;
    let phase = 0;
    let lastTs = performance.now();

    controller.run("audio", "Audio visualizer", drv, async (ctx) => {
      while (ctx.isActive()) {
        const now = performance.now();
        const dt = Math.min(0.25, (now - lastTs) / 1000);
        lastTs = now;
        phase = (phase + dt * 0.25) % 1;

        let bins: Uint8Array;
        try {
          bins = await session.read();
        } catch (e) {
          if (controller.currentToken === ctx.token) captureEnded("Audio visualizer", e);
          return;
        }
        if (controller.currentToken !== ctx.token) break;
        const frame = renderAudioVisualizer(centers, bins, {
          mode: audioVisMode,
          brightness: audioBrightness / 100,
          rainbow: audioRainbow,
          color: hexToRgb(audioColor),
          sensitivity: audioSensitivity,
          phase,
        });
        ctx.emitColors(frame);
        await ctx.sendFrame(frame);

        const elapsed = performance.now() - now;
        await new Promise<void>((r) => setTimeout(r, Math.max(12, audioIntervalMs - elapsed)));
      }
    }, { token: myToken, capture: session });
  }
</script>

<FeatureGate feature="rgb_live">
  <Card title="Live angled wave (360°)"
    desc="Stream a wave at any angle (0°–359°) directly to the keyboard's RAM while this page is open.">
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
    <p class="note">Hold Shift while dragging the dial for 15° steps. Stopping restores your saved keyboard effect.{#if app.driver?.wireless} In 2.4 GHz mode, live frame rate is paced for wireless stability — plug in USB for ~20 FPS.{/if}</p>
  </Card>
</FeatureGate>

{@render afterWave?.()}

<!-- Screen sync and the audio visualizer capture natively: desktop app only. -->
{#if desktop}
  <FeatureGate feature="rgb_live">
    <Card title="Screen colour sync (Ambilight)"
      desc="Mirror the colours on your screen onto your keyboard keys in real time.">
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
        : "Mirrors your main display. "}Processed locally on your computer — no video ever leaves your machine. Stopping restores your saved effect.{#if app.driver?.wireless} In 2.4 GHz mode, live frame rate is paced for wireless stability — plug in USB for ~20 FPS.{/if}</p>
    </Card>
  </FeatureGate>

  <FeatureGate feature="rgb_live">
    <Card title="Audio visualizer"
      desc="React to music or voice in real time: whatever your computer is playing, or your microphone.">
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
