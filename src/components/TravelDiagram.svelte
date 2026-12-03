<!-- Visual Hall-effect switch travel & deadzone cross-section (0.0 -> max mm) with live stem depth. -->
<script lang="ts">
  import { fmt } from "../lib/util";

  let {
    label = "",
    max = 3.5,
    actuation = 2.0,
    release = 2.0,
    topDeadzone = 0,
    bottomDeadzone = 0,
    rt = false,
    rtPress = 0.2,
    rtRelease = 0.2,
    travel = 0,
  }: {
    label?: string;
    max: number;
    actuation: number;
    release?: number;
    topDeadzone?: number;
    bottomDeadzone?: number;
    rt?: boolean;
    rtPress?: number;
    rtRelease?: number;
    travel?: number;
  } = $props();

  const W = 268;
  const H = 224;
  const TOP = 20;
  const BOT = 200;
  const TRACK_X = 56;
  const TRACK_W = 54;
  const SPAN = BOT - TOP;

  const clampMm = (v: number) => Math.max(0, Math.min(max, v));
  const yOf = (mm: number) => TOP + (clampMm(mm) / (max || 1)) * SPAN;

  const topDzH = $derived(yOf(topDeadzone) - TOP);
  const botDzStartY = $derived(yOf(Math.max(0, max - bottomDeadzone)));
  const botDzH = $derived(BOT - botDzStartY);
  const actY = $derived(yOf(actuation));
  const relMm = $derived(release ?? actuation);
  const relY = $derived(yOf(relMm));
  const showRel = $derived(Math.abs(relMm - actuation) >= 0.005);
  const liveY = $derived(yOf(travel));
  const liveH = $derived(Math.max(0, liveY - TOP));
  const actuated = $derived(travel >= actuation && travel > 0);
  const rtBandTop = $derived(yOf(Math.max(topDeadzone, actuation - rtRelease)));
  const rtBandBot = $derived(yOf(Math.min(max - bottomDeadzone, actuation + rtPress)));

  const ticks = $derived.by(() => {
    const out: number[] = [0];
    for (let m = 1; m < max - 0.15; m += 1) out.push(m);
    out.push(max);
    return out;
  });

  // Keep right-hand callout labels from colliding when actuation & release are close.
  const relLabelY = $derived(
    Math.abs(relY - actY) < 16 ? (relY >= actY ? actY + 16 : actY - 16) : relY,
  );
</script>

