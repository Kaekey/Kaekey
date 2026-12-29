<!-- Real-time scrolling SVG travel waveform for debugging actuation, release, deadzones, and rapid trigger. -->
<script module lang="ts">
  export interface TravelSample {
    t: number;
    v: number;
  }
</script>

<script lang="ts">
  import { fmt } from "../lib/util";

  let {
    label = "Press any key",
    max = 3.3,
    samples = [],
    windowMs = 2000,
    now = 0,
    sampleRateHz = 0,
    actuation = 2.0,
    release = null,
    topDeadzone = 0,
    bottomDeadzone = 0,
    rt = false,
    rtPress = 0.2,
    rtRelease = 0.2,
    peak = 0,
    presses = 0,
  }: {
    label?: string;
    max: number;
    samples: TravelSample[];
    windowMs?: number;
    now?: number;
    sampleRateHz?: number;
    actuation?: number;
    release?: number | null;
    topDeadzone?: number;
    bottomDeadzone?: number;
    rt?: boolean;
    rtPress?: number;
    rtRelease?: number;
    peak?: number;
    presses?: number;
  } = $props();

  const W = 520;
  const H = 156;
  const PAD_L = 38;
  const PAD_R = 10;
  const PAD_T = 12;
  const PAD_B = 22;
  const plotW = W - PAD_L - PAD_R;
  const plotH = H - PAD_T - PAD_B;

  const safeMax = $derived(Math.max(0.5, max));
  const safeWindow = $derived(Math.max(250, windowMs));
  const yOf = (mm: number) => PAD_T + (Math.max(0, Math.min(safeMax, mm)) / safeMax) * plotH;

  const lastSample = $derived(samples.length ? samples[samples.length - 1] : null);
  const refNow = $derived(now > 0 ? Math.max(now, lastSample?.t ?? 0) : (lastSample?.t ?? 0));
  const xOf = (t: number) => {
    const frac = 1 - (refNow - t) / safeWindow;
    return PAD_L + Math.max(0, Math.min(1, frac)) * plotW;
  };

  const topDzH = $derived(Math.max(0, yOf(topDeadzone) - PAD_T));
  const botDzY = $derived(yOf(Math.max(0, safeMax - bottomDeadzone)));
  const botDzH = $derived(Math.max(0, PAD_T + plotH - botDzY));
  const actY = $derived(yOf(actuation));
  const hasDistinctRelease = $derived(release != null && Math.abs(release - actuation) >= 0.01);
  const relY = $derived(release != null ? yOf(release) : actY);

  const cur = $derived(lastSample ? lastSample.v : 0);
  const active = $derived(cur >= actuation);

  const visibleSamples = $derived.by(() => {
    if (!samples.length) return [] as TravelSample[];
    const cutoff = refNow - safeWindow;
    let start = 0;
    while (start < samples.length - 1 && samples[start + 1].t < cutoff) start++;
    return start > 0 ? samples.slice(start) : samples;
  });

  const points = $derived.by(() => {
    if (visibleSamples.length < 2) return "";
    return visibleSamples.map((s) => `${xOf(s.t).toFixed(1)},${yOf(s.v).toFixed(1)}`).join(" ");
  });

  const areaPath = $derived.by(() => {
    if (visibleSamples.length < 2) return "";
    const firstX = xOf(visibleSamples[0].t).toFixed(1);
    const lastX = xOf(visibleSamples[visibleSamples.length - 1].t).toFixed(1);
    const coords = visibleSamples.map((s) => `${xOf(s.t).toFixed(1)},${yOf(s.v).toFixed(1)}`);
    return `M ${firstX},${PAD_T} L ${coords.join(" L ")} L ${lastX},${PAD_T} Z`;
  });

  const ticks = $derived([0, safeMax * 0.5, safeMax]);
  const windowLabel = $derived(safeWindow % 1000 === 0 ? `${safeWindow / 1000}s` : `${(safeWindow / 1000).toFixed(1)}s`);
</script>

