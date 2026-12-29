<script lang="ts">
  import { untrack } from "svelte";
  import { SvelteSet } from "svelte/reactivity";
  import Card from "../components/Card.svelte";
  import EmptyState from "../components/EmptyState.svelte";
  import HelpTip from "../components/HelpTip.svelte";
  import SelectionHint from "../components/SelectionHint.svelte";
  import SwitchIcon from "../components/SwitchIcon.svelte";
  import CustomSwitchBuilder from "../components/switches/CustomSwitchBuilder.svelte";
  import SwitchCalibrationCard from "../components/switches/SwitchCalibrationCard.svelte";
  import SwitchCard from "../components/switches/SwitchCard.svelte";
  import SwitchFilterDrawer, { type SwitchFacetCounts } from "../components/switches/SwitchFilterDrawer.svelte";
  import { app } from "../lib/state.svelte";
  import {
    FLUX_TIER_LABELS,
    FORCE_TIER_LABELS,
    GROUP_BY_LABELS,
    SOUND_LABELS,
    STANDARD_PCB_MM,
    TRAVEL_TIER_LABELS,
    filterSwitches,
    fluxTierOf,
    forceTierOf,
    groupSwitches,
    matchFirmwarePreset,
    presetAccentColor,
    sortSwitches,
    travelTierOf,
    type CatalogSwitch,
    type FluxTier,
    type ForceTier,
    type MagnetPolarity,
    type SoundProfile,
    type SwitchGroupBy,
    type SwitchSortBy,
    type TravelTier,
  } from "../lib/switch-catalog-core";
  import { toast } from "../lib/toasts.svelte";
  import { plural } from "../lib/util";

  type OriginFilter = "all" | "native" | "third-party" | "custom";

  const GROUP_STORAGE_KEY = "kaekey.switches.groupBy";
  const LEGACY_GROUP_STORAGE_KEY = "viber.switches.groupBy";
  const VALID_GROUP_KEYS = new Set<string>(Object.keys(GROUP_BY_LABELS));

  function readSavedGroupBy(): SwitchGroupBy {
    try {
      let saved = localStorage.getItem(GROUP_STORAGE_KEY);
      if (saved == null) {
        saved = localStorage.getItem(LEGACY_GROUP_STORAGE_KEY);
        if (saved != null) {
          localStorage.setItem(GROUP_STORAGE_KEY, saved);
          localStorage.removeItem(LEGACY_GROUP_STORAGE_KEY);
        }
      }
      if (saved && VALID_GROUP_KEYS.has(saved)) return saved as SwitchGroupBy;
    } catch { /* storage unavailable */ }
    return "origin";
  }

  const switchTypes = $derived(app.driver?.switchTypes ?? []);
  const nativePresets = $derived(app.nativeSwitchPresets);
  const supported = $derived(switchTypes.length > 0);
  const hasCatalog = $derived(app.driver?.switchCatalog ?? false);
  const boardId = $derived(app.def?.id);
  const selected = $derived([...app.selection]);
  const allKeyIds = $derived(app.driver?.keyIds ?? []);
  const maxTravel = $derived(app.def?.travel.max ?? 3.3);
  const pcbNonDefault = $derived(Math.abs(app.pcbThicknessMm - STANDARD_PCB_MM) > 0.005);

  // Category, search, multi-facet filters, sorting & physical grouping
  let originFilter = $state<OriginFilter>("all");
  let search = $state("");
  let groupBy = $state<SwitchGroupBy>(readSavedGroupBy());
  let sortBy = $state<SwitchSortBy>("recommended");
  let filtersOpen = $state(false);
  let addingCustom = $state(false);
  let peakResetSeq = $state(0);

  const selectedBrands = new SvelteSet<string>();
  const selectedSounds = new SvelteSet<SoundProfile>();
  const selectedFlux = new SvelteSet<FluxTier>();
  const selectedTravel = new SvelteSet<TravelTier>();
  const selectedForce = new SvelteSet<ForceTier>();
  const selectedPresets = new SvelteSet<number>();
  const selectedPolarities = new SvelteSet<MagnetPolarity>();
  const collapsedGroups = new SvelteSet<string>();

  $effect(() => {
    try { localStorage.setItem(GROUP_STORAGE_KEY, groupBy); } catch { /* ignore */ }
  });

  // Load the 3rd-party switch database chunk on demand when the Switches page opens.
  $effect(() => {
    if (hasCatalog && app.catalogStatus === "idle") {
      void app.ensureSwitchCatalog().catch(() => {});
    }
  });

  // Clear preset-ID filters when switching keyboards since firmware LUT slot IDs vary per board
  $effect(() => {
    void app.driver;
    untrack(() => selectedPresets.clear());
  });

  // Reset collapsed state when switching grouping dimension so sections open cleanly
  $effect(() => {
    void groupBy;
    untrack(() => collapsedGroups.clear());
  });

  function toggleGroupCollapsed(id: string) {
    if (collapsedGroups.has(id)) collapsedGroups.delete(id);
    else collapsedGroups.add(id);
  }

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

  // Switches within the active origin tab (for showing facet chip counts)
  const originPool = $derived(
    originFilter === "all" ? app.allSwitches : app.allSwitches.filter((s) => s.origin === originFilter),
  );

  const brands = $derived(
    [...new Set(app.allSwitches.map((s) => s.brand).filter(Boolean))].sort((a, b) => a.localeCompare(b)),
  );

  const hasSPole = $derived(app.allSwitches.some((s) => s.polarity === "S-down"));
  const hasUnknownForce = $derived(app.allSwitches.some((s) => forceTierOf(s.forceRange) === "unknown"));

  const facetCounts = $derived.by<SwitchFacetCounts>(() => {
    const brand = new Map<string, number>();
    const sound = new Map<SoundProfile, number>();
    const flux = new Map<FluxTier, number>();
    const travel = new Map<TravelTier, number>();
    const force = new Map<ForceTier, number>();
    const preset = new Map<number, number>();
    const polarity = new Map<MagnetPolarity, number>();
    for (const sw of originPool) {
      if (sw.brand) brand.set(sw.brand, (brand.get(sw.brand) ?? 0) + 1);
      sound.set(sw.sound, (sound.get(sw.sound) ?? 0) + 1);
      const ft = fluxTierOf(sw.bottomFluxGs);
      flux.set(ft, (flux.get(ft) ?? 0) + 1);
      const tt = travelTierOf(sw.travelMm);
      travel.set(tt, (travel.get(tt) ?? 0) + 1);
      const wf = forceTierOf(sw.forceRange);
      force.set(wf, (force.get(wf) ?? 0) + 1);
      const pid = matchFirmwarePreset(sw, sw.nativePresetId, app.pcbThicknessMm, nativePresets).presetId;
      preset.set(pid, (preset.get(pid) ?? 0) + 1);
      polarity.set(sw.polarity, (polarity.get(sw.polarity) ?? 0) + 1);
    }
    return { brand, sound, flux, travel, force, preset, polarity };
  });

  const activeFacetCount = $derived(
    selectedBrands.size
    + selectedSounds.size
    + selectedFlux.size
    + selectedTravel.size
    + selectedForce.size
    + selectedPresets.size
    + selectedPolarities.size,
  );

  const hasActiveFilters = $derived(
    originFilter !== "all" || search.trim() !== "" || activeFacetCount > 0,
  );

  const activeFilterTags = $derived.by(() => {
    const tags: { key: string; label: string; color?: string; remove: () => void }[] = [];
    for (const s of selectedSounds) {
      tags.push({ key: `sound:${s}`, label: SOUND_LABELS[s].split(" / ")[0], remove: () => selectedSounds.delete(s) });
    }
    for (const f of selectedFlux) {
      tags.push({ key: `flux:${f}`, label: `Flux: ${FLUX_TIER_LABELS[f]}`, remove: () => selectedFlux.delete(f) });
    }
    for (const t of selectedTravel) {
      tags.push({ key: `travel:${t}`, label: `Travel: ${TRAVEL_TIER_LABELS[t]}`, remove: () => selectedTravel.delete(t) });
    }
    for (const w of selectedForce) {
      tags.push({ key: `force:${w}`, label: `Force: ${FORCE_TIER_LABELS[w]}`, remove: () => selectedForce.delete(w) });
    }
    for (const p of selectedPresets) {
      tags.push({
        key: `preset:${p}`,
        label: `LUT #${p}`,
        color: presetAccentColor(p, nativePresets),
        remove: () => selectedPresets.delete(p),
      });
    }
    for (const b of selectedBrands) {
      tags.push({ key: `brand:${b}`, label: b, remove: () => selectedBrands.delete(b) });
    }
    for (const pol of selectedPolarities) {
      tags.push({ key: `pol:${pol}`, label: pol, remove: () => selectedPolarities.delete(pol) });
    }
    return tags;
  });

  const filteredSwitches = $derived(
    sortSwitches(
      filterSwitches(
        app.allSwitches,
        {
          origin: originFilter,
          search,
          brands: selectedBrands,
          sounds: selectedSounds,
          fluxTiers: selectedFlux,
          travelTiers: selectedTravel,
          forceTiers: selectedForce,
          presetIds: selectedPresets,
          polarities: selectedPolarities,
        },
        app.pcbThicknessMm,
        nativePresets,
      ),
      sortBy,
      boardId,
    ),
  );

  const groupedSwitches = $derived(groupSwitches(filteredSwitches, groupBy, app.pcbThicknessMm, nativePresets));
  const allGroupsCollapsed = $derived(
    groupedSwitches.length > 0 && groupedSwitches.every((g) => collapsedGroups.has(g.id)),
  );
  const thirdPartyCount = $derived(app.allSwitches.filter((s) => s.origin === "third-party").length);

  function clearFacetChips() {
    selectedBrands.clear();
    selectedSounds.clear();
    selectedFlux.clear();
    selectedTravel.clear();
    selectedForce.clear();
    selectedPresets.clear();
    selectedPolarities.clear();
  }

  function resetFilters() {
    originFilter = "all";
    search = "";
    clearFacetChips();
  }

  function setAllGroupsCollapsed(collapse: boolean) {
    collapsedGroups.clear();
    if (collapse) {
      for (const g of groupedSwitches) collapsedGroups.add(g.id);
    }
  }

  function isLegendSelected(ids: string[]) {
    return ids.length > 0 && app.selection.size === ids.length && ids.every((id) => app.selection.has(id));
  }

  function selectKeys(ids: string[]) {
    const exact = isLegendSelected(ids);
    app.selection.clear();
    if (!exact) for (const id of ids) app.selection.add(id);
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
      peakResetSeq += 1;
    } finally {
      applyingId = null;
    }
  }

  async function applyToAll(sw: CatalogSwitch) {
    if (applyingId || !allKeyIds.length) return;
    applyingId = sw.id;
    try {
      await app.assignCatalogSwitch(allKeyIds, sw);
      peakResetSeq += 1;
    } finally {
      applyingId = null;
    }
  }

  async function testHeadroomOnPreset(keyId: string, preset: CatalogSwitch) {
    if (applyingId) return;
    applyingId = preset.id;
    try {
      await app.assignCatalogSwitch([keyId], preset);
      peakResetSeq += 1;
      toast(
        `Set ${app.keyName(keyId)} to #${preset.nativePresetId} ${preset.name.replace("Gateron Magnetic ", "")} — press it all the way down to measure PCB depth`,
        "info",
        3000,
      );
    } finally {
      applyingId = null;
    }
  }

  async function handleCustomCreated(created: CatalogSwitch, applyNow: boolean) {
    addingCustom = false;
    if (applyNow && selected.length) {
      applyingId = created.id;
      try {
        await app.assignCatalogSwitch(selected, created);
        peakResetSeq += 1;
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
        desc={!hasCatalog
          ? "Click any installed switch below to select all keys currently assigned to it."
          : app.driver?.switchesGlobal
            ? `This keyboard exposes ${plural(nativePresets.length, "native LUT curve")} globally across all onboard profiles. Third-party and custom switches automatically map to their closest calibration curve.`
            : `This keyboard exposes ${plural(nativePresets.length, "native LUT curve")} in firmware. Third-party and custom switches automatically map to their closest calibration curve.`}>
        {#snippet help()}
          <HelpTip term="Firmware LUT curves" diagram="lut"
            text="Hall-effect sensors read magnetic strength in Gauss (Gs), not millimetres. A Look-Up Table (LUT) converts each switch's magnetic field into exact travel distance. Picking the closest LUT ensures 1.00 mm really means 1.00 mm."
            tip="After changing switch types, press a key all the way down in the Live fit-check to confirm it reaches full travel cleanly." />
        {/snippet}
        {#if boardSummary.length}
          <div class="sw-legend">
            {#each boardSummary as item (item.sw.id)}
              {@const active = isLegendSelected(item.keys)}
              <button type="button" class="sw-legend-chip" class:active aria-pressed={active}
                onclick={() => selectKeys(item.keys)}
                title={active ? `Click to deselect ${item.keys.length} keys` : `Click to select all ${item.keys.length} keys using ${item.sw.name}`}>
                <SwitchIcon stem={item.sw.color} housing={item.sw.housingColor} translucent={item.sw.translucent} boxStem={item.sw.boxStem} stemShape={item.sw.stemShape} housingShape={item.sw.housingShape} size={18} />
                <span class="sw-legend-name">{item.sw.name}</span>
                <span class="muted small">#{item.presetId} · {item.keys.length}</span>
              </button>
            {/each}
          </div>
        {:else}
          <p class="muted">Reading switch assignments…</p>
        {/if}
        {#if hasCatalog}
          <p class="note"><strong>Polarity note:</strong> Most Hall-effect PCBs require <strong>N-pole down</strong> magnets. S-pole down switches will read inverted regardless of preset.</p>
        {/if}
      </Card>

      <SwitchCalibrationCard
        {selected}
        {hasCatalog}
        {nativePresets}
        {maxTravel}
        {boardId}
        {applyingId}
        {peakResetSeq}
        onTestHeadroom={testHeadroomOnPreset}
      />
    </div>

    <Card title="Switch selector"
      desc="Organise switches into sections by any characteristic and combine filters to narrow down your physical switches.">
      {#snippet actions()}
        <div class="row gap wrap">
          <span class="muted small">
            {selected.length ? `${plural(selected.length, "key")} selected` : "No keys selected"}
          </span>
          {#if hasCatalog}
            <button type="button" class="btn small" onclick={() => (addingCustom = !addingCustom)}>
              {addingCustom ? "Close builder" : "+ Custom switch"}
            </button>
          {/if}
        </div>

        {#if app.catalogStatus === "loading"}
          <p class="note muted" role="status">Loading full 3rd-party switch catalogue…</p>
        {:else if app.catalogStatus === "error"}
          <div class="row between wrap gap" role="alert">
            <p class="note warn-text">Couldn't load 3rd-party switch catalogue: {app.catalogError}</p>
            <button type="button" class="btn small" onclick={() => void app.ensureSwitchCatalog().catch(() => {})}>Retry</button>
          </div>
        {/if}
      {/snippet}

      <!-- Category pills -->
      {#if hasCatalog}
        <div class="row between wrap gap">
          <div class="segmented wrap" role="tablist" aria-label="Switch category">
            <button class:active={originFilter === "all"} role="tab" aria-selected={originFilter === "all"}
              onclick={() => (originFilter = "all")}>All ({app.allSwitches.length})</button>
            <button class:active={originFilter === "native"} role="tab" aria-selected={originFilter === "native"}
              onclick={() => (originFilter = "native")}>Native ({nativePresets.length})</button>
            <button class:active={originFilter === "third-party"} role="tab" aria-selected={originFilter === "third-party"}
              onclick={() => (originFilter = "third-party")}>3rd Party ({thirdPartyCount})</button>
            <button class:active={originFilter === "custom"} role="tab" aria-selected={originFilter === "custom"}
              onclick={() => (originFilter = "custom")}>Custom ({app.customSwitches.length})</button>
          </div>

          <div class="row gap wrap">
            {#if groupBy !== "none" && groupedSwitches.length > 1}
              <button type="button" class="btn small ghost"
                onclick={() => setAllGroupsCollapsed(!allGroupsCollapsed)}>
                {allGroupsCollapsed ? "Expand all sections" : "Collapse all sections"}
              </button>
            {/if}
            {#if hasActiveFilters}
              <button type="button" class="btn small ghost" onclick={resetFilters}>Reset all</button>
            {/if}
          </div>
        </div>
      {/if}

      <!-- Primary toolbar: Search + Separate by + Sort + Multi-facet Filter toggle -->
      <div class="sw-toolbar">
        <div class="sw-search-wrap">
          <input class="input sw-search" type="search" placeholder="Search switch, brand, sound, stock, #LUT…"
            aria-label="Search switches" bind:value={search} />
          {#if search}
            <button type="button" class="sw-search-clear" aria-label="Clear search" onclick={() => (search = "")}>×</button>
          {/if}
        </div>

        {#if hasCatalog}
          <label class="sw-select-group">
            <span class="sw-select-label">Separate by</span>
            <select class="input" aria-label="Separate switches by characteristic" bind:value={groupBy}>
              {#each Object.entries(GROUP_BY_LABELS) as [k, lbl]}
                <option value={k}>{lbl}</option>
              {/each}
            </select>
          </label>
        {/if}

        <label class="sw-select-group">
          <span class="sw-select-label">Sort</span>
          <select class="input" aria-label="Sort switches" bind:value={sortBy}>
            <option value="recommended">Recommended (Native &amp; Stock)</option>
            <option value="name">Name (A–Z)</option>
            {#if hasCatalog}
              <option value="flux-desc">Flux (High → Low)</option>
              <option value="flux-asc">Flux (Low → High)</option>
              <option value="travel-asc">Travel (Short → Long)</option>
              <option value="force-asc">Force (Light → Heavy)</option>
            {/if}
          </select>
        </label>

        {#if hasCatalog}
          <button type="button" class="btn sw-filter-toggle" class:active={filtersOpen || activeFacetCount > 0}
            aria-expanded={filtersOpen} onclick={() => (filtersOpen = !filtersOpen)}>
            <span>Filters</span>
            {#if activeFacetCount > 0}
              <span class="sw-filter-count">{activeFacetCount}</span>
            {/if}
            <span class="sw-chev" class:open={filtersOpen} aria-hidden="true">▾</span>
          </button>
        {/if}
      </div>

      <!-- Collapsible Multi-Characteristic Filter Drawer -->
      {#if hasCatalog && filtersOpen}
        <SwitchFilterDrawer
          {nativePresets}
          {brands}
          {hasSPole}
          {hasUnknownForce}
          {facetCounts}
          {selectedBrands}
          {selectedSounds}
          {selectedFlux}
          {selectedTravel}
          {selectedForce}
          {selectedPresets}
          {selectedPolarities}
          {activeFacetCount}
          onClearChips={clearFacetChips}
        />
      {/if}

      <!-- Active Filter Summary & Result Count Strip -->
      <div class="sw-status-bar">
        <span class="muted small">
          Showing <strong>{filteredSwitches.length}</strong> of {app.allSwitches.length} switches
          {#if hasCatalog && groupBy !== "none" && groupedSwitches.length > 0}
            · {plural(groupedSwitches.length, "section")} by {GROUP_BY_LABELS[groupBy].toLowerCase()}
          {/if}
          {#if hasCatalog && pcbNonDefault}
            · LUTs matched for <strong>{app.pcbThicknessMm.toFixed(2)} mm PCB</strong>
          {/if}
        </span>
        {#if activeFilterTags.length > 0}
          <div class="sw-active-tags">
            {#each activeFilterTags as tag (tag.key)}
              <button type="button" class="sw-active-tag" title="Remove filter" onclick={tag.remove}>
                {#if tag.color}<span class="sw-dot small-dot" style:background={tag.color}></span>{/if}
                <span>{tag.label}</span>
                <span aria-hidden="true">×</span>
              </button>
            {/each}
          </div>
        {/if}
      </div>

      <!-- Custom Switch Builder Form -->
      {#if hasCatalog && addingCustom}
        <CustomSwitchBuilder
          {nativePresets}
          selectedCount={selected.length}
          onCancel={() => (addingCustom = false)}
          onCreated={handleCustomCreated}
        />
      {/if}

      <!-- Switch Display: Empty state, Flat Grid, or Physically Separated Sections -->
      {#if filteredSwitches.length === 0}
        <div class="sw-empty">
          <strong>No switches match your current filters</strong>
          <p class="muted small">Try clearing one or more filter chips, broadening your search{hasCatalog ? ", or adding a custom switch profile" : ""}.</p>
          <div class="row gap wrap" style="justify-content: center">
            {#if hasActiveFilters}
              <button type="button" class="btn primary small" onclick={resetFilters}>Clear all filters</button>
            {/if}
            {#if hasCatalog}
              <button type="button" class="btn small" onclick={() => (addingCustom = true)}>+ Add custom switch</button>
            {/if}
          </div>
        </div>
      {:else if !hasCatalog || groupBy === "none"}
        <div class="sw-grid">
          {#each filteredSwitches as sw (sw.id)}
            <SwitchCard
              {sw}
              {nativePresets}
              {hasCatalog}
              {boardId}
              isActive={activeSwitchId === sw.id}
              selectedCount={selected.length}
              {applyingId}
              onApplySelected={applyToSelected}
              onApplyAll={applyToAll}
              onRemoveCustom={removeCustom}
            />
          {/each}

          {#if hasCatalog}
            <button type="button" class="sw-add-card" onclick={() => (addingCustom = true)}>
              <span class="sw-add-plus" aria-hidden="true">+</span>
              <strong>Can't find your switch?</strong>
              <span class="muted small">Add your specs here to auto-match the best firmware calibration preset</span>
            </button>
          {/if}
        </div>
      {:else}
        <div class="sw-sections">
          {#each groupedSwitches as grp (grp.id)}
            {@const isCollapsed = collapsedGroups.has(grp.id)}
            <section class="sw-section" class:collapsed={isCollapsed}>
              <button type="button" class="sw-section-head" aria-expanded={!isCollapsed}
                onclick={() => toggleGroupCollapsed(grp.id)}>
                <div class="row gap" style="min-width: 0">
                  {#if grp.accent}
                    <span class="sw-section-bar" style:background={grp.accent} aria-hidden="true"></span>
                  {/if}
                  <div class="sw-section-titles">
                    <span class="sw-section-title">{grp.title}</span>
                    {#if grp.subtitle}
                      <span class="sw-section-sub">{grp.subtitle}</span>
                    {/if}
                  </div>
                </div>
                <div class="row gap">
                  <span class="sw-section-count">{plural(grp.switches.length, "switch", "switches")}</span>
                  <span class="sw-chev" class:open={!isCollapsed} aria-hidden="true">▾</span>
                </div>
              </button>

              {#if !isCollapsed}
                <div class="sw-section-body">
                  <div class="sw-grid">
                    {#each grp.switches as sw (sw.id)}
                      <SwitchCard
                        {sw}
                        {nativePresets}
                        {hasCatalog}
                        {boardId}
                        isActive={activeSwitchId === sw.id}
                        selectedCount={selected.length}
                        {applyingId}
                        onApplySelected={applyToSelected}
                        onApplyAll={applyToAll}
                        onRemoveCustom={removeCustom}
                      />
                    {/each}
                  </div>
                </div>
              {/if}
            </section>
          {/each}

          <button type="button" class="sw-add-banner" onclick={() => (addingCustom = true)}>
            <span class="sw-add-plus small-plus" aria-hidden="true">+</span>
            <div class="grow" style="text-align: left">
              <strong>Can't find your switch?</strong>
              <span class="muted small" style="display: block">Add your switch's travel and magnetic flux specs to auto-match the closest firmware calibration curve</span>
            </div>
            <span class="btn small">Add custom</span>
          </button>
        </div>
      {/if}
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
  .sw-legend-chip.active {
    border-color: var(--accent);
    background: color-mix(in oklab, var(--accent) 16%, var(--panel-2));
  }
  .sw-legend-name {
    font-weight: 600;
  }
  .sw-dot.small-dot {
    width: 8px;
    height: 8px;
    border-radius: 50%;
    flex: none;
    display: inline-block;
  }

  /* ---- Toolbar & status bar ---- */
  .sw-toolbar {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: 8px;
  }
  .sw-search-wrap {
    position: relative;
    flex: 1 1 210px;
    min-width: 180px;
  }
  .sw-search {
    width: 100%;
    padding-right: 30px;
  }
  .sw-search-clear {
    position: absolute;
    right: 6px;
    top: 50%;
    transform: translateY(-50%);
    width: 22px;
    height: 22px;
    border: 0;
    border-radius: 6px;
    background: transparent;
    color: var(--muted);
    cursor: pointer;
    display: grid;
    place-items: center;
    font-size: 15px;
    line-height: 1;
  }
  .sw-search-clear:hover {
    background: var(--panel);
    color: var(--text);
  }
  .sw-select-group {
    display: inline-flex;
    align-items: center;
    gap: 7px;
    padding: 2px 3px 2px 10px;
    border-radius: 9px;
    border: 1px solid var(--line);
    background: var(--bg);
    max-width: 100%;
  }
  .sw-select-label {
    font-size: 12px;
    font-weight: 600;
    color: var(--muted);
    white-space: nowrap;
  }
  .sw-select-group select.input {
    border: 0;
    background: var(--panel-2);
    padding: 5px 8px;
    border-radius: 7px;
    font-size: 13px;
    cursor: pointer;
  }
  .sw-filter-toggle {
    display: inline-flex;
    align-items: center;
    gap: 7px;
    padding: 7px 12px;
    font-size: 13.5px;
  }
  .sw-filter-toggle.active {
    border-color: var(--accent);
    background: color-mix(in oklab, var(--accent) 15%, var(--panel-2));
  }
  .sw-filter-count {
    min-width: 19px;
    height: 19px;
    padding: 0 5px;
    border-radius: 99px;
    background: var(--accent);
    color: var(--accent-ink);
    font-size: 11px;
    font-weight: 700;
    display: inline-grid;
    place-items: center;
    font-variant-numeric: tabular-nums;
  }
  .sw-chev {
    font-size: 12px;
    color: var(--muted);
    transition: transform .16s ease;
    display: inline-block;
  }
  .sw-chev.open {
    transform: rotate(180deg);
  }
  .sw-status-bar {
    display: flex;
    align-items: center;
    justify-content: space-between;
    flex-wrap: wrap;
    gap: 8px;
    min-height: 24px;
  }
  .sw-active-tags {
    display: flex;
    flex-wrap: wrap;
    gap: 6px;
  }
  .sw-active-tag {
    display: inline-flex;
    align-items: center;
    gap: 6px;
    padding: 3px 9px;
    border-radius: 99px;
    border: 1px solid color-mix(in oklab, var(--accent) 55%, var(--line));
    background: var(--accent-soft);
    color: var(--text);
    font-size: 12px;
    font-weight: 550;
    cursor: pointer;
  }
  .sw-active-tag:hover {
    border-color: var(--accent);
    filter: brightness(1.08);
  }

  /* ---- Physically separated characteristic sections ---- */
  .sw-sections {
    display: grid;
    gap: 16px;
  }
  .sw-section {
    border-radius: 13px;
    border: 1px solid var(--line);
    background: color-mix(in oklab, var(--bg) 62%, var(--panel));
    overflow: hidden;
  }
  .sw-section-head {
    width: 100%;
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 12px;
    padding: 12px 15px;
    border: 0;
    background: color-mix(in oklab, var(--panel-2) 55%, transparent);
    border-bottom: 1px solid var(--line);
    text-align: left;
    cursor: pointer;
    transition: background .14s;
  }
  .sw-section.collapsed .sw-section-head {
    border-bottom: 0;
  }
  .sw-section-head:hover {
    background: var(--panel-2);
  }
  .sw-section-bar {
    width: 4px;
    align-self: stretch;
    min-height: 24px;
    border-radius: 99px;
    flex: none;
  }
  .sw-section-titles {
    display: flex;
    flex-direction: column;
    gap: 1px;
    min-width: 0;
  }
  .sw-section-title {
    font-weight: 650;
    font-size: 14.5px;
    color: var(--text);
  }
  .sw-section-sub {
    font-size: 12px;
    color: var(--muted);
  }
  .sw-section-count {
    font-size: 12px;
    font-weight: 600;
    color: var(--muted);
    padding: 3px 9px;
    border-radius: 99px;
    background: var(--bg);
    border: 1px solid var(--line);
    white-space: nowrap;
    font-variant-numeric: tabular-nums;
  }
  .sw-section-body {
    padding: 14px;
  }
  .sw-empty {
    display: grid;
    gap: 8px;
    justify-items: center;
    text-align: center;
    padding: 36px 18px;
    border-radius: 12px;
    border: 1px dashed var(--line);
    background: var(--bg);
  }
  .sw-empty p {
    margin: 0 0 4px;
    max-width: 420px;
  }
  .sw-grid {
    display: grid;
    gap: 12px;
    grid-template-columns: repeat(auto-fill, minmax(260px, 1fr));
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
  .sw-add-banner {
    display: flex;
    align-items: center;
    gap: 14px;
    padding: 14px 16px;
    border-radius: 12px;
    border: 1.5px dashed var(--line);
    background: color-mix(in oklab, var(--panel-2) 45%, transparent);
    cursor: pointer;
    transition: border-color .15s, background .15s;
  }
  .sw-add-banner:hover {
    border-color: var(--accent);
    background: var(--accent-soft);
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
    flex: none;
  }
  .sw-add-plus.small-plus {
    width: 34px;
    height: 34px;
    font-size: 21px;
  }
</style>
