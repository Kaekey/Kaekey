<script lang="ts">
  import Card from "../components/Card.svelte";
  import FeatureGate from "../components/FeatureGate.svelte";
  import HelpTip from "../components/HelpTip.svelte";
  import RapidTriggerSensitivity from "../components/RapidTriggerSensitivity.svelte";
  import RapidTriggerToggle from "../components/RapidTriggerToggle.svelte";
  import SelectionHint from "../components/SelectionHint.svelte";
  import { app } from "../lib/state.svelte";

  const enabled = $derived(Object.values(app.settings ?? {}).filter((s) => s.rt).length);
</script>

<div class="page">
  <SelectionHint what="rapid trigger" />
  <div class="grid three">
    <FeatureGate feature="rapid_trigger">
      <Card title="Rapid trigger" desc="Keys re-trigger the moment they change direction, so fast taps and releases register sooner.">
        {#snippet help()}
          <HelpTip term="Rapid Trigger" diagram="rt"
            text="Normal keys only reset after rising back above a fixed actuation point. Rapid Trigger resets the instant a key moves upward by the release distance, and re-triggers the instant it moves down again."
            tip="Great on WASD and rhythm keys; keep it off on typing keys so resting fingers don't double-tap." />
        {/snippet}
        {#snippet actions()}<RapidTriggerToggle />{/snippet}
        <p class="stat"><strong>{enabled}</strong> of {app.keyCount} keys enabled</p>
      </Card>
    </FeatureGate>
    <FeatureGate feature="rapid_trigger">
      <Card title="Sensitivity" desc="How far the key must move back or forth to re-trigger.">
        {#snippet help()}
          <HelpTip term="Press vs Release sensitivity"
            text="Lower numbers feel snappier because a smaller finger movement triggers or resets the key. Split press/release if you want instant counter-strafing (small release) without accidental re-presses (slightly larger press)."
            tip="Start around 0.15–0.20 mm; drop below 0.10 mm only if your switches feel rock-steady." />
        {/snippet}
        {#snippet actions()}
          <div class="row gap">
            <button class="btn small ghost" disabled={app.selection.size === 0}
              onclick={() => app.copySelectedKey()}>Copy key</button>
            <button class="btn small" disabled={app.selection.size === 0 || !app.copiedKey}
              onclick={() => app.pasteToSelectedKeys()}>
              {app.copiedKey ? `Paste (${app.copiedKey.sourceLabel})` : "Paste"}
            </button>
          </div>
        {/snippet}
        <RapidTriggerSensitivity />
      </Card>
    </FeatureGate>
    <FeatureGate feature="continuous_rt">
      <Card title="Continuous rapid trigger" desc="Rapid trigger stays active until the key returns all the way up, not just above the actuation point.">
        {#snippet actions()}<span class="badge ok">Always on</span>{/snippet}
        <p class="note">Built into the {app.def?.name} firmware: it re-arms only at the top of the travel, so there's nothing to switch.</p>
      </Card>
    </FeatureGate>
  </div>
</div>
