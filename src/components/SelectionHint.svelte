<script lang="ts">
  import { app } from "../lib/state.svelte";
  import { plural } from "../lib/util";
  let { what }: { what: string } = $props();
</script>

{#if app.selection.size}
  <p class="hint">Changing {what} for <strong>{plural(app.selection.size, "key")}</strong></p>
{:else}
  <p class="hint">Select one or more keys on the keyboard to change {what}.</p>
{/if}
