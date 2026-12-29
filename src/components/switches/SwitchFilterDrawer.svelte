<script lang="ts">
  import type { SvelteSet } from "svelte/reactivity";
  import {
    FLUX_TIER_LABELS,
    FORCE_TIER_LABELS,
    SOUND_LABELS,
    TRAVEL_TIER_LABELS,
    presetAccentColor,
    type CatalogSwitch,
    type FluxTier,
    type ForceTier,
    type MagnetPolarity,
    type SoundProfile,
    type TravelTier,
  } from "../../lib/switch-catalog-core";

  export interface SwitchFacetCounts {
    brand: Map<string, number>;
    sound: Map<SoundProfile, number>;
    flux: Map<FluxTier, number>;
    travel: Map<TravelTier, number>;
    force: Map<ForceTier, number>;
    preset: Map<number, number>;
    polarity: Map<MagnetPolarity, number>;
  }

  interface Props {
    nativePresets: readonly CatalogSwitch[];
    brands: readonly string[];
    hasSPole: boolean;
    hasUnknownForce: boolean;
    facetCounts: SwitchFacetCounts;
    selectedBrands: SvelteSet<string>;
    selectedSounds: SvelteSet<SoundProfile>;
    selectedFlux: SvelteSet<FluxTier>;
    selectedTravel: SvelteSet<TravelTier>;
    selectedForce: SvelteSet<ForceTier>;
    selectedPresets: SvelteSet<number>;
    selectedPolarities: SvelteSet<MagnetPolarity>;
    activeFacetCount: number;
    onClearChips: () => void;
  }

  let {
    nativePresets,
    brands,
    hasSPole,
    hasUnknownForce,
    facetCounts,
    selectedBrands,
    selectedSounds,
    selectedFlux,
    selectedTravel,
    selectedForce,
    selectedPresets,
    selectedPolarities,
    activeFacetCount,
    onClearChips,
  }: Props = $props();

  function toggleInSet<T>(set: SvelteSet<T>, value: T) {
    if (set.has(value)) set.delete(value);
    else set.add(value);
  }
</script>

