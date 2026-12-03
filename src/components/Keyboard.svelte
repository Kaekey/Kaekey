<!-- Draws any keyboard definition. In "select" mode keys can be clicked or dragged across
     to select them (selection lives in app.selection); "view" mode is read-only. -->
<script lang="ts">
  import type { OverlayFn } from "../lib/overlay";
  import { app } from "../lib/state.svelte";
  import type { KeyboardDefinition } from "../lib/types";
  import { inkFor } from "../lib/util";

  let { def, overlay, mode = "select" }: {
    def: KeyboardDefinition; overlay?: OverlayFn; mode?: "select" | "view";
  } = $props();

  // Absolute positions in key units, computed once per definition.
  const keys = $derived.by(() => {
    const out: { id: string; label: string; title: string; x: number; y: number; w: number; h: number }[] = [];
    def.layout.forEach((row, y) => {
      let x = 0;
      for (const k of row) {
        x += k.x ?? 0;
        const w = k.w ?? 1;
        const h = k.h ?? 1;
        out.push({ id: k.id, label: k.label, title: k.name ?? k.label, x, y, w, h });
        x += w;
      }
    });
    return out;
  });
  const cols = $derived(Math.max(...keys.map((k) => k.x + k.w)));
  const rows = $derived(Math.max(def.layout.length, ...keys.map((k) => k.y + k.h)));

  let width = $state(0);
  const u = $derived(Math.max(26, Math.min(58, Math.floor((width - 40) / cols))));
  const selectable = $derived(mode === "select");

  let drag: "add" | "remove" | null = null;

  function down(e: PointerEvent, id: string) {
    if (!selectable || e.button !== 0) return;
    e.preventDefault();
    drag = app.selection.has(id) ? "remove" : "add";
    set(id);
  }
  function enter(id: string) { if (drag) set(id); }
  function set(id: string) { drag === "add" ? app.selection.add(id) : app.selection.delete(id); }
  function keydown(e: KeyboardEvent, id: string) {
    if (!selectable || (e.key !== " " && e.key !== "Enter")) return;
    e.preventDefault();
    app.selection.has(id) ? app.selection.delete(id) : app.selection.add(id);
  }
</script>

<svelte:window onpointerup={() => (drag = null)} />

<div class="kb" class:readonly={!selectable} bind:clientWidth={width}>
  <div class="board-frame">
    <div class="board" class:compact={u < 36} role="group" aria-label="{def.name} keys"
      style:--u="{u}px" style:--cols={cols} style:--rows={rows}>
      {#each keys as k (k.id)}
        {@const o = overlay?.(k.id) ?? {}}
        {@const selected = app.selection.has(k.id)}
        <button type="button" class="key" data-id={k.id} class:selected class:lit={!!o.bg} class:tinted={!!o.tint}
          class:has-dot={o.dot} class:has-sw={o.sw}
          title={o.tooltip ? `${k.title} — ${o.tooltip}` : k.title} aria-pressed={selectable ? selected : undefined}
          style:--x={k.x} style:--y={k.y} style:--w={k.w} style:--h={k.h} style:--fill={o.fill ?? 0}
          style:--key-bg={o.bg ? `rgb(${o.bg.join(",")})` : null} style:--key-ink={o.bg ? inkFor(o.bg) : null}
          style:--key-tint={o.tint ?? null}
          onpointerdown={(e) => down(e, k.id)} onpointerenter={() => enter(k.id)} onkeydown={(e) => keydown(e, k.id)}>
          <span class="fill"></span>
          <span class="key-label">{k.label}</span>
          <span class="sub">{o.sub ?? ""}</span>
          <span class="dot"></span>
          {#if o.adv}<span class="key-adv">{o.adv}</span>{/if}
          {#if o.sw}<span class="key-sw"></span>{/if}
        </button>
      {/each}
    </div>
  </div>
</div>
