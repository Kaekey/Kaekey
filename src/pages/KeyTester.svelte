<script lang="ts">
  import { untrack } from "svelte";
  import Card from "../components/Card.svelte";
  import FeatureGate from "../components/FeatureGate.svelte";
  import Meter from "../components/Meter.svelte";
  import TravelWaveform from "../components/TravelWaveform.svelte";
  import { app } from "../lib/state.svelte";
  import type { KeyMap } from "../lib/types";

  const HISTORY_LEN = 120; // ~4 s at 30 Hz
  const max = $derived(app.def!.travel.max);
  const top = (m: KeyMap<number>) =>
    Object.entries(m).filter(([, v]) => v > 0.005).sort((a, b) => b[1] - a[1]).slice(0, 8);

  let watchedId = $state<string | null>(null);
  let locked = $state(false);
  let paused = $state(false);
  let samples = $state<number[]>([]);
  let presses = $state(0);
  let wasPressed = false;

  const watchedCfg = $derived(watchedId ? app.settings?.[watchedId] ?? null : null);
  const watchedPeak = $derived(watchedId ? (app.peaks[watchedId] ?? 0) : 0);

  function inspectKey(id: string) {
    watchedId = id;
    locked = true;
    samples = [];
    presses = 0;
    wasPressed = false;
  }

  function clearWave() {
    samples = [];
    presses = 0;
    wasPressed = false;
  }

  // Track the deepest press per key and push live waveform samples for the active key.
  $effect(() => {
    const tel = app.telemetry;
    untrack(() => {
      let deepestId: string | null = null;
      let deepestVal = 0.05;
      for (const [id, v] of Object.entries(tel)) {
        if (v > (app.peaks[id] ?? 0)) app.peaks[id] = v;
        if (v > deepestVal) { deepestVal = v; deepestId = id; }
      }
      if (!locked && deepestId && deepestId !== watchedId) {
        watchedId = deepestId;
        samples = [];
        presses = 0;
        wasPressed = false;
      }
      if (!paused && watchedId) {
        const cur = tel[watchedId] ?? 0;
        const act = app.settings?.[watchedId]?.actuation ?? 1.5;
        const isDown = cur >= act;
        if (isDown && !wasPressed) presses += 1;
        wasPressed = isDown;
        const next = samples.length >= HISTORY_LEN ? samples.slice(samples.length - HISTORY_LEN + 1) : [...samples];
        next.push(cur);
        samples = next;
      }
    });
  });
</script>

<div class="page">
  <FeatureGate feature="telemetry">
    <Card title="Travel waveform & press debugger"
      desc="Real-time analog depth graph for the last pressed key (click any key below to lock it).">
      {#snippet actions()}
        <div class="row gap wrap">
          {#if app.driver?.wireless}
            <span class="badge off" title="Paced for 2.4 GHz wireless stability — plug in USB for ~30 Hz">2.4G · ~8 Hz</span>
          {/if}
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
