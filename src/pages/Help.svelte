<script lang="ts">
  import Card from "../components/Card.svelte";
  import { FEATURES } from "../lib/drivers/base";
  import { app } from "../lib/state.svelte";

  const todo = Object.entries(FEATURES).filter(([, f]) => f.todo);
  const missing = $derived(app.driver ? Object.entries(FEATURES).filter(([id]) => !app.driver!.has(id as keyof typeof FEATURES)) : []);
</script>

<div class="page">
  <div class="grid two">
    <Card title="Getting started">
      <ol class="steps">
        <li>Pick a keyboard in the device menu (top left). Demo devices work without hardware.</li>
        <li>Click keys to select them, or drag across keys to select many at once.</li>
        <li>Change settings in the cards below the keyboard. Changes apply right away; Ctrl+Z undoes them.</li>
      </ol>
    </Card>
    <Card title="Roadmap" desc="Features with a place in the app but no driver support yet (search the code for the TODO tag).">
      {#if todo.length}
        <ul class="roadmap">
          {#each todo as [id, f]}<li><span>{f.label}</span><code>TODO({id})</code></li>{/each}
        </ul>
      {:else}
        <p class="muted">Nothing left: every feature in the app is implemented by at least one driver.</p>
      {/if}
      {#if missing.length}
        <p class="note">Not available on {app.def?.name}: {missing.map(([, f]) => f.label).join(", ")}.</p>
      {/if}
    </Card>
  </div>
</div>