<div class="sw-filter-panel" role="region" aria-label="Switch characteristic filters">
  <div class="sw-filter-row">
    <span class="sw-filter-label">Sound</span>
    <div class="sw-chip-group">
      {#each Object.entries(SOUND_LABELS) as [key, label]}
        {@const k = key as SoundProfile}
        {@const count = facetCounts.sound.get(k) ?? 0}
        <button type="button" class="sw-fchip" class:active={selectedSounds.has(k)} class:zero={count === 0 && !selectedSounds.has(k)}
          aria-pressed={selectedSounds.has(k)} onclick={() => toggleInSet(selectedSounds, k)}>
          <span>{label}</span>
          <span class="sw-fchip-n">{count}</span>
        </button>
      {/each}
    </div>
  </div>

  <div class="sw-filter-row">
    <span class="sw-filter-label">Magnetic flux</span>
    <div class="sw-chip-group">
      {#each Object.entries(FLUX_TIER_LABELS) as [key, label]}
        {@const k = key as FluxTier}
        {@const count = facetCounts.flux.get(k) ?? 0}
        <button type="button" class="sw-fchip" class:active={selectedFlux.has(k)} class:zero={count === 0 && !selectedFlux.has(k)}
          aria-pressed={selectedFlux.has(k)} onclick={() => toggleInSet(selectedFlux, k)}>
          <span>{label}</span>
          <span class="sw-fchip-n">{count}</span>
        </button>
      {/each}
    </div>
  </div>

  <div class="sw-filter-row">
    <span class="sw-filter-label">Total travel</span>
    <div class="sw-chip-group">
      {#each Object.entries(TRAVEL_TIER_LABELS) as [key, label]}
        {@const k = key as TravelTier}
        {@const count = facetCounts.travel.get(k) ?? 0}
        <button type="button" class="sw-fchip" class:active={selectedTravel.has(k)} class:zero={count === 0 && !selectedTravel.has(k)}
          aria-pressed={selectedTravel.has(k)} onclick={() => toggleInSet(selectedTravel, k)}>
          <span>{label}</span>
          <span class="sw-fchip-n">{count}</span>
        </button>
      {/each}
    </div>
  </div>

  <div class="sw-filter-row">
    <span class="sw-filter-label">Spring force</span>
    <div class="sw-chip-group">
      {#each (["light", "medium", "heavy", ...(hasUnknownForce ? ["unknown"] : [])] as ForceTier[]) as k}
        {@const count = facetCounts.force.get(k) ?? 0}
        <button type="button" class="sw-fchip" class:active={selectedForce.has(k)} class:zero={count === 0 && !selectedForce.has(k)}
          aria-pressed={selectedForce.has(k)} onclick={() => toggleInSet(selectedForce, k)}>
          <span>{FORCE_TIER_LABELS[k]}</span>
          <span class="sw-fchip-n">{count}</span>
        </button>
      {/each}
    </div>
  </div>

  <div class="sw-filter-row">
    <span class="sw-filter-label">Firmware LUT</span>
    <div class="sw-chip-group">
      {#each nativePresets as preset (preset.id)}
        {@const pid = preset.nativePresetId!}
        {@const count = facetCounts.preset.get(pid) ?? 0}
        <button type="button" class="sw-fchip" class:active={selectedPresets.has(pid)} class:zero={count === 0 && !selectedPresets.has(pid)}
          aria-pressed={selectedPresets.has(pid)} onclick={() => toggleInSet(selectedPresets, pid)}>
          <span class="sw-dot small-dot" style:background={presetAccentColor(pid, nativePresets)}></span>
          <span>#{pid} {preset.name.replace("Gateron Magnetic ", "").replace(" Magnetic (Stock)", "")}</span>
          <span class="sw-fchip-n">{count}</span>
        </button>
      {/each}
    </div>
  </div>

  <div class="sw-filter-row">
    <span class="sw-filter-label">Brand ({brands.length})</span>
    <div class="sw-chip-group sw-brand-scroll">
      {#each brands as b (b)}
        {@const count = facetCounts.brand.get(b) ?? 0}
        <button type="button" class="sw-fchip" class:active={selectedBrands.has(b)} class:zero={count === 0 && !selectedBrands.has(b)}
          aria-pressed={selectedBrands.has(b)} onclick={() => toggleInSet(selectedBrands, b)}>
          <span>{b}</span>
          <span class="sw-fchip-n">{count}</span>
        </button>
      {/each}
    </div>
  </div>

  {#if hasSPole}
    <div class="sw-filter-row">
      <span class="sw-filter-label">Polarity</span>
      <div class="sw-chip-group">
        {#each (["N-down", "S-down"] as MagnetPolarity[]) as pol}
          {@const count = facetCounts.polarity.get(pol) ?? 0}
          <button type="button" class="sw-fchip" class:active={selectedPolarities.has(pol)}
            aria-pressed={selectedPolarities.has(pol)} onclick={() => toggleInSet(selectedPolarities, pol)}>
            <span>{pol}</span>
            <span class="sw-fchip-n">{count}</span>
          </button>
        {/each}
      </div>
    </div>
  {/if}

  <div class="sw-filter-foot">
    <span class="muted small">Combine multiple chips within a row (OR) or across rows (AND).</span>
    {#if activeFacetCount > 0}
      <button type="button" class="btn small ghost" onclick={onClearChips}>Clear filter chips</button>
    {/if}
  </div>
</div>

<style>
  .sw-dot {
    width: 8px;
    height: 8px;
    border-radius: 50%;
    flex: none;
    display: inline-block;
  }
  .sw-filter-panel {
    display: grid;
    gap: 10px;
    padding: 14px 16px;
    border-radius: 12px;
    border: 1px solid var(--line);
    background: var(--bg);
  }
  .sw-filter-row {
    display: grid;
    grid-template-columns: 108px minmax(0, 1fr);
    align-items: start;
    gap: 10px;
  }
  .sw-filter-label {
    font-size: 12px;
    font-weight: 650;
    text-transform: uppercase;
    letter-spacing: .04em;
    color: var(--muted);
    padding-top: 6px;
  }
  .sw-chip-group {
    display: flex;
    flex-wrap: wrap;
    gap: 6px;
  }
  .sw-brand-scroll {
    max-height: 118px;
    overflow-y: auto;
    padding-right: 4px;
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
  .sw-fchip.zero {
    opacity: .42;
  }
  .sw-fchip-n {
    font-size: 11px;
    color: var(--muted);
    font-variant-numeric: tabular-nums;
  }
  .sw-fchip.active .sw-fchip-n {
    color: var(--text);
  }
  .sw-filter-foot {
    display: flex;
    align-items: center;
    justify-content: space-between;
    flex-wrap: wrap;
    gap: 8px;
    padding-top: 8px;
    border-top: 1px solid var(--line);
  }
  @media (max-width: 720px) {
    .sw-filter-row {
      grid-template-columns: 1fr;
      gap: 5px;
    }
    .sw-filter-label {
      padding-top: 0;
    }
  }
</style>
