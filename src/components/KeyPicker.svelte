<!-- Searchable picker with press-to-bind capture for an action keycode (catalogue: app.keycodes). -->
<script lang="ts">
  import { resolveDomCodeKeycode } from "../lib/epomaker-macro";
  import { confirmDialog } from "../lib/platform";
  import { app } from "../lib/state.svelte";
  import { toast } from "../lib/toasts.svelte";
  import type { Keycode } from "../lib/types";
  import Icon from "./Icon.svelte";

  let { value, label, disabled = false, filter, onpick }: {
    value: number | null; label: string; disabled?: boolean;
    filter?: (k: Keycode) => boolean;
    onpick: (code: number) => void;
  } = $props();

  let open = $state(false);
  let listening = $state(false);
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

  async function pick(k: Keycode) {
    if (k.warn && !(await confirmDialog(`${k.name}: ${k.warn}. Assign it anyway?`))) return;
    open = false;
    listening = false;
    q = "";
    onpick(k.code);
  }

  function startListening() {
    if (disabled) return;
    open = false;
    listening = true;
  }

  // Capture physical keypresses before browser / global shortcuts while listening.
  $effect(() => {
    if (!listening) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.repeat) { e.preventDefault(); e.stopPropagation(); return; }
      e.preventDefault();
      e.stopPropagation();
      // Esc backs out (Escape itself can still be picked from the list).
      if (e.code === "Escape") { listening = false; return; }
      const match = resolveDomCodeKeycode(e.code, app.keycodes, filter);
      if (match) {
        pick(match);
      } else {
        toast(`“${e.code}” can't be bound here — pick from the list or press another key.`, "info", 2200);
      }
    };
    window.addEventListener("keydown", onKeyDown, { capture: true });
    return () => window.removeEventListener("keydown", onKeyDown, { capture: true });
  });

  $effect(() => {
    if (disabled && listening) listening = false;
  });
</script>

<svelte:window
  onclick={(e) => {
    if (!root) return;
    // composedPath() is fixed at dispatch; by now Svelte may already have swapped out the clicked
    // button (e.g. trigger → "Press any key…"), so root.contains(e.target) would be false.
    if (!e.composedPath().includes(root)) {
      if (open) open = false;
      if (listening) listening = false;
    }
  }}
  onkeydown={(e) => { if (open && !listening && e.key === "Escape") open = false; }} />

<div class="keypicker" bind:this={root}>
  {#if listening}
    <div class="kp-listen" role="status" aria-live="polite">
      <span class="kp-listen-dot" aria-hidden="true"></span>
      <span class="kp-listen-text" title="Esc cancels — pick Escape from the list to bind it">Press any key…</span>
      <button type="button" class="kp-listen-cancel" onclick={() => (listening = false)}>Cancel</button>
    </div>
  {:else}
    <div class="kp-trigger">
      <button type="button" class="input kp-btn" aria-label={label} aria-expanded={open} {disabled} onclick={() => (open = !open)}>
        {value == null ? "Choose…" : app.keycodeName(value)}
      </button>
      <button type="button" class="kp-cap" {disabled} aria-label="Press a key to bind ({label})"
        title="Press a key on your keyboard to bind it directly"
        onclick={startListening}>
        <Icon name="keyboard" />
      </button>
    </div>
  {/if}
  {#if open}
    <div class="kp-pop" role="dialog" aria-label={label}>
      <div class="kp-pop-head">
        <!-- svelte-ignore a11y_autofocus -->
        <input class="input grow" placeholder="Search keys, media, mouse…" aria-label="Search" bind:value={q} autofocus />
        <button type="button" class="btn small" title="Press any physical key to bind" onclick={startListening}>Press key</button>
      </div>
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
