<!-- Searchable picker for an action keycode (catalogue: app.keycodes). -->
<script lang="ts">
  import { app } from "../lib/state.svelte";
  import type { Keycode } from "../lib/types";
  let { value, label, disabled = false, filter, onpick }: {
    value: number | null; label: string; disabled?: boolean;
    filter?: (k: Keycode) => boolean;
    onpick: (code: number) => void;
  } = $props();

  let open = $state(false);
  let q = $state("");
  let root: HTMLDivElement;
  const groups = $derived.by(() => {
    const needle = q.trim().toLowerCase();
    const out = new Map<string, Keycode[]>();
    for (const k of app.keycodes) {
      if (filter && !filter(k)) continue;
      if (needle && !k.name.toLowerCase().includes(needle) && !k.group.toLowerCase().includes(needle)) continue;
      out.set(k.group, [...(out.get(k.group) ?? []), k]);
    }
    return [...out];
  });

  function pick(k: Keycode) {
    if (k.warn && !confirm(`${k.name}: ${k.warn}. Assign it anyway?`)) return;
    open = false;
    q = "";
    onpick(k.code);
  }
</script>

<svelte:window onclick={(e) => { if (open && !root.contains(e.target as Node)) open = false; }}
  onkeydown={(e) => { if (open && e.key === "Escape") open = false; }} />

<div class="keypicker" bind:this={root}>
  <button type="button" class="input" aria-label={label} aria-expanded={open} {disabled} onclick={() => (open = !open)}>
    {value == null ? "Choose…" : app.keycodeName(value)}
  </button>
  {#if open}
    <div class="kp-pop" role="dialog" aria-label={label}>
      <!-- svelte-ignore a11y_autofocus -->
      <input class="input" placeholder="Search keys, media, mouse…" aria-label="Search" bind:value={q} autofocus />
      <div class="kp-list">
        {#each groups as [group, items] (group)}
          <p class="kp-group">{group}</p>
          {#each items as k (k.code)}
            <button type="button" class="kp-item" class:active={k.code === value} class:warn={!!k.warn} onclick={() => pick(k)}>{k.name}</button>
          {/each}
        {:else}
          <p class="note">No match.</p>
        {/each}
      </div>
    </div>
  {/if}
</div>
