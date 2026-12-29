<script lang="ts">
  import { app } from "../lib/state.svelte";
  import Slider from "./Slider.svelte";
  import SwitchArt from "./SwitchArt.svelte";

  const t = $derived(app.def!.travel);
  const current = $derived(app.firstSelected?.actuation ?? (t.min + t.max) / 2);
  let preview = $state<number | null>(null);
  const shown = $derived(preview ?? current);
</script>

<div class="actuation-wrap">
  <div class="actuation-ctl">
    <SwitchArt actuation={(shown - t.min) / (t.max - t.min)} />
    <Slider min={t.min} max={t.max} step={t.step} value={current} label="Actuation point" ends={["Light", "Deep"]}
      disabled={!app.selection.size}
      oninput={(v) => (preview = v)}
      onchange={(v) => {
        preview = null;
        app.apply(`Actuation set to ${v.toFixed(2)} mm`, (d) => d.setActuation([...app.selection], v), { keys: [...app.selection] });
      }} />
  </div>
</div>
