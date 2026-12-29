<script lang="ts">
  import SwitchIcon from "../SwitchIcon.svelte";
  import { app } from "../../lib/state.svelte";
  import {
    SOUND_LABELS,
    STANDARD_PCB_MM,
    matchFirmwarePreset,
    presetAccentColor,
    type CatalogSwitch,
    type MagnetPolarity,
    type SoundProfile,
  } from "../../lib/switch-catalog-core";
  import { toast } from "../../lib/toasts.svelte";
  import { fmt, plural } from "../../lib/util";

  const STEM_SWATCHES = ["#3ddc97", "#22d3ee", "#3b82f6", "#f43f5e", "#fb923c", "#facc15", "#f8fafc", "#1e293b"];
  const HOUSING_SWATCHES = ["#e2e8f0", "#efe7d6", "#1e293b", "#d1fae5", "#fce7f3", "#dbeafe", "#fef3c7", "#dc2626"];

  interface Props {
    nativePresets: readonly CatalogSwitch[];
    selectedCount: number;
    onCancel: () => void;
    onCreated: (sw: CatalogSwitch, applyNow: boolean) => Promise<void>;
  }

  let { nativePresets, selectedCount, onCancel, onCreated }: Props = $props();

  let customName = $state("");
  let customBrand = $state("");
  let customTravel = $state(3.5);
  let customInitFlux = $state(110);
  let customBottomFlux = $state(680);
  let customForce = $state("");
  let customSound = $state<SoundProfile>("creamy");
  let customPolarity = $state<MagnetPolarity>("N-down");
  let customColor = $state("#3b82f6");
  let customHousingColor = $state("#e2e8f0");
  let customTranslucent = $state(true);
  let customBoxStem = $state(true);
  let customNotes = $state("");

  const pcbNonDefault = $derived(Math.abs(app.pcbThicknessMm - STANDARD_PCB_MM) > 0.005);

  const customMatch = $derived(matchFirmwarePreset(
    {
      travelMm: Number(customTravel) || 3.5,
      initFluxGs: Number(customInitFlux) || 100,
      bottomFluxGs: Number(customBottomFlux) || 650,
      polarity: customPolarity,
    },
    undefined,
    app.pcbThicknessMm,
    nativePresets,
  ));

  async function save(applyNow: boolean) {
    const name = customName.trim();
    if (!name) {
      toast("Enter a name for your custom switch", "info");
      return;
    }
    const created = app.addCustomSwitch({
      name,
      brand: customBrand.trim() || "Custom",
      color: customColor,
      housingColor: customHousingColor,
      translucent: customTranslucent,
      boxStem: customBoxStem,
      travelMm: Math.max(2.0, Math.min(4.5, Number(customTravel) || 3.5)),
      initFluxGs: Math.max(20, Math.min(400, Math.round(Number(customInitFlux) || 100))),
      bottomFluxGs: Math.max(200, Math.min(1500, Math.round(Number(customBottomFlux) || 650))),
      forceRange: customForce.trim() || undefined,
      sound: customSound,
      polarity: customPolarity,
      notes: customNotes.trim() || undefined,
    });
    toast(`Added "${created.name}" → recommended Preset #${customMatch.presetId}`, "ok", 2400);
    customName = "";
    customBrand = "";
    customForce = "";
    customNotes = "";
    await onCreated(created, applyNow);
  }
</script>

