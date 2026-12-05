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

  let frameEl: HTMLDivElement | undefined;
  let boardEl: HTMLDivElement | undefined;

  const DRAG_THRESHOLD = 6;
  interface MarqueeRect { x: number; y: number; w: number; h: number; removing: boolean; }
  let marquee = $state<MarqueeRect | null>(null);

  let pointerId: number | null = null;
  let startX = 0;
  let startY = 0;
  let boardOriginX = 0;
  let boardOriginY = 0;
  let boardW = 0;
  let boardH = 0;
  let startKeyId: string | null = null;
  let removeMode = false;
  let baseSelection = new Set<string>();
  let draggingBox = false;

  function applyBoxSelection(x1: number, y1: number, x2: number, y2: number) {
    const left = Math.max(0, Math.min(x1, x2));
    const right = Math.min(boardW, Math.max(x1, x2));
    const top = Math.max(0, Math.min(y1, y2));
    const bottom = Math.min(boardH, Math.max(y1, y2));
    marquee = { x: left, y: top, w: right - left, h: bottom - top, removing: removeMode };

    const gap = 4;
    const hits = new Set<string>();
    for (const k of keys) {
      const kl = k.x * u;
      const kt = k.y * u;
      const kr = (k.x + k.w) * u - gap;
      const kb = (k.y + k.h) * u - gap;
      if (kr >= left && kl <= right && kb >= top && kt <= bottom) hits.add(k.id);
    }

    app.selection.clear();
    if (removeMode) {
      for (const id of baseSelection) if (!hits.has(id)) app.selection.add(id);
    } else {
      for (const id of baseSelection) app.selection.add(id);
      for (const id of hits) app.selection.add(id);
    }
  }

  function onBoardPointerDown(e: PointerEvent) {
    if (!selectable || e.button !== 0 || !boardEl || !frameEl) return;
    e.preventDefault();
    const rect = boardEl.getBoundingClientRect();
    boardOriginX = rect.left;
    boardOriginY = rect.top;
    boardW = rect.width;
    boardH = rect.height;
    startX = e.clientX - boardOriginX;
    startY = e.clientY - boardOriginY;
    const btn = (e.target as HTMLElement | null)?.closest<HTMLButtonElement>("button.key[data-id]");
    startKeyId = btn?.dataset.id ?? null;
    baseSelection = new Set(app.selection);
    removeMode = startKeyId != null && baseSelection.has(startKeyId) && !e.shiftKey;
    draggingBox = false;
    pointerId = e.pointerId;
    try { frameEl.setPointerCapture(e.pointerId); } catch { /* synthetic event */ }
  }

  function onBoardPointerMove(e: PointerEvent) {
    if (pointerId === null || e.pointerId !== pointerId) return;
    const curX = e.clientX - boardOriginX;
    const curY = e.clientY - boardOriginY;
    if (!draggingBox && Math.hypot(curX - startX, curY - startY) >= DRAG_THRESHOLD) {
      draggingBox = true;
    }
    if (draggingBox) applyBoxSelection(startX, startY, curX, curY);
  }

  function finishPointer(e: PointerEvent, cancelled = false) {
    if (pointerId === null || e.pointerId !== pointerId) return;
    const wasBox = draggingBox;
    const keyId = startKeyId;
    pointerId = null;
    draggingBox = false;
    marquee = null;
    try { if (frameEl?.hasPointerCapture(e.pointerId)) frameEl.releasePointerCapture(e.pointerId); } catch { /* ignore */ }
    if (cancelled) return;
    if (!wasBox) {
      if (keyId) {
        app.selection.has(keyId) ? app.selection.delete(keyId) : app.selection.add(keyId);
      } else if (!e.shiftKey) {
        app.selection.clear();
      }
    }
  }

  function keydown(e: KeyboardEvent, id: string) {
    if (!selectable || (e.key !== " " && e.key !== "Enter")) return;
    e.preventDefault();
    app.selection.has(id) ? app.selection.delete(id) : app.selection.add(id);
  }
</script>

<div class="kb" class:readonly={!selectable} bind:clientWidth={width}>
  <!-- svelte-ignore a11y_no_static_element_interactions -->
  <div class="board-frame" bind:this={frameEl}
    onpointerdown={onBoardPointerDown}
    onpointermove={onBoardPointerMove}
    onpointerup={(e) => finishPointer(e, false)}
    onpointercancel={(e) => finishPointer(e, true)}>
    <div class="board" class:compact={u < 36} bind:this={boardEl} role="group" aria-label="{def.name} keys"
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
          onkeydown={(e) => keydown(e, k.id)}>
          <span class="fill"></span>
          <span class="key-label">{k.label}</span>
          <span class="sub">{o.sub ?? ""}</span>
          <span class="dot"></span>
          {#if o.adv}<span class="key-adv">{o.adv}</span>{/if}
          {#if o.sw}<span class="key-sw"></span>{/if}
        </button>
      {/each}
      {#if marquee}
        <div class="marquee" class:removing={marquee.removing} aria-hidden="true"
          style:left="{marquee.x}px" style:top="{marquee.y}px"
          style:width="{marquee.w}px" style:height="{marquee.h}px"></div>
      {/if}
    </div>
  </div>
</div>
