<script lang="ts">
  import SwitchIcon from "../SwitchIcon.svelte";
  import { app } from "../../lib/state.svelte";
  import {
    SOUND_LABELS,
    STANDARD_PCB_MM,
    matchFirmwarePreset,
    presetAccentColor,
    type CatalogSwitch,
  } from "../../lib/switch-catalog-core";
  import { plural } from "../../lib/util";

  interface Props {
    sw: CatalogSwitch;
    nativePresets: readonly CatalogSwitch[];
    hasCatalog: boolean;
    boardId: string | undefined;
    isActive: boolean;
    selectedCount: number;
    applyingId: string | null;
    onApplySelected: (sw: CatalogSwitch) => void;
    onApplyAll: (sw: CatalogSwitch) => void;
    onRemoveCustom: (e: Event, sw: CatalogSwitch) => void;
  }

  let {
    sw,
    nativePresets,
    hasCatalog,
    boardId,
    isActive,
    selectedCount,
    applyingId,
    onApplySelected,
    onApplyAll,
    onRemoveCustom,
  }: Props = $props();

  const pcbNonDefault = $derived(Math.abs(app.pcbThicknessMm - STANDARD_PCB_MM) > 0.005);
  const match = $derived(matchFirmwarePreset(sw, sw.nativePresetId, app.pcbThicknessMm, nativePresets));
  const isStockForBoard = $derived(Boolean(boardId && sw.stockFor?.includes(boardId)));
</script>

<div class="sw-card" class:active={isActive} class:stock-card={isStockForBoard}>
  <div class="sw-card-head">
    <div class="row gap" style="min-width: 0">
      <SwitchIcon stem={sw.color} housing={sw.housingColor} translucent={sw.translucent} boxStem={sw.boxStem} stemShape={sw.stemShape} housingShape={sw.housingShape} size={38} />
      <div class="grow" style="min-width: 0">
        <div class="sw-name" title={sw.name}>{sw.name}</div>
        <div class="muted small">{sw.brand}{#if sw.forceRange} · {sw.forceRange}{/if}</div>
      </div>
    </div>
    <div class="row" style="gap: 4px; flex: none">
      {#if isStockForBoard}
        <span class="badge ok" title="Ships as a stock switch on {app.def?.name}">Stock</span>
      {/if}
      {#if sw.origin === "native"}
        <span class="badge ok">Native #{sw.nativePresetId}</span>
      {:else if sw.origin === "custom"}
        <span class="badge exp">Custom</span>
        <button type="button" class="btn small ghost" style="padding: 2px 6px" title="Delete custom switch"
          onclick={(e) => onRemoveCustom(e, sw)}>×</button>
      {:else if !isStockForBoard}
        <span class="badge off">3rd Party</span>
      {/if}
    </div>
  </div>

  <div class="sw-specs">
    {#if sw.travelMm > 0}<span class="sw-pill">{sw.travelMm.toFixed(2)} mm</span>{/if}
    {#if sw.bottomFluxGs > 0}
      <span class="sw-pill" title={pcbNonDefault && sw.origin !== "native"
        ? `Nominal ${sw.initFluxGs}→${sw.bottomFluxGs} Gs (1.6 mm PCB) · Effective ~${match.effectiveInitFluxGs}→${match.effectiveBottomFluxGs} Gs at ${app.pcbThicknessMm.toFixed(2)} mm PCB`
        : undefined}>
        {sw.initFluxGs}→{sw.bottomFluxGs} Gs{#if pcbNonDefault && sw.origin !== "native"} · ~{match.effectiveBottomFluxGs}{/if}
      </span>
    {/if}
    <span class="sw-pill">{SOUND_LABELS[sw.sound].split(" / ")[0]}</span>
    {#if hasCatalog}
      <span class="sw-pill" class:warn-pill={sw.polarity === "S-down"}>{sw.polarity}</span>
    {/if}
  </div>

  {#if sw.notes}
    <p class="sw-notes">{sw.notes}</p>
  {/if}

  {#if hasCatalog}
    <div class="sw-funnel">
      <span class="sw-dot" style:background={presetAccentColor(match.presetId, nativePresets)}></span>
      <span class="grow small">
        {#if match.quality === "native"}
          Direct flash LUT <strong>#{match.presetId}</strong>
        {:else}
          Maps to <strong>#{match.presetId} {match.presetName.replace("Gateron Magnetic ", "")}</strong>
        {/if}
      </span>
      {#if match.quality !== "native"}
        <span class="badge" class:ok={match.quality === "close"} class:todo={match.quality === "approx"}>
          {match.score}%
        </span>
      {/if}
    </div>

    {#if match.deadzoneHint}
      <p class="sw-hint">{match.deadzoneHint}</p>
    {/if}
  {/if}

  <div class="row between gap sw-actions">
    <button type="button" class="btn small" class:primary={selectedCount > 0}
      disabled={!selectedCount || applyingId !== null} onclick={() => onApplySelected(sw)}>
      {#if applyingId === sw.id}
        Applying…
      {:else}
        {selectedCount ? `Apply to ${plural(selectedCount, "key")}` : "Select keys"}
      {/if}
    </button>
    <button type="button" class="btn small ghost" disabled={applyingId !== null} onclick={() => onApplyAll(sw)}>
      {applyingId === sw.id ? "Applying…" : "All keys"}
    </button>
  </div>
</div>

<style>
  .sw-dot {
    width: 10px;
    height: 10px;
    border-radius: 50%;
    flex: none;
    display: inline-block;
  }
  .sw-card {
    display: flex;
    flex-direction: column;
    gap: 10px;
    padding: 14px;
    border-radius: 12px;
    border: 1px solid var(--line);
    background: var(--panel-2);
    transition: border-color .15s, box-shadow .15s;
  }
  .sw-card.stock-card {
    border-color: color-mix(in oklab, var(--ok) 45%, var(--line));
  }
  .sw-card:hover {
    border-color: color-mix(in oklab, var(--accent) 60%, var(--line));
  }
  .sw-card.active {
    border-color: var(--accent);
    box-shadow: inset 0 0 0 1px var(--accent);
  }
  .sw-card-head {
    display: flex;
    align-items: flex-start;
    justify-content: space-between;
    gap: 8px;
  }
  .sw-name {
    font-weight: 650;
    font-size: 14.5px;
    line-height: 1.25;
  }
  .sw-specs {
    display: flex;
    flex-wrap: wrap;
    gap: 5px;
  }
  .sw-pill {
    font-size: 11.5px;
    padding: 2px 7px;
    border-radius: 6px;
    background: var(--bg);
    border: 1px solid var(--line);
    color: var(--muted);
    font-variant-numeric: tabular-nums;
  }
  .sw-pill.warn-pill {
    border-color: var(--err);
    color: var(--err);
  }
  .sw-notes {
    margin: 0;
    font-size: 12.5px;
    color: var(--muted);
    line-height: 1.4;
  }
  .sw-funnel {
    display: flex;
    align-items: center;
    gap: 7px;
    padding: 6px 8px;
    border-radius: 8px;
    background: var(--panel);
    border: 1px solid var(--line);
    margin-top: auto;
  }
  .sw-hint {
    margin: 0;
    font-size: 11.5px;
    color: var(--warn);
    line-height: 1.35;
  }
  .sw-actions {
    padding-top: 2px;
  }
</style>
