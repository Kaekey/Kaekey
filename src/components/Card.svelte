<script lang="ts">
  import type { Snippet } from "svelte";
  let { title, desc, help, actions, children }: {
    title: string; desc?: string; help?: Snippet; actions?: Snippet; children?: Snippet;
  } = $props();
</script>

<section class="card">
  <header class="card-head">
    <div class="card-title-wrap">
      <h3>{title}</h3>
      {@render help?.()}
    </div>
    {@render actions?.()}
  </header>
  {#if desc}<p class="muted">{desc}</p>{/if}
  {@render children?.()}
</section>