<div class="travel-diagram">
  <svg viewBox="0 0 {W} {H}" role="img" aria-label="Switch travel diagram{label ? ` for ${label}` : ''}">
    <defs>
      <pattern id="dz-hatch" width="6" height="6" patternUnits="userSpaceOnUse" patternTransform="rotate(45)">
        <line x1="0" y1="0" x2="0" y2="6" stroke="var(--warn)" stroke-width="1.5" stroke-opacity="0.38" />
      </pattern>
    </defs>

    <!-- Switch shaft background -->
    <rect x={TRACK_X} y={TOP} width={TRACK_W} height={SPAN} rx="8" fill="var(--panel-2)" stroke="var(--line)" stroke-width="1.5" />

    <!-- Millimetre ruler ticks -->
    {#each ticks as tick}
      {@const ty = yOf(tick)}
      <line x1={TRACK_X - 7} y1={ty} x2={TRACK_X - 2} y2={ty} stroke="var(--faint)" stroke-width="1" />
      <text x={TRACK_X - 10} y={ty + 4} text-anchor="end" fill="var(--muted)" font-size="11" font-family="ui-monospace, monospace">
        {tick.toFixed(1)}
      </text>
    {/each}
    <text x={TRACK_X - 10} y={TOP - 6} text-anchor="end" fill="var(--faint)" font-size="10">mm</text>

    <!-- Top deadzone band -->
    {#if topDeadzone > 0}
      <rect x={TRACK_X + 1} y={TOP + 1} width={TRACK_W - 2} height={Math.max(2, topDzH - 1)} rx="6" fill="url(#dz-hatch)" />
      <rect x={TRACK_X + 1} y={TOP + 1} width={TRACK_W - 2} height={Math.max(2, topDzH - 1)} rx="6" fill="var(--warn)" fill-opacity="0.14" />
      <line x1={TRACK_X} y1={TOP + topDzH} x2={TRACK_X + TRACK_W + 6} y2={TOP + topDzH} stroke="var(--warn)" stroke-width="1.2" stroke-dasharray="3 2" />
      <text x={TRACK_X + TRACK_W + 10} y={Math.max(TOP + 10, TOP + topDzH / 2 + 4)} fill="var(--warn)" font-size="11">
        Top DZ {fmt(topDeadzone)} mm
      </text>
    {/if}

    <!-- Bottom deadzone band -->
    {#if bottomDeadzone > 0}
      <rect x={TRACK_X + 1} y={botDzStartY} width={TRACK_W - 2} height={Math.max(2, botDzH - 1)} rx="6" fill="url(#dz-hatch)" />
      <rect x={TRACK_X + 1} y={botDzStartY} width={TRACK_W - 2} height={Math.max(2, botDzH - 1)} rx="6" fill="var(--warn)" fill-opacity="0.14" />
      <line x1={TRACK_X} y1={botDzStartY} x2={TRACK_X + TRACK_W + 6} y2={botDzStartY} stroke="var(--warn)" stroke-width="1.2" stroke-dasharray="3 2" />
      <text x={TRACK_X + TRACK_W + 10} y={Math.min(BOT - 2, botDzStartY + botDzH / 2 + 4)} fill="var(--warn)" font-size="11">
        Bot DZ {fmt(bottomDeadzone)} mm
      </text>
    {/if}

    <!-- Rapid Trigger sensitivity span around actuation -->
    {#if rt}
      <rect x={TRACK_X + 5} y={rtBandTop} width={TRACK_W - 10} height={Math.max(4, rtBandBot - rtBandTop)} rx="3"
        fill="var(--accent-2)" fill-opacity="0.22" stroke="var(--accent-2)" stroke-width="1" stroke-opacity="0.65" />
    {/if}

    <!-- Live key travel fill & stem plunger -->
    {#if liveH > 0.5}
      <rect x={TRACK_X + 6} y={TOP + 1} width={TRACK_W - 12} height={liveH} rx="5"
        fill={actuated ? "var(--ok)" : "var(--accent)"} fill-opacity="0.45" />
      <line x1={TRACK_X + 4} y1={liveY} x2={TRACK_X + TRACK_W - 4} y2={liveY}
        stroke={actuated ? "var(--ok)" : "var(--accent)"} stroke-width="3" stroke-linecap="round" />
    {/if}

    <!-- Actuation point line & label -->
    <line x1={TRACK_X - 2} y1={actY} x2={TRACK_X + TRACK_W + 8} y2={actY} stroke="var(--accent)" stroke-width="2" />
    <circle cx={TRACK_X + TRACK_W + 8} cy={actY} r="3" fill="var(--accent)" />
    <text x={TRACK_X + TRACK_W + 14} y={actY + 4} fill="var(--text)" font-size="11.5" font-weight="600">
      Actuate {fmt(actuation)} mm
    </text>

    <!-- Independent release point line & label -->
    {#if showRel}
      <line x1={TRACK_X - 2} y1={relY} x2={TRACK_X + TRACK_W + 8} y2={relY} stroke="var(--accent-2)" stroke-width="1.8" stroke-dasharray="4 2" />
      <circle cx={TRACK_X + TRACK_W + 8} cy={relY} r="2.8" fill="var(--accent-2)" />
      <text x={TRACK_X + TRACK_W + 14} y={relLabelY + 4} fill="var(--accent-2)" font-size="11">
        Release {fmt(relMm)} mm
      </text>
    {/if}

    <!-- Bottom live summary caption -->
    <text x={TRACK_X + TRACK_W / 2} y={H - 6} text-anchor="middle" fill={actuated ? "var(--ok)" : "var(--muted)"} font-size="11" font-family="ui-monospace, monospace">
      {travel > 0 ? `${fmt(travel)} mm` : (label || "Rest 0.00")}
    </text>
    {#if rt}
      <text x={TRACK_X + TRACK_W + 14} y={H - 6} fill="var(--accent-2)" font-size="10.5">
        RT ↓{fmt(rtPress)} / ↑{fmt(rtRelease)} mm
      </text>
    {/if}
  </svg>
</div>

<style>
  .travel-diagram {
    display: flex;
    align-items: center;
    justify-content: center;
    background: var(--bg-elev);
    border: 1px solid var(--line);
    border-radius: var(--radius-s);
    padding: 8px 6px;
  }
  .travel-diagram svg {
    width: 100%;
    max-width: 280px;
    height: auto;
    display: block;
  }
</style>
