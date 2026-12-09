<script lang="ts">
  import Card from "../components/Card.svelte";
  import FeatureGate from "../components/FeatureGate.svelte";
  import Meter from "../components/Meter.svelte";
  import TravelWaveform, { type TravelSample } from "../components/TravelWaveform.svelte";
  import { app } from "../lib/state.svelte";
  import type { KeyMap } from "../lib/types";

  const WINDOW_OPTIONS = [1000, 2000, 4000] as const;
  const MAX_HISTORY_MS = 4500;
  const MAX_SAMPLES = 2400; // >500 Hz for 4.5 s without ever truncating detail

  const max = $derived(app.def!.travel.max);
  const top = (m: KeyMap<number>) =>
    Object.entries(m).filter(([, v]) => v > 0.005).sort((a, b) => b[1] - a[1]).slice(0, 8);

  let watchedId = $state<string | null>(null);
  let locked = $state(false);
  let watchedActive = $state(false);
  let paused = $state(false);
  let windowMs = $state<number>(2000);
  let samples = $state.raw<TravelSample[]>([]);
  let renderNow = $state(0);
  let sampleRateHz = $state(0);
  let presses = $state(0);

  // Non-reactive high-rate buffers updated synchronously on every HID frame so sub-frame
  // samples (>60 Hz) are never dropped by Svelte effect coalescing.
  let rawSamples: TravelSample[] = [];
  let rateTimes: number[] = [];
  let wasPressed = false;
  let dirty = false;

  const watchedCfg = $derived(watchedId ? app.settings?.[watchedId] ?? null : null);
  const watchedPeak = $derived(watchedId ? (app.peaks[watchedId] ?? 0) : 0);

  function resetWaveState() {
    rawSamples = [];
    samples = [];
    presses = 0;
    wasPressed = false;
    watchedActive = false;
    dirty = true;
  }

  function inspectKey(id: string) {
    watchedId = id;
    locked = true;
    resetWaveState();
  }

  function clearWave() {
    resetWaveState();
  }

  // Engage single-page turbo telemetry whenever a key is being watched on Key Tester.
  $effect(() => {
    app.telemetryFocus = watchedId ? { keyId: watchedId, locked, active: watchedActive } : null;
    return () => { app.telemetryFocus = null; };
  });

  // Reset watched key if the connected keyboard changes.
  $effect(() => {
    const defId = app.def?.id;
    if (!defId || (watchedId && !app.driver?.keyIds.includes(watchedId))) {
      watchedId = null;
      locked = false;
      resetWaveState();
    }
  });

  // Synchronously ingest every incoming telemetry frame without dropping sub-frame samples,
  // then flush to the SVG waveform at display refresh rate.
  $effect(() => {
    const off = app.onTelemetry((frame, t) => {
      let deepestId: string | null = null;
      let deepestVal = 0.05;
      for (const [id, v] of Object.entries(frame)) {
        if (v > (app.peaks[id] ?? 0)) app.peaks[id] = v;
        if (v > deepestVal) { deepestVal = v; deepestId = id; }
      }

      if (!locked && deepestId && deepestId !== watchedId) {
        watchedId = deepestId;
        rawSamples = [];
        presses = 0;
        wasPressed = false;
        watchedActive = true;
      }

      const hasWatched = !!watchedId && Object.prototype.hasOwnProperty.call(frame, watchedId);
      if (hasWatched || !watchedId) {
        // Track live measured polling rate over a 1 s sliding window.
        rateTimes.push(t);
        const rateCutoff = t - 1000;
        while (rateTimes.length > 0 && rateTimes[0] < rateCutoff) rateTimes.shift();
      }

      if (hasWatched && watchedId) {
        const cur = frame[watchedId] ?? 0;
        if (cur >= 0.08 && !watchedActive) watchedActive = true;
        else if (cur < 0.05 && watchedActive) watchedActive = false;

        if (!paused) {
          const cfg = app.settings?.[watchedId];
          const act = cfg?.actuation ?? 1.5;
          const relThreshold = cfg?.release != null && cfg.release < act
            ? cfg.release
            : Math.max(0.05, act - 0.08);
          const isDown = wasPressed ? cur >= relThreshold : cur >= act;
          if (isDown && !wasPressed) presses += 1;
          wasPressed = isDown;

          rawSamples.push({ t, v: cur });
          const histCutoff = t - MAX_HISTORY_MS;
          let drop = 0;
          while (drop < rawSamples.length - 2 && rawSamples[drop + 1].t < histCutoff) drop++;
          if (rawSamples.length - drop > MAX_SAMPLES) drop = rawSamples.length - MAX_SAMPLES;
          if (drop > 0) rawSamples.splice(0, drop);
          dirty = true;
        }
      }
    });

    let rafId = 0;
    let lastRateUpdate = 0;
    const flush = (frameNow: number) => {
      if (!paused) {
        if (dirty) {
          samples = rawSamples.slice();
          dirty = false;
        }
        renderNow = performance.now();
      }
      if (frameNow - lastRateUpdate >= 250) {
        lastRateUpdate = frameNow;
        const cutoff = performance.now() - 1000;
        while (rateTimes.length > 0 && rateTimes[0] < cutoff) rateTimes.shift();
        sampleRateHz = rateTimes.length;
      }
      rafId = requestAnimationFrame(flush);
    };
    rafId = requestAnimationFrame(flush);

    return () => {
      off();
      cancelAnimationFrame(rafId);
    };
  });
