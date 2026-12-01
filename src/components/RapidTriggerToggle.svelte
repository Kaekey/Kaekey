<script lang="ts">
  import { app } from "../lib/state.svelte";
  import Toggle from "./Toggle.svelte";
</script>

<Toggle label="Rapid trigger" checked={!!app.firstSelected?.rt} disabled={!app.selection.size}
  onchange={(on) => app.apply(on ? "Rapid trigger on" : "Rapid trigger off",
    (d) => d.setRapidTrigger([...app.selection], { enabled: on }), { keys: [...app.selection] })} />
