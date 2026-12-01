<script lang="ts">
  import type { RapidTriggerChange } from "../lib/drivers/base";
  import { app } from "../lib/state.svelte";
  import Slider from "./Slider.svelte";
  import Toggle from "./Toggle.svelte";

  const t = $derived(app.def!.travel);
  const s = $derived(app.firstSelected);
  const disabled = $derived(!app.selection.size || !s?.rt);

  function set(patch: Omit<RapidTriggerChange, "enabled">, label: string) {
    app.apply(label, (d) => d.setRapidTrigger([...app.selection], { enabled: true, ...patch }), { keys: [...app.selection] });
  }
</script>

<div class="row between">
  <span class="label">Separate press / release</span>
  <Toggle label="Separate press and release" checked={app.ui.split} disabled={!s?.rt}
    onchange={(on) => (app.ui.split = on)} />
</div>
{#if app.ui.split}
  <div class="stack">
    <span class="label">Press</span>
    <Slider min={t.rtMin} max={t.rtMax} step={t.step} value={s?.rtPress ?? 0.4} label="Press sensitivity"
      ends={["Sensitive", "Relaxed"]} {disabled}
      onchange={(v) => set({ press: v }, `Press sensitivity ${v.toFixed(2)} mm`)} />
    <span class="label">Release</span>
    <Slider min={t.rtMin} max={t.rtMax} step={t.step} value={s?.rtRelease ?? 0.4} label="Release sensitivity"
      ends={["Sensitive", "Relaxed"]} {disabled}
      onchange={(v) => set({ release: v }, `Release sensitivity ${v.toFixed(2)} mm`)} />
  </div>
{:else}
  <Slider min={t.rtMin} max={t.rtMax} step={t.step} value={s?.rtPress ?? 0.4} label="Sensitivity"
    ends={["Sensitive", "Relaxed"]} {disabled}
    onchange={(v) => set({ press: v, release: v }, `Sensitivity set to ${v.toFixed(2)} mm`)} />
{/if}
