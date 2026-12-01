<!-- Renders its content only if the connected driver supports `feature`; otherwise a placeholder. -->
<script lang="ts">
  import type { Snippet } from "svelte";
  import { FEATURES, type Feature } from "../lib/drivers/base";
  import { app } from "../lib/state.svelte";
  import Placeholder from "./Placeholder.svelte";
  let { feature, why, children }: { feature: Feature; why?: string; children: Snippet } = $props();
  const label = $derived(FEATURES[feature].label);
</script>

{#if app.driver?.has(feature)}
  {@render children()}
{:else}
  <Placeholder {feature} desc={why ?? (FEATURES[feature].todo
    ? `${label} isn't available with the ${app.driver?.label ?? "current"} driver yet.`
    : `${label} isn't available on ${app.def?.name ?? "this keyboard"}.`)} />
{/if}
