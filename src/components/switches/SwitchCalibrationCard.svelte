<script lang="ts">
  import { untrack } from "svelte";
  import Card from "../Card.svelte";
  import HelpTip from "../HelpTip.svelte";
  import Meter from "../Meter.svelte";
  import SwitchIcon from "../SwitchIcon.svelte";
  import { app } from "../../lib/state.svelte";
  import {
    MAX_PCB_MM,
    MIN_PCB_MM,
    PCB_THICKNESS_PRESETS,
    STANDARD_PCB_MM,
    estimatePcbDepthFromPeak,
    fluxScaleForPcb,
    type CatalogSwitch,
  } from "../../lib/switch-catalog-core";
  import { toast } from "../../lib/toasts.svelte";
  import { fmt } from "../../lib/util";

  interface Props {
    selected: readonly string[];
    hasCatalog: boolean;
    nativePresets: readonly CatalogSwitch[];
    maxTravel: number;
    boardId: string | undefined;
    applyingId: string | null;
    /** Bumped by the parent whenever a switch assignment succeeds so peak measurement resets. */
    peakResetSeq: number;
    onTestHeadroom: (keyId: string, preset: CatalogSwitch) => Promise<void>;
  }

  let {
    selected,
    hasCatalog,
    nativePresets,
    maxTravel,
    boardId,
    applyingId,
    peakResetSeq,
    onTestHeadroom,
  }: Props = $props();

  let fitKeyId = $state<string | null>(null);
  let fitPeak = $state(0);
  let pcbProbeOpen = $state(false);
  /** Optional explicit physical switch ID for PCB depth estimation (empty = use inspected key's assigned switch). */
  let pcbRefSwitchId = $state("");

  const highestFluxPreset = $derived(
    nativePresets.reduce((best, p) => (p.bottomFluxGs > best.bottomFluxGs ? p : best), nativePresets[0]),
  );
  const lowestFluxPreset = $derived(
    nativePresets.reduce((best, p) => (p.bottomFluxGs < best.bottomFluxGs ? p : best), nativePresets[0]),
  );
  const pcbScalePct = $derived(Math.round((fluxScaleForPcb(app.pcbThicknessMm) - 1) * 100));
  const pcbNonDefault = $derived(Math.abs(app.pcbThicknessMm - STANDARD_PCB_MM) > 0.005);

  $effect(() => {
    void peakResetSeq;
    untrack(() => { fitPeak = 0; });
  });

  $effect(() => {
    const first = selected[0] ?? null;
    if (first && first !== fitKeyId) {
      fitKeyId = first;
      fitPeak = 0;
    }
  });

  $effect(() => {
    const tel = app.telemetry;
    untrack(() => {
      if (!fitKeyId) {
        let deepest: string | null = null;
        let maxV = 0.05;
        for (const [id, v] of Object.entries(tel)) {
          if (v > maxV) { maxV = v; deepest = id; }
        }
        if (deepest) { fitKeyId = deepest; fitPeak = maxV; return; }
      }
      if (fitKeyId) {
        const cur = tel[fitKeyId] ?? 0;
        if (cur > fitPeak) fitPeak = cur;
      }
    });
  });

  const fitCurrent = $derived(fitKeyId ? (app.telemetry[fitKeyId] ?? 0) : 0);
  const fitSwitch = $derived(fitKeyId ? app.switchForKey(fitKeyId) : null);
  const fitPresetId = $derived(fitKeyId ? (app.settings?.[fitKeyId]?.switchType ?? 0) : 0);
  const fitDiagnosis = $derived.by(() => {
    if (!fitKeyId) return { tone: "muted", text: "Select or press a key all the way down to check its calibration fit." };
    if (fitPeak < 0.2 && fitCurrent > 0.15) {
      return { tone: "warn", text: `Rest reading is ${fmt(fitCurrent)} mm — initial flux may be higher than Preset #${fitPresetId}. Try a higher-flux preset or add top deadzone.` };
    }
    if (fitPeak < 0.25) {
      return { tone: "muted", text: `Press ${app.keyName(fitKeyId)} all the way to bottom-out to verify full travel range.` };
    }
    if (fitPeak >= maxTravel - 0.15) {
      return { tone: "ok", text: `Clean full-range travel (${fmt(fitPeak)} / ${fmt(maxTravel)} mm) on Preset #${fitPresetId}.` };
    }
    if (fitPeak < maxTravel - 0.35) {
      const lowHint = lowestFluxPreset
        ? `Try a lower-flux preset like #${lowestFluxPreset.nativePresetId} ${lowestFluxPreset.name.replace("Gateron Magnetic ", "")}, or adjust PCB depth below.`
        : "Try a lower-flux preset or adjust PCB depth below.";
      return {
        tone: "warn",
        text: `Peaked short at ${fmt(fitPeak)} / ${fmt(maxTravel)} mm — bottom flux may be weaker than Preset #${fitPresetId}. ${lowHint}`,
      };
    }
    return { tone: "ok", text: `Good range (${fmt(fitPeak)} / ${fmt(maxTravel)} mm) on Preset #${fitPresetId}.` };
  });

  /** Reference switches shown in the PCB depth probe selector (board stock + native LUTs + popular anchors). */
  const pcbProbeCandidates = $derived.by(() => {
    const byId = new Map(app.allSwitches.map((s) => [s.id, s]));
    const list: CatalogSwitch[] = [];
    const pushUnique = (s?: CatalogSwitch) => {
      if (s && !list.some((x) => x.id === s.id)) list.push(s);
    };
    if (boardId) {
      for (const s of app.allSwitches) {
        if (s.stockFor?.includes(boardId)) pushUnique(s);
      }
    }
    for (const s of nativePresets.slice(0, 6)) pushUnique(s);
    const pinnedIds = [
      "off-tnt-six-realms-silent",
      "off-tnt-six-realms-silent-pro",
      "off-tnt-six-realms-hifi",
      "epomaker-creamy-jade",
      "epomaker-duskrise",
      "leobog-wing-chun",
      "geon-raw-he",
      "owlab-ti-he",
    ];
    for (const id of pinnedIds) pushUnique(byId.get(id));
    for (const s of app.customSwitches) pushUnique(s);
    return list;
  });

  const pcbRefSwitch = $derived(
    (pcbRefSwitchId ? app.allSwitches.find((s) => s.id === pcbRefSwitchId) : null) ?? fitSwitch,
  );

  const pcbEstimate = $derived.by(() => {
    if (!hasCatalog || !fitKeyId || !pcbRefSwitch) return null;
    return estimatePcbDepthFromPeak({
      peakMm: fitPeak,
      maxTravelMm: maxTravel,
      activePresetId: fitPresetId,
      switchSpec: pcbRefSwitch,
      nativePresets,
    });
  });

  async function testHeadroomOnHighestFlux() {
    if (!fitKeyId || applyingId || !highestFluxPreset) return;
    await onTestHeadroom(fitKeyId, highestFluxPreset);
    fitPeak = 0;
  }
