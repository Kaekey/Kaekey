<script lang="ts">
  import ActuationControl from "../components/ActuationControl.svelte";
  import Card from "../components/Card.svelte";
  import FeatureGate from "../components/FeatureGate.svelte";
  import Toggle from "../components/Toggle.svelte";
  import { app } from "../lib/state.svelte";
  import RapidTriggerSensitivity from "../components/RapidTriggerSensitivity.svelte";
  import RapidTriggerToggle from "../components/RapidTriggerToggle.svelte";
  import SelectionHint from "../components/SelectionHint.svelte";

  let superResponse = $state<boolean | null>(null);
  $effect(() => {
    void app.revision;
    if (app.driver?.has("low_latency")) app.driver.getLighting().then((l) => (superResponse = l.settings.superResponse)).catch(() => {});
  });
  async function setLowLatency(on: boolean) {
    if (await app.apply(on ? "Low-latency mode on" : "Low-latency mode off", (d) => d.setLighting({ superResponse: on }),
      { reload: false, undo: (d) => d.setLighting({ superResponse: !on }) })) superResponse = on;
  }
</script>

<div class="page">
  <SelectionHint what="actuation and rapid trigger" />
  <div class="grid three">
    <FeatureGate feature="actuation">
      <Card title="Actuation point" desc="How far a key travels before it registers.">
        <ActuationControl />
      </Card>
    </FeatureGate>
    <FeatureGate feature="rapid_trigger">
      <Card title="Rapid trigger" desc="Re-trigger as soon as the key reverses direction, instead of at a fixed point.">
        {#snippet actions()}<RapidTriggerToggle />{/snippet}
        <RapidTriggerSensitivity />
      </Card>
    </FeatureGate>
    <FeatureGate feature="low_latency"
      why="{app.def?.name ?? 'This keyboard'} doesn't offer a low-latency mode (the official app only shows it on some AULA models).">
      <Card title="Low-latency mode" desc="Prioritise input speed; actuation precision drops slightly.">
        {#snippet actions()}
          <Toggle label="Low-latency mode" checked={!!superResponse} disabled={superResponse == null} onchange={setLowLatency} />
        {/snippet}
      </Card>
    </FeatureGate>
  </div>
</div>
