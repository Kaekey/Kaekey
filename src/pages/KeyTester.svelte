<script lang="ts">
  import Card from "../components/Card.svelte";
  import FeatureGate from "../components/FeatureGate.svelte";
  import Meter from "../components/Meter.svelte";
  import { app } from "../lib/state.svelte";
  import type { KeyMap } from "../lib/types";

  const max = $derived(app.def!.travel.max);
  const top = (m: KeyMap<number>) =>
    Object.entries(m).filter(([, v]) => v > 0.005).sort((a, b) => b[1] - a[1]).slice(0, 8);

  // Track the deepest press per key while this page is open.
  $effect(() => {
    for (const [id, v] of Object.entries(app.telemetry)) if (v > (app.peaks[id] ?? 0)) app.peaks[id] = v;
  });
</script>

<div class="page">
  <FeatureGate feature="telemetry">
    <div class="grid two">
      <Card title="Live travel" desc="Press keys to see how far each one moves, in millimetres.">
        <div class="feedback">
          {#each top(app.telemetry) as [id, v] (id)}
            <Meter label={app.keyName(id)} value={v} {max} />
          {:else}
            <p class="muted">No keys pressed.</p>
          {/each}
        </div>
      </Card>
      <Card title="Peak travel" desc="Deepest press per key since you opened this page.">
        {#snippet actions()}
          <button class="btn small ghost" onclick={() => (app.peaks = {})}>Reset</button>
        {/snippet}
        <div class="feedback">
          {#each top(app.peaks) as [id, v] (id)}
            <Meter label={app.keyName(id)} value={v} {max} />
          {:else}
            <p class="muted">Nothing recorded yet.</p>
          {/each}
        </div>
      </Card>
    </div>
  </FeatureGate>
</div>
