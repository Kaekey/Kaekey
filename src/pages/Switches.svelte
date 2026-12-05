<script lang="ts">
  import { untrack } from "svelte";
  import Card from "../components/Card.svelte";
  import EmptyState from "../components/EmptyState.svelte";
  import Meter from "../components/Meter.svelte";
  import SelectionHint from "../components/SelectionHint.svelte";
  import { app } from "../lib/state.svelte";
  import {
    FLUX_TIER_LABELS,
    NATIVE_SWITCH_PRESETS,
    SOUND_LABELS,
    SWITCH_PRESET_COLORS,
    fluxTierOf,
    matchFirmwarePreset,
    type CatalogSwitch,
    type FluxTier,
    type MagnetPolarity,
    type SoundProfile,
  } from "../lib/switch-catalog";
  import { toast } from "../lib/toasts.svelte";
  import { fmt, plural } from "../lib/util";

  type OriginFilter = "all" | "native" | "third-party" | "custom";
  type SortBy = "recommended" | "name" | "flux-asc" | "flux-desc" | "travel-asc";

  const CUSTOM_SWATCHES = ["#3ddc97", "#22d3ee", "#8b6cff", "#f43f5e", "#fb923c", "#facc15", "#e2e8f0"];

  const switchTypes = $derived(app.driver?.switchTypes ?? []);
  const supported = $derived(switchTypes.length > 0);
  const selected = $derived([...app.selection]);
  const allKeyIds = $derived(app.driver?.keyIds ?? []);
  const maxTravel = $derived(app.def?.travel.max ?? 3.3);

  // Filters & sorting
  let originFilter = $state<OriginFilter>("all");
  let search = $state("");
  let brandFilter = $state("all");
  let soundFilter = $state<SoundProfile | "all">("all");
  let fluxFilter = $state<FluxTier | "all">("all");
  let sortBy = $state<SortBy>("recommended");

  // Custom switch modal/panel state
  let addingCustom = $state(false);
  let customName = $state("");
  let customBrand = $state("");
  let customTravel = $state(3.5);
  let customInitFlux = $state(110);
  let customBottomFlux = $state(680);
  let customForce = $state("");
  let customSound = $state<SoundProfile>("thocky");
  let customPolarity = $state<MagnetPolarity>("N-down");
  let customColor = $state("#8b6cff");
  let customNotes = $state("");

  const customMatch = $derived(matchFirmwarePreset({
    travelMm: Number(customTravel) || 3.5,
    initFluxGs: Number(customInitFlux) || 100,
    bottomFluxGs: Number(customBottomFlux) || 650,
    polarity: customPolarity,
  }));

  // Live hardware fit-check for the first selected key (or most recently pressed key)
  let fitKeyId = $state<string | null>(null);
  let fitPeak = $state(0);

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
      return {
        tone: "warn",
        text: `Peaked short at ${fmt(fitPeak)} / ${fmt(maxTravel)} mm — bottom flux may be weaker than Preset #${fitPresetId}. Try TTC Magneto (#5) or TTC Uranus (#4).`,
      };
    }
    return { tone: "ok", text: `Good range (${fmt(fitPeak)} / ${fmt(maxTravel)} mm) on Preset #${fitPresetId}.` };
  });

  // Currently selected keys' assigned switch IDs
  const selectedSwitchIds = $derived(
    new Set(selected.map((id) => app.switchForKey(id)?.id).filter((v): v is string => !!v)),
  );
  const activeSwitchId = $derived(selectedSwitchIds.size === 1 ? [...selectedSwitchIds][0] : null);

  // Board-wide summary for the legend
  const boardSummary = $derived.by(() => {
    if (!app.settings) return [];
    const byId = new Map<string, { sw: CatalogSwitch; presetId: number; keys: string[] }>();
    for (const keyId of allKeyIds) {
      const sw = app.switchForKey(keyId);
      const presetId = app.settings[keyId]?.switchType ?? 0;
      if (!sw) continue;
      const existing = byId.get(sw.id);
      if (existing) existing.keys.push(keyId);
      else byId.set(sw.id, { sw, presetId, keys: [keyId] });
    }
    return [...byId.values()].sort((a, b) => b.keys.length - a.keys.length);
  });

  const brands = $derived(
    [...new Set(app.allSwitches.map((s) => s.brand))].sort((a, b) => a.localeCompare(b)),
  );

  const hasActiveFilters = $derived(
    originFilter !== "all" || search.trim() !== "" || brandFilter !== "all" || soundFilter !== "all" || fluxFilter !== "all",
  );

  const filteredSwitches = $derived.by(() => {
    const q = search.trim().toLowerCase();
    const list = app.allSwitches.filter((sw) => {
      if (originFilter !== "all" && sw.origin !== originFilter) return false;
      if (brandFilter !== "all" && sw.brand !== brandFilter) return false;
      if (soundFilter !== "all" && sw.sound !== soundFilter) return false;
      if (fluxFilter !== "all" && fluxTierOf(sw.bottomFluxGs) !== fluxFilter) return false;
      if (q) {
        const hay = `${sw.name} ${sw.brand} ${sw.sound} ${sw.notes ?? ""}`.toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    });

    const originRank = (o: CatalogSwitch["origin"]) => (o === "native" ? 0 : o === "custom" ? 1 : 2);
    return [...list].sort((a, b) => {
      switch (sortBy) {
        case "name": return a.name.localeCompare(b.name);
        case "flux-asc": return a.bottomFluxGs - b.bottomFluxGs;
        case "flux-desc": return b.bottomFluxGs - a.bottomFluxGs;
        case "travel-asc": return a.travelMm - b.travelMm;
        default: {
          const r = originRank(a.origin) - originRank(b.origin);
          if (r !== 0) return r;
          if (a.nativePresetId != null && b.nativePresetId != null) return a.nativePresetId - b.nativePresetId;
          return a.name.localeCompare(b.name);
        }
      }
    });
  });

  function resetFilters() {
    originFilter = "all";
    search = "";
    brandFilter = "all";
    soundFilter = "all";
    fluxFilter = "all";
  }

  function selectKeys(ids: string[]) {
    app.selection.clear();
    for (const id of ids) app.selection.add(id);
  }

  let applyingId = $state<string | null>(null);

  async function applyToSelected(sw: CatalogSwitch) {
    if (applyingId) return;
    if (!selected.length) {
      toast("Select one or more keys on the keyboard first, or click “All keys”", "info");
      return;
    }
    applyingId = sw.id;
    try {
      await app.assignCatalogSwitch(selected, sw);
      fitPeak = 0;
    } finally {
      applyingId = null;
    }
  }

  async function applyToAll(sw: CatalogSwitch) {
    if (applyingId || !allKeyIds.length) return;
    applyingId = sw.id;
    try {
      await app.assignCatalogSwitch(allKeyIds, sw);
      fitPeak = 0;
    } finally {
      applyingId = null;
    }
  }

  async function saveCustomSwitch(applyNow: boolean) {
    const name = customName.trim();
    if (!name) {
      toast("Enter a name for your custom switch", "info");
      return;
    }
    const created = app.addCustomSwitch({
      name,
      brand: customBrand.trim() || "Custom",
      color: customColor,
      travelMm: Math.max(2.0, Math.min(4.5, Number(customTravel) || 3.5)),
      initFluxGs: Math.max(20, Math.min(400, Math.round(Number(customInitFlux) || 100))),
      bottomFluxGs: Math.max(200, Math.min(1500, Math.round(Number(customBottomFlux) || 650))),
      forceRange: customForce.trim() || undefined,
      sound: customSound,
      polarity: customPolarity,
      notes: customNotes.trim() || undefined,
    });
    toast(`Added "${created.name}" → recommended Preset #${customMatch.presetId}`, "ok", 2400);
    addingCustom = false;
    customName = "";
    customBrand = "";
    customForce = "";
    customNotes = "";
    if (applyNow && selected.length) {
      applyingId = created.id;
      try {
        await app.assignCatalogSwitch(selected, created);
        fitPeak = 0;
      } finally {
        applyingId = null;
      }
    }
  }

  function removeCustom(e: Event, sw: CatalogSwitch) {
    e.stopPropagation();
    app.deleteCustomSwitch(sw.id);
    toast(`Removed "${sw.name}"`, "ok", 1600);
  }
</script>

<div class="page">
  {#if !supported}
    <EmptyState icon="switch" title="Switch profiles aren't supported on this keyboard"
      text="Your connected keyboard uses a single fixed Hall-effect calibration table and does not expose selectable per-key switch profiles." />
  {:else}
    <SelectionHint what="the installed magnetic switch" />

    <div class="grid two">
      <Card title="Installed on board"
        desc="The keyboard flash stores 6 native LUT curves (#0–#5). Third-party and custom switches automatically map to their closest calibration curve.">
        {#if boardSummary.length}
          <div class="sw-legend">
            {#each boardSummary as item (item.sw.id)}
              <button type="button" class="sw-legend-chip" onclick={() => selectKeys(item.keys)}
                title="Click to select all {item.keys.length} keys using {item.sw.name}">
                <span class="sw-dot" style:background={item.sw.color}></span>
                <span class="sw-legend-name">{item.sw.name}</span>
                <span class="muted small">#{item.presetId} · {item.keys.length}</span>
              </button>
            {/each}
          </div>
        {:else}
          <p class="muted">Reading switch assignments…</p>
        {/if}
        <p class="note"><strong>Polarity note:</strong> RY5088 boards require <strong>N-pole down</strong> magnets. S-pole down switches will read inverted regardless of preset.</p>
      </Card>

      <Card title="Live calibration fit-check"
        desc="Press a key all the way down to verify your chosen preset tracks its full physical stroke cleanly.">
        {#snippet actions()}
          <button class="btn small ghost" onclick={() => (fitPeak = 0)}>Reset peak</button>
        {/snippet}
        {#if fitKeyId}
          <div class="row between wrap small">
            <span>
              Inspecting <strong>{app.keyName(fitKeyId)}</strong>
              {#if fitSwitch}
                · <span class="sw-dot inline" style:background={fitSwitch.color}></span> {fitSwitch.name}
              {/if}
            </span>
            <span class="muted">Preset #{fitPresetId} · Peak {fmt(fitPeak)} mm</span>
          </div>
          <Meter label="Live" value={fitCurrent} max={maxTravel} mark={app.settings?.[fitKeyId]?.actuation} on={fitCurrent >= (app.settings?.[fitKeyId]?.actuation ?? maxTravel)} />
          <Meter label="Peak" value={fitPeak} max={maxTravel} />
        {/if}
        <p class="sw-diag {fitDiagnosis.tone}">{fitDiagnosis.text}</p>
      </Card>
    </div>

    <Card title="Switch selector"
      desc="Pick the physical switch installed on your selected keys. Third-party switches are funneled to the nearest factory firmware calibration curve.">
      {#snippet actions()}
        <span class="muted small">
          {selected.length ? `${plural(selected.length, "key")} selected` : "No keys selected"}
        </span>
      {/snippet}

      <!-- Category pills -->
      <div class="row between wrap gap">
        <div class="segmented wrap" role="tablist" aria-label="Switch category">
          <button class:active={originFilter === "all"} role="tab" aria-selected={originFilter === "all"}
            onclick={() => (originFilter = "all")}>All ({app.allSwitches.length})</button>
          <button class:active={originFilter === "native"} role="tab" aria-selected={originFilter === "native"}
            onclick={() => (originFilter = "native")}>Native Profiles ({NATIVE_SWITCH_PRESETS.length})</button>
          <button class:active={originFilter === "third-party"} role="tab" aria-selected={originFilter === "third-party"}
            onclick={() => (originFilter = "third-party")}>3rd Party Switches</button>
          <button class:active={originFilter === "custom"} role="tab" aria-selected={originFilter === "custom"}
            onclick={() => (originFilter = "custom")}>Custom ({app.customSwitches.length})</button>
        </div>

        {#if hasActiveFilters}
          <button class="btn small ghost" onclick={resetFilters}>Reset filters</button>
        {/if}
      </div>

      <!-- Search, Filters & Sort bar -->
      <div class="sw-toolbar">
        <input class="input sw-search" type="search" placeholder="Search switch, brand, feel…"
          aria-label="Search switches" bind:value={search} />
        <select class="input" aria-label="Filter by brand" bind:value={brandFilter}>
          <option value="all">All brands</option>
          {#each brands as b}<option value={b}>{b}</option>{/each}
        </select>
        <select class="input" aria-label="Filter by sound profile" bind:value={soundFilter}>
          <option value="all">All sound profiles</option>
          {#each Object.entries(SOUND_LABELS) as [k, lbl]}<option value={k}>{lbl}</option>{/each}
        </select>
        <select class="input" aria-label="Filter by magnetic flux" bind:value={fluxFilter}>
          <option value="all">All magnetic flux</option>
          {#each Object.entries(FLUX_TIER_LABELS) as [k, lbl]}<option value={k}>{lbl}</option>{/each}
        </select>
        <select class="input" aria-label="Sort switches" bind:value={sortBy}>
          <option value="recommended">Sort: Native first</option>
          <option value="name">Sort: Name (A–Z)</option>
          <option value="flux-desc">Sort: Flux (High → Low)</option>
          <option value="flux-asc">Sort: Flux (Low → High)</option>
          <option value="travel-asc">Sort: Travel (Short → Long)</option>
        </select>
      </div>

      <!-- Custom Switch Builder Form (shown when "+" card is opened) -->
      {#if addingCustom}
        <div class="sw-custom-form">
          <div class="row between wrap">
            <div>
              <strong>Add custom switch specifications</strong>
              <p class="note">Enter your switch's datasheet values and Viber will recommend the best-matching firmware preset.</p>
            </div>
            <button type="button" class="btn small ghost" onclick={() => (addingCustom = false)}>Cancel</button>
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

          <div class="row between wrap gap">
            <div class="row gap">
              <span class="muted small">Accent colour</span>
              <div class="swatches">
                {#each CUSTOM_SWATCHES as sw}
                  <button type="button" class="swatch" class:active-swatch={customColor === sw}
                    style:background={sw} aria-label="Pick colour {sw}" onclick={() => (customColor = sw)}></button>
                {/each}
              </div>
            </div>
            <input class="input grow" type="text" placeholder="Optional notes (housing, lube, spring)…" bind:value={customNotes} />
          </div>

          <!-- Live preset match preview -->
          <div class="sw-match-preview">
            <div class="row between wrap gap">
              <div class="row gap">
                <span class="sw-dot" style:background={SWITCH_PRESET_COLORS[customMatch.presetId]}></span>
                <span>
                  Recommended firmware preset:
                  <strong>#{customMatch.presetId} · {customMatch.presetName}</strong>
                </span>
              </div>
              <span class="badge" class:ok={customMatch.quality !== "approx"} class:todo={customMatch.quality === "approx"}>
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
            <button type="button" class="btn" onclick={() => saveCustomSwitch(false)}>Save switch</button>
            <button type="button" class="btn primary" disabled={!selected.length} onclick={() => saveCustomSwitch(true)}>
              Save &amp; apply to {selected.length ? plural(selected.length, "key") : "selected"}
            </button>
          </div>
        </div>
      {/if}

      <!-- Switch Cards Grid -->
      <div class="sw-grid">
        {#each filteredSwitches as sw (sw.id)}
          {@const match = matchFirmwarePreset(sw, sw.nativePresetId)}
          {@const isActive = activeSwitchId === sw.id}
          <div class="sw-card" class:active={isActive}>
            <div class="sw-card-head">
              <div class="row gap" style="min-width: 0">
                <span class="sw-stem" style:--sw-col={sw.color} aria-hidden="true"></span>
                <div class="grow" style="min-width: 0">
                  <div class="sw-name" title={sw.name}>{sw.name}</div>
                  <div class="muted small">{sw.brand}{#if sw.forceRange} · {sw.forceRange}{/if}</div>
                </div>
              </div>
              <div class="row" style="gap: 4px">
                {#if sw.origin === "native"}
                  <span class="badge ok">Native #{sw.nativePresetId}</span>
                {:else if sw.origin === "custom"}
                  <span class="badge exp">Custom</span>
                  <button type="button" class="btn small ghost" style="padding: 2px 6px" title="Delete custom switch"
                    onclick={(e) => removeCustom(e, sw)}>×</button>
                {:else}
                  <span class="badge off">3rd Party</span>
                {/if}
              </div>
            </div>

            <div class="sw-specs">
              <span class="sw-pill">{sw.travelMm.toFixed(2)} mm</span>
              <span class="sw-pill">{sw.initFluxGs}→{sw.bottomFluxGs} Gs</span>
              <span class="sw-pill">{SOUND_LABELS[sw.sound].split(" / ")[0]}</span>
              <span class="sw-pill" class:warn-pill={sw.polarity === "S-down"}>{sw.polarity}</span>
            </div>

            {#if sw.notes}
              <p class="sw-notes">{sw.notes}</p>
            {/if}

            <div class="sw-funnel">
              <span class="sw-dot" style:background={SWITCH_PRESET_COLORS[match.presetId]}></span>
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

            <div class="row between gap sw-actions">
              <button type="button" class="btn small" class:primary={selected.length > 0}
                disabled={!selected.length || applyingId !== null} onclick={() => applyToSelected(sw)}>
                {#if applyingId === sw.id}
                  Applying…
                {:else}
                  {selected.length ? `Apply to ${plural(selected.length, "key")}` : "Select keys"}
                {/if}
              </button>
              <button type="button" class="btn small ghost" disabled={applyingId !== null} onclick={() => applyToAll(sw)}>
                {applyingId === sw.id ? "Applying…" : "All keys"}
              </button>
            </div>
          </div>
        {/each}

        <!-- Dotted "+" Custom Switch Card -->
        <button type="button" class="sw-add-card" onclick={() => (addingCustom = true)}>
          <span class="sw-add-plus" aria-hidden="true">+</span>
          <strong>Can't find your switch?</strong>
          <span class="muted small">Add your specs here to auto-match the best firmware calibration preset</span>
        </button>
      </div>
    </Card>
  {/if}
</div>

<style>
  .sw-legend {
    display: flex;
    flex-wrap: wrap;
    gap: 8px;
  }
  .sw-legend-chip {
    display: inline-flex;
    align-items: center;
    gap: 7px;
    padding: 6px 10px;
    border-radius: 9px;
    border: 1px solid var(--line);
    background: var(--panel-2);
    cursor: pointer;
    font-size: 13px;
    transition: border-color .15s;
  }
  .sw-legend-chip:hover {
    border-color: var(--accent);
  }
  .sw-legend-name {
    font-weight: 600;
  }
  .sw-dot {
    width: 10px;
    height: 10px;
    border-radius: 50%;
    flex: none;
    display: inline-block;
  }
  .sw-dot.inline {
    vertical-align: middle;
    margin-right: 3px;
  }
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
  .sw-toolbar {
    display: grid;
    gap: 8px;
    grid-template-columns: minmax(180px, 1.4fr) repeat(auto-fit, minmax(145px, 1fr));
  }
  .sw-search {
    min-width: 0;
  }
  .sw-custom-form {
    display: grid;
    gap: 12px;
    padding: 16px;
    border-radius: 12px;
    border: 1px dashed var(--accent);
    background: color-mix(in oklab, var(--accent) 6%, var(--bg));
  }
  .sw-match-preview {
    display: grid;
    gap: 6px;
    padding: 10px 12px;
    border-radius: 9px;
    border: 1px solid var(--line);
    background: var(--panel);
  }
  .active-swatch {
    border-color: #fff;
    box-shadow: 0 0 0 2px var(--accent);
  }
  .sw-grid {
    display: grid;
    gap: 12px;
    grid-template-columns: repeat(auto-fill, minmax(265px, 1fr));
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
  .sw-stem {
    width: 28px;
    height: 28px;
    border-radius: 8px;
    flex: none;
    background: color-mix(in oklab, var(--sw-col) 24%, var(--bg));
    border: 2px solid var(--sw-col);
    position: relative;
  }
  .sw-stem::after {
    content: "+";
    position: absolute;
    inset: 0;
    display: grid;
    place-items: center;
    font-size: 16px;
    font-weight: 800;
    color: var(--sw-col);
    line-height: 1;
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
  .sw-add-card {
    display: flex;
    flex-direction: column;
    align-items: center;
    justify-content: center;
    text-align: center;
    gap: 8px;
    min-height: 190px;
    padding: 20px;
    border-radius: 12px;
    border: 2px dashed var(--line);
    background: color-mix(in oklab, var(--panel-2) 45%, transparent);
    cursor: pointer;
    transition: border-color .15s, background .15s, transform .12s;
  }
  .sw-add-card:hover {
    border-color: var(--accent);
    background: var(--accent-soft);
    transform: translateY(-1px);
  }
  .sw-add-plus {
    width: 42px;
    height: 42px;
    border-radius: 50%;
    display: grid;
    place-items: center;
    font-size: 26px;
    font-weight: 500;
    line-height: 1;
    color: var(--accent);
    border: 1.5px dashed var(--accent);
    background: var(--bg);
  }
</style>
