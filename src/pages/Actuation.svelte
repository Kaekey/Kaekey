<script lang="ts">
  import ActuationControl from "../components/ActuationControl.svelte";
  import Card from "../components/Card.svelte";
  import FeatureGate from "../components/FeatureGate.svelte";
  import Meter from "../components/Meter.svelte";
  import SelectionHint from "../components/SelectionHint.svelte";
  import Slider from "../components/Slider.svelte";
  import { app } from "../lib/state.svelte";
  import type { DeadzoneChange } from "../lib/types";
  import { fmt, plural } from "../lib/util";

  const watched = $derived([...app.selection].slice(0, 6));
  const selected = $derived([...app.selection]);
  const t = $derived(app.def!.travel);
  const max = $derived(t.max);
  const sel = $derived(app.firstSelected);
  const topDz = $derived(sel?.topDeadzone ?? 0);
  const bottomDz = $derived(sel?.bottomDeadzone ?? 0);
  const releasePt = $derived(sel?.release ?? sel?.actuation ?? 2.0);
  const disabled = $derived(!selected.length);

  function setDz(change: DeadzoneChange, label: string) {
    if (!selected.length) return;
    const keys = [...selected];
    app.apply(`${label} on ${plural(keys.length, "key")}`, (d) => d.setDeadzones(keys, change), { keys });
  }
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

  {#if app.driver?.has("deadzones")}
    <FeatureGate feature="deadzones">
      <Card title="Deadzones & release travel" desc="Ignore tiny sensor noise at the top or bottom of a keypress, or set an independent release point.">
        <div class="grid three">
          <div class="field">
            <span>Top deadzone</span>
            <Slider min={0} max={1} step={0.01} value={topDz} label="Top deadzone" {disabled}
              ends={["0.00 mm (none)", "1.00 mm"]}
              onchange={(v) => setDz({ top: v }, `Top deadzone ${fmt(v)} mm`)} />
          </div>
          <div class="field">
            <span>Bottom deadzone</span>
            <Slider min={0} max={1} step={0.01} value={bottomDz} label="Bottom deadzone" {disabled}
              ends={["0.00 mm (none)", "1.00 mm"]}
              onchange={(v) => setDz({ bottom: v }, `Bottom deadzone ${fmt(v)} mm`)} />
          </div>
          <div class="field">
            <div class="row between">
              <span>Release point</span>
              {#if sel && sel.release != null && sel.release !== sel.actuation}
                <button class="btn small ghost" {disabled}
                  onclick={() => setDz({ release: sel.actuation }, `Release point ${fmt(sel.actuation)} mm`)}>
                  Match actuation
                </button>
              {/if}
            </div>
            <Slider min={t.min} max={t.max} step={t.step} value={releasePt} label="Release point" {disabled}
              ends={[`${t.min} mm`, `${t.max} mm`]}
              onchange={(v) => setDz({ release: v }, `Release point ${fmt(v)} mm`)} />
          </div>
        </div>
      </Card>
    </FeatureGate>
  {/if}
</div>
