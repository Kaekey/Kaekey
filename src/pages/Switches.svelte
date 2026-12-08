<script lang="ts">
  import { untrack } from "svelte";
  import { SvelteSet } from "svelte/reactivity";
  import Card from "../components/Card.svelte";
  import EmptyState from "../components/EmptyState.svelte";
  import HelpTip from "../components/HelpTip.svelte";
  import Meter from "../components/Meter.svelte";
  import SelectionHint from "../components/SelectionHint.svelte";
  import { app } from "../lib/state.svelte";
  import {
    FLUX_TIER_LABELS,
    FORCE_TIER_LABELS,
    GROUP_BY_LABELS,
    NATIVE_SWITCH_PRESETS,
    SOUND_LABELS,
    SWITCH_PRESET_COLORS,
    TRAVEL_TIER_LABELS,
    filterSwitches,
    fluxTierOf,
    forceTierOf,
    groupSwitches,
    matchFirmwarePreset,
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
  } from "../lib/switch-catalog";
  import { toast } from "../lib/toasts.svelte";
  import { fmt, plural } from "../lib/util";

  type OriginFilter = "all" | "native" | "third-party" | "custom";

  const CUSTOM_SWATCHES = ["#3ddc97", "#22d3ee", "#8b6cff", "#f43f5e", "#fb923c", "#facc15", "#e2e8f0"];
  const GROUP_STORAGE_KEY = "viber.switches.groupBy";
  const VALID_GROUP_KEYS = new Set<string>(Object.keys(GROUP_BY_LABELS));

  function readSavedGroupBy(): SwitchGroupBy {
    try {
      const saved = localStorage.getItem(GROUP_STORAGE_KEY);
      if (saved && VALID_GROUP_KEYS.has(saved)) return saved as SwitchGroupBy;
    } catch { /* storage unavailable */ }
    return "origin";
  }

  const switchTypes = $derived(app.driver?.switchTypes ?? []);
  const supported = $derived(switchTypes.length > 0);
  const selected = $derived([...app.selection]);
  const allKeyIds = $derived(app.driver?.keyIds ?? []);
  const maxTravel = $derived(app.def?.travel.max ?? 3.3);

  // Category, search, multi-facet filters, sorting & physical grouping
  let originFilter = $state<OriginFilter>("all");
  let search = $state("");
  let groupBy = $state<SwitchGroupBy>(readSavedGroupBy());
  let sortBy = $state<SwitchSortBy>("recommended");
  let filtersOpen = $state(false);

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

  // Reset collapsed state when switching grouping dimension so sections open cleanly
  $effect(() => {
    void groupBy;
    untrack(() => collapsedGroups.clear());
  });

  function toggleInSet<T>(set: SvelteSet<T>, value: T) {
    if (set.has(value)) set.delete(value);
    else set.add(value);
  }

  function toggleGroupCollapsed(id: string) {
    if (collapsedGroups.has(id)) collapsedGroups.delete(id);
    else collapsedGroups.add(id);
  }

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

  // Switches within the active origin tab (for showing facet chip counts)
  const originPool = $derived(
    originFilter === "all" ? app.allSwitches : app.allSwitches.filter((s) => s.origin === originFilter),
  );

  const brands = $derived(
    [...new Set(app.allSwitches.map((s) => s.brand).filter(Boolean))].sort((a, b) => a.localeCompare(b)),
  );

  const hasSPole = $derived(app.allSwitches.some((s) => s.polarity === "S-down"));
  const hasUnknownForce = $derived(app.allSwitches.some((s) => forceTierOf(s.forceRange) === "unknown"));

  const facetCounts = $derived.by(() => {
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
      const pid = matchFirmwarePreset(sw, sw.nativePresetId).presetId;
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
        color: SWITCH_PRESET_COLORS[p],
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
      filterSwitches(app.allSwitches, {
        origin: originFilter,
        search,
        brands: selectedBrands,
        sounds: selectedSounds,
        fluxTiers: selectedFlux,
        travelTiers: selectedTravel,
        forceTiers: selectedForce,
        presetIds: selectedPresets,
        polarities: selectedPolarities,
      }),
      sortBy,
    ),
  );

  const groupedSwitches = $derived(groupSwitches(filteredSwitches, groupBy));
  const allGroupsCollapsed = $derived(
    groupedSwitches.length > 0 && groupedSwitches.every((g) => collapsedGroups.has(g.id)),
  );

  const thirdPartyCount = $derived(app.allSwitches.filter((s) => s.origin === "third-party").length);

  function resetFilters() {
    originFilter = "all";
    search = "";
    selectedBrands.clear();
    selectedSounds.clear();
    selectedFlux.clear();
    selectedTravel.clear();
    selectedForce.clear();
    selectedPresets.clear();
    selectedPolarities.clear();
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

{#snippet switchCard(sw: CatalogSwitch)}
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
{/snippet}

<div class="page">
  {#if !supported}
    <EmptyState icon="switch" title="Switch profiles aren't supported on this keyboard"
      text="Your connected keyboard uses a single fixed Hall-effect calibration table and does not expose selectable per-key switch profiles." />
  {:else}
    <SelectionHint what="the installed magnetic switch" />

    <div class="grid two">
      <Card title="Installed on board"
        desc={app.driver?.switchesGlobal
          ? "The keyboard flash stores 6 native LUT curves (#0–#5) globally across all onboard profiles. Third-party and custom switches automatically map to their closest calibration curve."
          : "The keyboard flash stores 6 native LUT curves (#0–#5). Third-party and custom switches automatically map to their closest calibration curve."}>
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
      desc="Organise switches into sections by any characteristic and combine filters to narrow down your physical switches.">
      {#snippet actions()}
        <div class="row gap wrap">
          <span class="muted small">
            {selected.length ? `${plural(selected.length, "key")} selected` : "No keys selected"}
          </span>
          <button type="button" class="btn small" onclick={() => (addingCustom = !addingCustom)}>
            {addingCustom ? "Close builder" : "+ Custom switch"}
          </button>
        </div>
      {/snippet}

      <!-- Category pills -->
      <div class="row between wrap gap">
        <div class="segmented wrap" role="tablist" aria-label="Switch category">
          <button class:active={originFilter === "all"} role="tab" aria-selected={originFilter === "all"}
            onclick={() => (originFilter = "all")}>All ({app.allSwitches.length})</button>
          <button class:active={originFilter === "native"} role="tab" aria-selected={originFilter === "native"}
            onclick={() => (originFilter = "native")}>Native ({NATIVE_SWITCH_PRESETS.length})</button>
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

      <!-- Primary toolbar: Search + Separate by + Sort + Multi-facet Filter toggle -->
      <div class="sw-toolbar">
        <div class="sw-search-wrap">
          <input class="input sw-search" type="search" placeholder="Search switch, brand, sound, #LUT…"
            aria-label="Search switches" bind:value={search} />
          {#if search}
            <button type="button" class="sw-search-clear" aria-label="Clear search" onclick={() => (search = "")}>×</button>
          {/if}
        </div>

        <label class="sw-select-group">
          <span class="sw-select-label">Separate by</span>
          <select class="input" aria-label="Separate switches by characteristic" bind:value={groupBy}>
            {#each Object.entries(GROUP_BY_LABELS) as [k, lbl]}
              <option value={k}>{lbl}</option>
            {/each}
          </select>
        </label>

        <label class="sw-select-group">
          <span class="sw-select-label">Sort</span>
          <select class="input" aria-label="Sort switches" bind:value={sortBy}>
            <option value="recommended">Native first</option>
            <option value="name">Name (A–Z)</option>
            <option value="flux-desc">Flux (High → Low)</option>
            <option value="flux-asc">Flux (Low → High)</option>
            <option value="travel-asc">Travel (Short → Long)</option>
            <option value="force-asc">Force (Light → Heavy)</option>
          </select>
        </label>

        <button type="button" class="btn sw-filter-toggle" class:active={filtersOpen || activeFacetCount > 0}
          aria-expanded={filtersOpen} onclick={() => (filtersOpen = !filtersOpen)}>
          <span>Filters</span>
          {#if activeFacetCount > 0}
            <span class="sw-filter-count">{activeFacetCount}</span>
          {/if}
          <span class="sw-chev" class:open={filtersOpen} aria-hidden="true">▾</span>
        </button>
      </div>

      <!-- Collapsible Multi-Characteristic Filter Drawer -->
      {#if filtersOpen}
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
              {#each NATIVE_SWITCH_PRESETS as preset (preset.id)}
                {@const pid = preset.nativePresetId!}
                {@const count = facetCounts.preset.get(pid) ?? 0}
                <button type="button" class="sw-fchip" class:active={selectedPresets.has(pid)} class:zero={count === 0 && !selectedPresets.has(pid)}
                  aria-pressed={selectedPresets.has(pid)} onclick={() => toggleInSet(selectedPresets, pid)}>
                  <span class="sw-dot small-dot" style:background={SWITCH_PRESET_COLORS[pid]}></span>
                  <span>#{pid} {preset.name.replace("Gateron Magnetic ", "").replace(" Magnetic (Stock)", "")}</span>
                  <span class="sw-fchip-n">{count}</span>
                </button>
              {/each}
            </div>
          </div>

          <div class="sw-filter-row">
            <span class="sw-filter-label">Brand</span>
            <div class="sw-chip-group">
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
              <button type="button" class="btn small ghost" onclick={() => {
                selectedBrands.clear(); selectedSounds.clear(); selectedFlux.clear();
                selectedTravel.clear(); selectedForce.clear(); selectedPresets.clear(); selectedPolarities.clear();
              }}>Clear filter chips</button>
            {/if}
          </div>
        </div>
      {/if}

      <!-- Active Filter Summary & Result Count Strip -->
      <div class="sw-status-bar">
        <span class="muted small">
          Showing <strong>{filteredSwitches.length}</strong> of {app.allSwitches.length} switches
          {#if groupBy !== "none" && groupedSwitches.length > 0}
            · {plural(groupedSwitches.length, "section")} by {GROUP_BY_LABELS[groupBy].toLowerCase()}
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

      <!-- Switch Display: Empty state, Flat Grid, or Physically Separated Sections -->
      {#if filteredSwitches.length === 0}
        <div class="sw-empty">
          <strong>No switches match your current filters</strong>
          <p class="muted small">Try clearing one or more filter chips, broadening your search, or adding a custom switch profile.</p>
          <div class="row gap wrap" style="justify-content: center">
            {#if hasActiveFilters}
              <button type="button" class="btn primary small" onclick={resetFilters}>Clear all filters</button>
            {/if}
            <button type="button" class="btn small" onclick={() => (addingCustom = true)}>+ Add custom switch</button>
          </div>
        </div>
      {:else if groupBy === "none"}
        <div class="sw-grid">
          {#each filteredSwitches as sw (sw.id)}
            {@render switchCard(sw)}
          {/each}

          <button type="button" class="sw-add-card" onclick={() => (addingCustom = true)}>
            <span class="sw-add-plus" aria-hidden="true">+</span>
            <strong>Can't find your switch?</strong>
            <span class="muted small">Add your specs here to auto-match the best firmware calibration preset</span>
          </button>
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
                      {@render switchCard(sw)}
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
  .sw-dot {
    width: 10px;
    height: 10px;
    border-radius: 50%;
    flex: none;
    display: inline-block;
  }
  .sw-dot.small-dot {
    width: 8px;
    height: 8px;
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

  /* ---- Toolbar, grouping selector & filter drawer ---- */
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

  /* ---- Custom builder & switch cards ---- */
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
    grid-template-columns: repeat(auto-fill, minmax(260px, 1fr));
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
