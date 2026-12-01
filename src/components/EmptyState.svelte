<script lang="ts">
  import type { Snippet } from "svelte";
  import type { IconName } from "../lib/icons";
  import Icon from "./Icon.svelte";
  let { icon, title, text, children }: { icon: IconName; title: string; text: string; children?: Snippet } = $props();
</script>

<div class="empty">
  <Icon name={icon} big />
  <h3>{title}</h3>
  <p class="muted">{text}</p>
  {#if children}<div class="row gap">{@render children()}</div>{/if}
</div>
