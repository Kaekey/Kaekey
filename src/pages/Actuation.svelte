<script lang="ts">
  import ActuationControl from "../components/ActuationControl.svelte";
  import Card from "../components/Card.svelte";
  import FeatureGate from "../components/FeatureGate.svelte";
  import Meter from "../components/Meter.svelte";
  import SelectionHint from "../components/SelectionHint.svelte";
  import { app } from "../lib/state.svelte";

  const watched = $derived([...app.selection].slice(0, 6));
  const max = $derived(app.def!.travel.max);
</script>

<div class="page">
  <SelectionHint what="the actuation point" />
  <div class="grid two">
    <FeatureGate feature="actuation">
      <Card title="Set actuation point" desc="Lower values register earlier (lighter touch); higher values need a deeper press.">
        <ActuationControl />
      </Card>
    </FeatureGate>
    <FeatureGate feature="telemetry">
      <Card title="Live feedback" desc="Press a selected key to see where it actuates.">
        <div class="feedback">
          {#each watched as id (id)}
            {@const act = app.settings?.[id]?.actuation ?? max}
            {@const v = app.telemetry[id] ?? 0}
            <Meter label={app.keyName(id)} value={v} {max} mark={act} on={v >= act} />
          {:else}
            <p class="muted">Select keys to watch them here.</p>
          {/each}
        </div>
      </Card>
    </FeatureGate>
  </div>
</div>
