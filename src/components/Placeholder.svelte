<!-- A feature with a place in the UI that the current keyboard / driver doesn't offer.
     Features still on the roadmap show their TODO tag (grep for it; Help lists them). -->
<script lang="ts">
  import { FEATURES, type Feature } from "../lib/drivers/base";
  import Icon from "./Icon.svelte";
  let { feature, title, desc, planned = [], note }: {
    feature: Feature; title?: string; desc?: string; planned?: string[]; note?: string;
  } = $props();
  const todo = $derived(FEATURES[feature].todo);
</script>

<section class="card placeholder" data-todo={todo ? feature : undefined}>
  <header class="card-head">
    <h3>{title ?? FEATURES[feature].label}</h3>
    <span class="badge" class:todo class:off={!todo}>{todo ? "Not implemented yet" : "Not available"}</span>
  </header>
  {#if desc}<p class="muted">{desc}</p>{/if}
  {#if planned.length}
    <ul class="planned">{#each planned as p}<li>{p}</li>{/each}</ul>
  {/if}
  {#if todo || note}
    <p class="todo-tag">
      {#if todo}<Icon name="code" /><code>TODO({feature})</code>{/if}
      {#if note}<span class="muted">{todo ? " · " : ""}{note}</span>{/if}
    </p>
  {/if}
</section>
