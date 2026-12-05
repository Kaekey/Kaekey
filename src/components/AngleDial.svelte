<script lang="ts">
  import { angleLabel, angularDistance, normalizeAngle } from "../lib/wave";

  export interface AngleSnap {
    value: number;
    angle: number;
    label: string;
  }

  let {
    angle = 0,
    snaps,
    disabled = false,
    label = "Direction",
    oninput,
    onchange,
  }: {
    angle: number;
    snaps?: AngleSnap[];
    disabled?: boolean;
    label?: string;
    oninput?: (angle: number, snapValue?: number) => void;
    onchange?: (angle: number, snapValue?: number) => void;
  } = $props();

  let svgEl = $state<SVGSVGElement | null>(null);
  let dragging = $state(false);
  let draftAngle = $state<number | null>(null);
  let draftSnap = $state<AngleSnap | null>(null);

  const shownAngle = $derived(draftAngle ?? normalizeAngle(angle));
  const activeSnap = $derived(
    snaps?.length
      ? (draftSnap ?? nearestSnap(shownAngle, snaps))
      : null,
  );
  const displayAngle = $derived(activeSnap ? activeSnap.angle : shownAngle);
  const displayLabel = $derived(activeSnap ? activeSnap.label : angleLabel(displayAngle));

  const R = 34;
  const CX = 46;
  const CY = 46;
  const rad = $derived((displayAngle * Math.PI) / 180);
  const cos = $derived(Math.cos(rad));
  const sin = $derived(Math.sin(rad));
  const tipX = $derived(CX + cos * (R - 6));
  const tipY = $derived(CY + sin * (R - 6));
  const tailX = $derived(CX - cos * 10);
  const tailY = $derived(CY - sin * 10);
  const knobX = $derived(CX + cos * R);
  const knobY = $derived(CY + sin * R);

  // Arrowhead wings perpendicular to (cos, sin)
  const arrowPoints = $derived(() => {
    const px = -sin;
    const py = cos;
    const bx = tipX - cos * 8;
    const by = tipY - sin * 8;
    return `${tipX.toFixed(1)},${tipY.toFixed(1)} ${(bx + px * 4.5).toFixed(1)},${(by + py * 4.5).toFixed(1)} ${(bx - px * 4.5).toFixed(1)},${(by - py * 4.5).toFixed(1)}`;
  });

  const FREE_TICKS = [0, 45, 90, 135, 180, 225, 270, 315];

  function nearestSnap(deg: number, list: AngleSnap[]): AngleSnap {
    let best = list[0];
    let bestDist = Infinity;
    for (const item of list) {
      const d = angularDistance(deg, item.angle);
      if (d < bestDist) {
        bestDist = d;
        best = item;
      }
    }
    return best;
  }

  function pointerToAngle(e: PointerEvent): number {
    const rect = svgEl!.getBoundingClientRect();
    const dx = e.clientX - (rect.left + rect.width / 2);
    const dy = e.clientY - (rect.top + rect.height / 2);
    let deg = normalizeAngle((Math.atan2(dy, dx) * 180) / Math.PI);
    if (!snaps?.length && e.shiftKey) deg = normalizeAngle(Math.round(deg / 15) * 15);
    return deg;
  }

  function applyPointer(e: PointerEvent, commit: boolean) {
    const raw = pointerToAngle(e);
    if (snaps?.length) {
      const s = nearestSnap(raw, snaps);
      draftAngle = s.angle;
      draftSnap = s;
      oninput?.(s.angle, s.value);
      if (commit) onchange?.(s.angle, s.value);
    } else {
      draftAngle = raw;
      draftSnap = null;
      oninput?.(raw);
      if (commit) onchange?.(raw);
    }
  }

  function onPointerDown(e: PointerEvent) {
    if (disabled || !svgEl) return;
    e.preventDefault();
    svgEl.setPointerCapture(e.pointerId);
    dragging = true;
    applyPointer(e, false);
  }

  function onPointerMove(e: PointerEvent) {
    if (!dragging || disabled) return;
    applyPointer(e, false);
  }

  function onPointerUp(e: PointerEvent) {
    if (!dragging) return;
    dragging = false;
    if (svgEl?.hasPointerCapture(e.pointerId)) svgEl.releasePointerCapture(e.pointerId);
    applyPointer(e, true);
    draftAngle = null;
    draftSnap = null;
  }

  function onKeyDown(e: KeyboardEvent) {
    if (disabled) return;
    const step = e.key === "ArrowRight" || e.key === "ArrowDown" ? 1 : (e.key === "ArrowLeft" || e.key === "ArrowUp" ? -1 : 0);
    if (!step) return;
    e.preventDefault();
    if (snaps?.length) {
      const sorted = [...snaps].sort((a, b) => a.angle - b.angle);
      const curIdx = sorted.findIndex((s) => s.value === activeSnap?.value);
      const next = sorted[(curIdx + step + sorted.length) % sorted.length];
      oninput?.(next.angle, next.value);
      onchange?.(next.angle, next.value);
    } else {
      const next = normalizeAngle(displayAngle + step * (e.shiftKey ? 5 : 15));
      oninput?.(next);
      onchange?.(next);
    }
  }

  function pickSnap(s: AngleSnap) {
    if (disabled) return;
    oninput?.(s.angle, s.value);
    onchange?.(s.angle, s.value);
  }

  function pickFree(deg: number) {
    if (disabled) return;
    const next = normalizeAngle(deg);
    oninput?.(next);
    onchange?.(next);
  }