</script>

<Card title="Live calibration fit-check"
  desc="Press a key all the way down to verify your chosen preset tracks its full physical stroke cleanly.">
  {#snippet actions()}
    <button class="btn small ghost" onclick={() => (fitPeak = 0)}>Reset peak</button>
  {/snippet}
  {#if fitKeyId}
    <div class="row between wrap small">
      <span class="row" style="gap: 6px">
        <span>Inspecting <strong>{app.keyName(fitKeyId)}</strong></span>
        {#if fitSwitch}
          <span>·</span>
          <SwitchIcon stem={fitSwitch.color} housing={fitSwitch.housingColor} translucent={fitSwitch.translucent} boxStem={fitSwitch.boxStem} stemShape={fitSwitch.stemShape} housingShape={fitSwitch.housingShape} size={18} />
          <span>{fitSwitch.name}</span>
        {/if}
      </span>
      <span class="muted">Preset #{fitPresetId} · Peak {fmt(fitPeak)} mm</span>
    </div>
    <Meter label="Live" value={fitCurrent} max={maxTravel} mark={app.settings?.[fitKeyId]?.actuation} on={fitCurrent >= (app.settings?.[fitKeyId]?.actuation ?? maxTravel)} />
    <Meter label="Peak" value={fitPeak} max={maxTravel} />
  {/if}
  <p class="sw-diag {fitDiagnosis.tone}">{fitDiagnosis.text}</p>

  {#if hasCatalog}
    <div class="sw-pcb-box">
      <div class="row between wrap gap">
        <div class="row" style="gap: 6px">
          <strong class="small">PCB / sensor depth</strong>
          <HelpTip term="PCB thickness & magnetic flux"
            text="Hall-effect sensors sit on the underside of the PCB. A thicker PCB (e.g. 2.0 mm) or deeper switch mount puts the magnet farther from the sensor, weakening measured Gauss by ~15–20%; a thinner flex-cut 1.2 mm PCB boosts flux by ~20–24%."
            tip="Switch datasheets quote Gauss at 1.6 mm. Adjust this depth—or use Auto-detect from a live key press—so Kaekey maps switches like Six Realms accurately between #5 KOM and #2 Jade Pro." />
        </div>
        <div class="row" style="gap: 6px">
          <span class="badge" class:ok={!pcbNonDefault} class:exp={pcbNonDefault}>
            {app.pcbThicknessMm.toFixed(2)} mm · {pcbScalePct === 0 ? "0%" : pcbScalePct > 0 ? `+${pcbScalePct}%` : `${pcbScalePct}%`} flux
          </span>
          <button type="button" class="btn small ghost" onclick={() => (pcbProbeOpen = !pcbProbeOpen)}>
            {pcbProbeOpen ? "Hide probe" : "Detect depth"}
          </button>
        </div>
      </div>

      <div class="sw-pcb-controls">
        <div class="sw-pcb-presets">
          {#each PCB_THICKNESS_PRESETS as p (p.mm)}
            <button type="button" class="sw-fchip"
              class:active={Math.abs(app.pcbThicknessMm - p.mm) < 0.01}
              title={p.hint}
              onclick={() => app.setPcbThicknessMm(p.mm)}>
              {p.mm.toFixed(1)} mm
            </button>
          {/each}
        </div>
        <input
          class="sw-pcb-slider"
          type="range"
          min={MIN_PCB_MM}
          max={MAX_PCB_MM}
          step="0.05"
          aria-label="Effective PCB thickness in millimetres"
          value={app.pcbThicknessMm}
          oninput={(e) => app.setPcbThicknessMm(Number((e.currentTarget as HTMLInputElement).value))}
        />
      </div>

      {#if pcbProbeOpen}
        <div class="sw-pcb-probe">
          <div class="row between wrap gap">
            <label class="row small" style="gap: 6px; min-width: 0">
              <span class="muted">Physical switch on {fitKeyId ? app.keyName(fitKeyId) : "key"}:</span>
              <select class="input sw-probe-select" aria-label="Physical switch installed on inspected key" bind:value={pcbRefSwitchId}>
                <option value="">Assigned ({fitSwitch?.name ?? "None"})</option>
                {#each pcbProbeCandidates as sw (sw.id)}
                  <option value={sw.id}>{sw.name} ({sw.bottomFluxGs} Gs)</option>
                {/each}
              </select>
            </label>
          </div>

          {#if pcbEstimate}
            <p class="sw-diag {pcbEstimate.status === 'ok' ? 'ok' : pcbEstimate.status === 'need-press' ? 'muted' : 'warn'}">
              {pcbEstimate.message}
            </p>
            <div class="row gap wrap">
              {#if pcbEstimate.status === "ok" && pcbEstimate.estimatedPcbMm != null}
                <button type="button" class="btn small primary"
                  disabled={Math.abs(app.pcbThicknessMm - pcbEstimate.estimatedPcbMm) < 0.01}
                  onclick={() => {
                    app.setPcbThicknessMm(pcbEstimate.estimatedPcbMm!);
                    toast(`Set board PCB depth to ${pcbEstimate.estimatedPcbMm!.toFixed(2)} mm`, "ok", 2200);
                  }}>
                  Apply {pcbEstimate.estimatedPcbMm.toFixed(2)} mm
                </button>
              {:else if pcbEstimate.status === "saturated" && fitKeyId && highestFluxPreset && fitPresetId !== highestFluxPreset.nativePresetId}
                <button type="button" class="btn small" disabled={applyingId !== null} onclick={testHeadroomOnHighestFlux}>
                  Test on #{highestFluxPreset.nativePresetId} {highestFluxPreset.name.replace("Gateron Magnetic ", "")} ({highestFluxPreset.bottomFluxGs} Gs)
                </button>
              {/if}
              <button type="button" class="btn small ghost" onclick={() => (fitPeak = 0)}>Re-measure press</button>
            </div>
          {:else}
            <p class="muted small" style="margin: 0">Select or press a key to measure its bottom-out peak.</p>
          {/if}
        </div>
      {/if}
    </div>
  {/if}
</Card>

<style>
  .sw-diag {
    margin: 0;
    font-size: 13px;
    padding: 8px 10px;
    border-radius: 8px;
    background: var(--panel-2);
    border: 1px solid var(--line);
    color: var(--muted);
  }
  .sw-diag.ok {
    border-color: color-mix(in oklab, var(--ok) 45%, transparent);
    color: var(--ok);
  }
  .sw-diag.warn {
    border-color: color-mix(in oklab, var(--warn) 50%, transparent);
    color: var(--warn);
  }
  .sw-pcb-box {
    display: grid;
    gap: 8px;
    margin-top: 2px;
    padding-top: 10px;
    border-top: 1px solid var(--line);
  }
  .sw-pcb-controls {
    display: flex;
    align-items: center;
    flex-wrap: wrap;
    gap: 10px;
  }
  .sw-pcb-presets {
    display: inline-flex;
    gap: 5px;
    flex: none;
  }
  .sw-pcb-slider {
    flex: 1 1 130px;
    min-width: 110px;
    accent-color: var(--accent);
    cursor: pointer;
  }
  .sw-pcb-probe {
    display: grid;
    gap: 8px;
    padding: 10px;
    border-radius: 9px;
    border: 1px solid var(--line);
    background: var(--bg);
  }
  .sw-probe-select {
    max-width: 260px;
    padding: 4px 8px;
    font-size: 12.5px;
  }
  .sw-fchip {
    display: inline-flex;
    align-items: center;
    gap: 6px;
    padding: 4px 10px;
    border-radius: 8px;
    border: 1px solid var(--line);
    background: var(--panel);
    color: var(--text);
    font-size: 12.5px;
    cursor: pointer;
    transition: border-color .14s, background .14s, opacity .14s;
  }
  .sw-fchip:hover {
    border-color: var(--accent);
  }
  .sw-fchip.active {
    border-color: var(--accent);
    background: var(--accent-soft);
    font-weight: 600;
  }
</style>