<div class="wf">
  <div class="wf-head">
    <strong>{label}</strong>
    <div class="wf-stats small">
      <span>Now <strong>{fmt(cur)} mm</strong></span>
      <span>Peak <strong>{fmt(peak)} mm</strong></span>
      <span>Presses <strong>{presses}</strong></span>
      {#if sampleRateHz > 0}
        <span title="Measured live analog telemetry rate">Rate <strong>{sampleRateHz} Hz</strong></span>
      {/if}
      {#if rt}
        <span>RT <strong class="wf-rt-val">{fmt(rtPress)}/{fmt(rtRelease)} mm</strong></span>
      {/if}
    </div>
  </div>

  <svg viewBox="0 0 {W} {H}" class="wf-svg" role="img" aria-label="Live travel waveform for {label}">
    <!-- Plot background -->
    <rect x={PAD_L} y={PAD_T} width={plotW} height={plotH} rx="6" class="wf-bg" />

    <!-- Top & bottom deadzones -->
    {#if topDzH > 0.5}
      <rect x={PAD_L} y={PAD_T} width={plotW} height={topDzH} class="wf-dz" />
    {/if}
    {#if botDzH > 0.5}
      <rect x={PAD_L} y={botDzY} width={plotW} height={botDzH} class="wf-dz" />
    {/if}

    <!-- Horizontal guide ticks (0 mm at top, bottom-out at bottom) -->
    {#each ticks as t}
      {@const y = yOf(t)}
      <line x1={PAD_L} x2={W - PAD_R} y1={y} y2={y} class="wf-grid" />
      <text x={PAD_L - 6} y={y + 3.5} text-anchor="end" class="wf-axis">{t.toFixed(1)}</text>
    {/each}

    <!-- Independent release threshold -->
    {#if hasDistinctRelease}
      <line x1={PAD_L} x2={W - PAD_R} y1={relY} y2={relY} class="wf-rel" />
    {/if}

    <!-- Actuation threshold -->
    <line x1={PAD_L} x2={W - PAD_R} y1={actY} y2={actY} class="wf-act" />
    <text x={W - PAD_R - 4} y={Math.max(PAD_T + 10, actY - 4)} text-anchor="end" class="wf-act-lbl">
      Act {fmt(actuation)} mm
    </text>

    <!-- Filled waveform area + line -->
    {#if visibleSamples.length > 1}
      <path d={areaPath} class="wf-area" class:active />
      <polyline points={points} fill="none" class="wf-line" class:active />
    {/if}

    <!-- Current sample marker -->
    {#if lastSample}
      <circle cx={xOf(lastSample.t)} cy={yOf(lastSample.v)} r="3.5" class="wf-dot" class:active />
    {/if}

    <!-- X-axis caption -->
    <text x={PAD_L} y={H - 5} class="wf-axis">← {windowLabel} history (mm depth, 0 at top)</text>
    <text x={W - PAD_R} y={H - 5} text-anchor="end" class="wf-axis">now</text>
  </svg>
</div>

<style>
  .wf {
    display: grid;
    gap: 8px;
    padding: 12px;
    border-radius: var(--radius-s);
    border: 1px solid var(--line);
    background: var(--bg);
  }
  .wf-head {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 10px;
    flex-wrap: wrap;
  }
  .wf-stats {
    display: flex;
    align-items: center;
    gap: 12px;
    flex-wrap: wrap;
    color: var(--muted);
    font-variant-numeric: tabular-nums;
  }
  .wf-stats strong {
    color: var(--text);
  }
  .wf-stats .wf-rt-val {
    color: var(--accent-2);
  }
  .wf-svg {
    width: 100%;
    height: auto;
    display: block;
  }
  .wf-bg {
    fill: var(--panel);
    stroke: var(--line);
    stroke-width: 1;
  }
  .wf-dz {
    fill: color-mix(in oklab, var(--warn) 18%, transparent);
  }
  .wf-grid {
    stroke: var(--line);
    stroke-width: 1;
    opacity: 0.65;
  }
  .wf-axis {
    fill: var(--faint);
    font-size: 9.5px;
    font-variant-numeric: tabular-nums;
  }
  .wf-act {
    stroke: var(--accent);
    stroke-width: 1.6;
    stroke-dasharray: 5 3;
  }
  .wf-act-lbl {
    fill: var(--accent);
    font-size: 9.5px;
    font-weight: 600;
  }
  .wf-rel {
    stroke: var(--warn);
    stroke-width: 1.3;
    stroke-dasharray: 3 3;
  }
  .wf-area {
    fill: color-mix(in oklab, var(--accent) 16%, transparent);
  }
  .wf-area.active {
    fill: color-mix(in oklab, var(--accent-2) 22%, transparent);
  }
  .wf-line {
    stroke: var(--accent);
    stroke-width: 2;
    stroke-linejoin: round;
    stroke-linecap: round;
  }
  .wf-line.active {
    stroke: var(--accent-2);
  }
  .wf-dot {
    fill: var(--accent);
  }
  .wf-dot.active {
    fill: var(--accent-2);
  }
</style>