</script>

<div class="angle-ctl" class:disabled>
  <svg
    bind:this={svgEl}
    class="angle-dial"
    class:dragging
    viewBox="0 0 92 92"
    role="slider"
    tabindex={disabled ? -1 : 0}
    aria-label={label}
    aria-valuemin={0}
    aria-valuemax={359}
    aria-valuenow={displayAngle}
    aria-valuetext="{displayAngle}° ({displayLabel})"
    aria-disabled={disabled}
    onpointerdown={onPointerDown}
    onpointermove={onPointerMove}
    onpointerup={onPointerUp}
    onpointercancel={onPointerUp}
    onkeydown={onKeyDown}
  >
    <circle cx={CX} cy={CY} r={R} class="dial-ring" />
    <circle cx={CX} cy={CY} r={R - 14} class="dial-inner" />

    {#if snaps?.length}
      {#each snaps as s}
        {@const sr = (s.angle * Math.PI) / 180}
        <circle
          cx={CX + Math.cos(sr) * R}
          cy={CY + Math.sin(sr) * R}
          r={activeSnap?.value === s.value ? 4 : 3}
          class="dial-snap"
          class:active={activeSnap?.value === s.value}
        />
      {/each}
    {:else}
      {#each FREE_TICKS as deg}
        {@const tr = (deg * Math.PI) / 180}
        <line
          x1={CX + Math.cos(tr) * (R - 3)}
          y1={CY + Math.sin(tr) * (R - 3)}
          x2={CX + Math.cos(tr) * (R + 3)}
          y2={CY + Math.sin(tr) * (R + 3)}
          class="dial-tick"
          class:cardinal={deg % 90 === 0}
        />
      {/each}
    {/if}

    <line x1={tailX} y1={tailY} x2={tipX} y2={tipY} class="dial-vec" />
    <polygon points={arrowPoints()} class="dial-arrow" />
    <circle cx={CX} cy={CY} r="2.5" class="dial-center" />
    <circle cx={knobX} cy={knobY} r="5.5" class="dial-knob" />
  </svg>

  <div class="angle-meta">
    <div class="row gap">
      {#if snaps?.length}
        <strong class="angle-deg">{displayAngle}°</strong>
      {:else}
        <div class="num-wrap">
          <input
            class="num angle-num"
            type="number"
            min="0"
            max="359"
            step="1"
            value={displayAngle}
            aria-label="{label} degrees"
            {disabled}
            oninput={(e) => {
              const v = +e.currentTarget.value;
              if (!Number.isNaN(v)) pickFree(v);
            }}
          />
          <span class="unit">°</span>
        </div>
      {/if}
      <span class="muted small">{displayLabel}</span>
    </div>

    {#if snaps?.length}
      <div class="angle-presets">
        {#each snaps as s}
          <button
            type="button"
            class="angle-chip"
            class:active={activeSnap?.value === s.value}
            {disabled}
            onclick={() => pickSnap(s)}
          >{s.angle}°</button>
        {/each}
      </div>
    {:else}
      <div class="angle-presets">
        {#each FREE_TICKS as deg}
          <button
            type="button"
            class="angle-chip"
            class:active={displayAngle === deg}
            {disabled}
            onclick={() => pickFree(deg)}
          >{deg}°</button>
        {/each}
      </div>
    {/if}
  </div>
</div>