</script>

<div class="page">
  <FeatureGate feature="telemetry">
    <Card title="Travel waveform & press debugger"
      desc="High-rate analog depth graph for the active key (click any key below to lock it for maximum polling speed).">
      {#snippet actions()}
        <div class="row gap wrap">
          {#if app.driver?.wireless}
            <span class="badge off" title="Paced for 2.4 GHz wireless stability — plug in USB for maximum polling rate">2.4G</span>
          {/if}
          <div class="row" role="group" aria-label="Waveform time window">
            {#each WINDOW_OPTIONS as w (w)}
              <button
                type="button"
                class="btn small"
                class:primary={windowMs === w}
                class:ghost={windowMs !== w}
                onclick={() => (windowMs = w)}
              >{w / 1000}s</button>
            {/each}
          </div>
          {#if locked && watchedId}
            <button class="btn small ghost" onclick={() => (locked = false)}>Auto-follow</button>
          {/if}
          <button class="btn small" class:primary={paused} onclick={() => (paused = !paused)}>
            {paused ? "Resume" : "Pause"}
          </button>
          <button class="btn small ghost" onclick={clearWave}>Clear</button>
        </div>
      {/snippet}
      <TravelWaveform
        label={watchedId ? app.keyName(watchedId) : "Press any key"}
        {max}
        {samples}
        {windowMs}
        now={renderNow}
        {sampleRateHz}
        actuation={watchedCfg?.actuation ?? 2.0}
        release={watchedCfg?.release ?? null}
        topDeadzone={watchedCfg?.topDeadzone ?? 0}
        bottomDeadzone={watchedCfg?.bottomDeadzone ?? 0}
        rt={!!watchedCfg?.rt}
        rtPress={watchedCfg?.rtPress ?? 0.2}
        rtRelease={watchedCfg?.rtRelease ?? 0.2}
        peak={watchedPeak}
        {presses}
      />
    </Card>

    <div class="grid two">
      <Card title="Live travel" desc="Press keys to see how far each one moves, in millimetres.">
        <div class="feedback">
          {#each top(app.telemetry) as [id, v] (id)}
            <button type="button" class="meter-btn" class:active={watchedId === id} onclick={() => inspectKey(id)}>
              <Meter label={app.keyName(id)} value={v} {max} mark={app.settings?.[id]?.actuation} on={v >= (app.settings?.[id]?.actuation ?? max)} />
            </button>
          {:else}
            <p class="muted">No keys pressed.</p>
          {/each}
        </div>
      </Card>
      <Card title="Peak travel" desc="Deepest press per key since you opened this page.">
        {#snippet actions()}
          <button class="btn small ghost" onclick={() => { app.peaks = {}; clearWave(); }}>Reset</button>
        {/snippet}
        <div class="feedback">
          {#each top(app.peaks) as [id, v] (id)}
            <button type="button" class="meter-btn" class:active={watchedId === id} onclick={() => inspectKey(id)}>
              <Meter label={app.keyName(id)} value={v} {max} mark={app.settings?.[id]?.actuation} />
            </button>
          {:else}
            <p class="muted">Nothing recorded yet.</p>
          {/each}
        </div>
      </Card>
    </div>
  </FeatureGate>
</div>
