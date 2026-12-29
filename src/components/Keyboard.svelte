<script module lang="ts">
  let nextBoardUid = 0;
</script>

<!-- Draws any keyboard definition. In "select" mode keys can be clicked or dragged across
     to select them (selection lives in app.selection); "view" mode is read-only. -->
<script lang="ts">
  import { isRgbLit, rgbCss, type SwitchDisplayMode } from "../lib/key-meta";
  import type { OverlayFn } from "../lib/overlay";
  import { app } from "../lib/state.svelte";
  import type { CatalogSwitch } from "../lib/switch-catalog-core";
  import type { KeyboardDefinition } from "../lib/types";
  import { inkFor } from "../lib/util";
  import KeyHoverCard from "./KeyHoverCard.svelte";
  import SwitchGlyph from "./SwitchGlyph.svelte";
  import SwitchLedOverlay from "./SwitchLedOverlay.svelte";

  let { def, overlay, mode = "select", switchDisplay = "none", pageId }: {
    def: KeyboardDefinition;
    overlay?: OverlayFn;
    mode?: "select" | "view";
    switchDisplay?: SwitchDisplayMode;
    pageId?: string;
  } = $props();

  const boardUid = ++nextBoardUid;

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
  const keysById = $derived(new Map(keys.map((k) => [k.id, k])));
  const cols = $derived(Math.max(...keys.map((k) => k.x + k.w)));
  const rows = $derived(Math.max(def.layout.length, ...keys.map((k) => k.y + k.h)));

  let width = $state(0);
  const u = $derived(Math.max(20, Math.min(58, Math.floor((width - 28) / cols))));
  const compact = $derived(u < 36);
  const selectable = $derived(mode === "select");
  const showSwitchArt = $derived(switchDisplay !== "none" && !compact);

  // Deduplicate switch SVG geometry on the board into a small <symbol> sprite table
  // so 80–108 keys reuse 1–4 symbols instead of stamping hundreds of inline paths.
  const switchSprite = $derived.by(() => {
    const symbols: CatalogSwitch[] = [];
    const keySymbol = new Map<string, number>();
    if (!showSwitchArt) return { symbols, keySymbol };
    const byId = new Map<string, number>();
    for (const k of keys) {
      const sw = app.switchForKey(k.id);
      if (!sw) continue;
      let idx = byId.get(sw.id);
      if (idx === undefined) {
        idx = symbols.length;
        symbols.push(sw);
        byId.set(sw.id, idx);
      }
      keySymbol.set(k.id, idx);
    }
    return { symbols, keySymbol };
  });

  let frameEl: HTMLDivElement | undefined;
  let boardEl: HTMLDivElement | undefined;

  const DRAG_THRESHOLD = 6;
  interface MarqueeRect { x: number; y: number; w: number; h: number; removing: boolean; }
  let marquee = $state<MarqueeRect | null>(null);

  // Floating mouse-hover key inspection card (suppressed on touch & during drag).
  let hover = $state<{ id: string; x: number; y: number } | null>(null);
  const hoveredKey = $derived(hover && !marquee ? keysById.get(hover.id) ?? null : null);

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

  function updateHoverFromPointer(e: PointerEvent) {
    if (e.pointerType !== "mouse" || pointerId !== null) {
      if (hover) hover = null;
      return;
    }
    const btn = (e.target as HTMLElement | null)?.closest<HTMLButtonElement>("button.key[data-id]");
    const id = btn?.dataset.id ?? null;
    hover = id ? { id, x: e.clientX, y: e.clientY } : null;
  }

  function onBoardPointerDown(e: PointerEvent) {
    hover = null;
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
    if (pointerId === null) {
      updateHoverFromPointer(e);
      return;
    }
    if (e.pointerId !== pointerId) return;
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

<svelte:window onscroll={() => (hover = null)} onblur={() => (hover = null)} />

<div class="kb" class:readonly={!selectable} bind:clientWidth={width}>
  {#if switchSprite.symbols.length}
    <svg class="sw-sprite" width="0" height="0" aria-hidden="true" focusable="false">
      <defs>
        {#each switchSprite.symbols as sw, idx (sw.id)}
          <symbol id="kb-sw-{boardUid}-{idx}" viewBox="0 0 40 40" fill="none">
            <SwitchGlyph {sw} />
          </symbol>
        {/each}
      </defs>
    </svg>
  {/if}

  <!-- svelte-ignore a11y_no_static_element_interactions -->
  <div class="board-frame" bind:this={frameEl}
    onpointerdown={onBoardPointerDown}
    onpointermove={onBoardPointerMove}
    onpointerleave={() => (hover = null)}
    onpointerup={(e) => finishPointer(e, false)}
    onpointercancel={(e) => finishPointer(e, true)}>
    <div class="board" class:compact bind:this={boardEl} role="group" aria-label="{def.name} keys"
      style:--u="{u}px" style:--cols={cols} style:--rows={rows}>
      {#each keys as k (k.id)}
        {@const o = overlay?.(k.id) ?? {}}
        {@const selected = app.selection.has(k.id)}
        {@const swIdx = showSwitchArt ? switchSprite.keySymbol.get(k.id) : undefined}
        {@const swObj = swIdx !== undefined ? switchSprite.symbols[swIdx] : undefined}
        {@const capsOff = switchDisplay === "caps-off" && swIdx !== undefined}
        {@const swBadge = switchDisplay === "badge" && swIdx !== undefined}
        {@const ledLit = isRgbLit(o.bg)}
        <button type="button" class="key" data-id={k.id}
          class:selected class:lit={!!o.bg} class:tinted={!!o.tint && !capsOff}
          class:caps-off={capsOff} class:sw-badge={swBadge}
          class:led-on={capsOff && ledLit}
          class:led-translucent={capsOff && ledLit && !!swObj?.translucent}
          class:has-dot={o.dot} class:has-sw={o.sw && !capsOff && !swBadge}
          aria-label={o.tooltip ? `${k.title}, ${o.tooltip}` : k.title}
          aria-pressed={selectable ? selected : undefined}
          style:--x={k.x} style:--y={k.y} style:--w={k.w} style:--h={k.h} style:--fill={o.fill ?? 0}
          style:--key-bg={rgbCss(o.bg)} style:--key-ink={o.bg ? inkFor(o.bg) : null}
          style:--key-tint={o.tint ?? null}
          onkeydown={(e) => keydown(e, k.id)}>
          <span class="fill"></span>
          {#if capsOff}
            {#if k.w >= 2}
              <span class="key-stabs" aria-hidden="true">
                <span class="stab"></span>
                <span class="stab"></span>
              </span>
            {/if}
            <svg class="key-sw-art" viewBox="0 0 40 40" aria-hidden="true" focusable="false">
              <use href="#kb-sw-{boardUid}-{swIdx}" />
              <SwitchLedOverlay rgb={o.bg} housingShape={swObj?.housingShape} />
            </svg>
          {/if}
          <span class="key-label">{k.label}</span>
          {#if o.sub}<span class="sub">{o.sub}</span>{/if}
          <span class="dot"></span>
          {#if o.adv}<span class="key-adv">{o.adv}</span>{/if}
          {#if swBadge}
            <svg class="key-sw-badge" viewBox="0 0 40 40" aria-hidden="true" focusable="false">
              <use href="#kb-sw-{boardUid}-{swIdx}" />
              <SwitchLedOverlay rgb={o.bg} housingShape={swObj?.housingShape} compact />
            </svg>
          {:else if o.sw && !capsOff}
            <span class="key-sw"></span>
          {/if}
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

{#if hoveredKey && hover}
  <KeyHoverCard
    keyId={hoveredKey.id}
    label={hoveredKey.label}
    title={hoveredKey.title}
    x={hover.x}
    y={hover.y}
    {pageId}
  />
{/if}
