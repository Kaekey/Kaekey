<script lang="ts">
  import type { Snippet } from "svelte";
  let { title, desc, actions, children }: {
    title: string; desc?: string; actions?: Snippet; children?: Snippet;
  } = $props();
</script>

<section class="card">
  <header class="card-head">
    <h3>{title}</h3>
    {@render actions?.()}
  </header>
  {#if desc}<p class="muted">{desc}</p>{/if}
  {@render children?.()}
</section>