<div class="sw-custom-form">
  <div class="row between wrap gap">
    <div class="row gap">
      <SwitchIcon stem={customColor} housing={customHousingColor} translucent={customTranslucent} boxStem={customBoxStem} size={46} />
      <div>
        <strong>Add custom switch specifications</strong>
        <p class="note">Enter your switch's datasheet values and Kaekey will recommend the best-matching firmware preset.</p>
      </div>
    </div>
    <button type="button" class="btn small ghost" onclick={onCancel}>Cancel</button>
  </div>

  <div class="fields">
    <label class="field">
      <span>Switch name *</span>
      <input class="input" type="text" placeholder="e.g. Duhuk Lumia HE" bind:value={customName} />
    </label>
    <label class="field">
      <span>Brand</span>
      <input class="input" type="text" placeholder="e.g. Duhuk" bind:value={customBrand} />
    </label>
    <label class="field">
      <span>Total travel (mm)</span>
      <input class="input" type="number" min="2.0" max="4.5" step="0.05" bind:value={customTravel} />
    </label>
    <label class="field">
      <span>Initial flux (Gs)</span>
      <input class="input" type="number" min="20" max="400" step="5" bind:value={customInitFlux} />
    </label>
    <label class="field">
      <span>Bottom-out flux (Gs)</span>
      <input class="input" type="number" min="200" max="1500" step="10" bind:value={customBottomFlux} />
    </label>
    <label class="field">
      <span>Force range (optional)</span>
      <input class="input" type="text" placeholder="e.g. 35–50 gf" bind:value={customForce} />
    </label>
    <label class="field">
      <span>Sound profile</span>
      <select class="input" bind:value={customSound}>
        {#each Object.entries(SOUND_LABELS) as [k, lbl]}<option value={k}>{lbl}</option>{/each}
      </select>
    </label>
    <label class="field">
      <span>Magnet polarity</span>
      <select class="input" bind:value={customPolarity}>
        <option value="N-down">N-pole down (Compatible)</option>
        <option value="S-down">S-pole down (Incompatible)</option>
      </select>
    </label>
  </div>

  <div class="sw-custom-visuals">
    <div class="row gap wrap">
      <span class="muted small sw-color-lbl">Stem</span>
      <div class="swatches">
        {#each STEM_SWATCHES as sw}
          <button type="button" class="swatch" class:active-swatch={customColor === sw}
            style:background={sw} aria-label="Pick stem colour {sw}" onclick={() => (customColor = sw)}></button>
        {/each}
        <input class="sw-color-input" type="color" aria-label="Custom stem colour" bind:value={customColor} />
      </div>
    </div>

    <div class="row gap wrap">
      <span class="muted small sw-color-lbl">Housing</span>
      <div class="swatches">
        {#each HOUSING_SWATCHES as sw}
          <button type="button" class="swatch" class:active-swatch={customHousingColor === sw}
            style:background={sw} aria-label="Pick housing colour {sw}" onclick={() => (customHousingColor = sw)}></button>
        {/each}
        <input class="sw-color-input" type="color" aria-label="Custom housing colour" bind:value={customHousingColor} />
      </div>
    </div>

    <div class="row gap wrap">
      <label class="row small" style="gap: 6px; cursor: pointer">
        <input type="checkbox" bind:checked={customTranslucent} />
        <span>Translucent housing</span>
      </label>
      <label class="row small" style="gap: 6px; cursor: pointer">
        <input type="checkbox" bind:checked={customBoxStem} />
        <span>Dustproof box stem</span>
      </label>
    </div>
  </div>

  <input class="input" type="text" placeholder="Optional notes (housing, lube, spring)…" bind:value={customNotes} />

  <!-- Live preset match preview -->
  <div class="sw-match-preview">
    <div class="row between wrap gap">
      <div class="row gap">
        <span class="sw-dot" style:background={presetAccentColor(customMatch.presetId, nativePresets)}></span>
        <span>
          Recommended firmware preset{pcbNonDefault ? ` (${fmt(app.pcbThicknessMm)} mm PCB)` : ""}:
          <strong>#{customMatch.presetId} {customMatch.presetName}</strong>
        </span>
      </div>
      <span class="sw-score" class:approx={customMatch.quality === "approx"}>
        {customMatch.score}% match ({customMatch.quality === "close" ? "Close" : "Approximate"})
      </span>
    </div>
    {#if customMatch.polarityWarning}
      <p class="note warn-text"><strong>Polarity warning:</strong> {customMatch.polarityWarning}</p>
    {/if}
    {#if customMatch.deadzoneHint}
      <p class="note">{customMatch.deadzoneHint}</p>
    {/if}
  </div>

  <div class="row gap wrap" style="justify-content: flex-end">
    <button type="button" class="btn" onclick={() => save(false)}>Save switch</button>
    <button type="button" class="btn primary" disabled={!selectedCount} onclick={() => save(true)}>
      Save &amp; apply to {selectedCount ? plural(selectedCount, "key") : "selected"}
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
  .sw-custom-form {
    display: grid;
    gap: 12px;
    padding: 14px 0;
    border-top: 1px solid var(--line);
    border-bottom: 1px solid var(--line);
  }
  .sw-custom-visuals {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: 12px 20px;
  }
  .sw-color-lbl {
    min-width: 50px;
    font-weight: 600;
  }
  .sw-color-input {
    width: 24px;
    height: 24px;
    padding: 0;
    border: 1px solid var(--line);
    border-radius: var(--radius-xs);
    background: transparent;
    cursor: pointer;
  }
  .sw-match-preview {
    display: grid;
    gap: 6px;
    padding-top: 10px;
    border-top: 1px solid color-mix(in oklab, var(--line) 70%, transparent);
  }
  .sw-score {
    font-size: 12px;
    font-weight: 600;
    font-variant-numeric: tabular-nums;
    color: var(--muted);
  }
  .sw-score.approx {
    color: var(--warn);
  }
  .active-swatch {
    border-color: #fff;
    box-shadow: 0 0 0 2px var(--accent);
  }
</style>
