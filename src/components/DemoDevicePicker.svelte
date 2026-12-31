<script lang="ts">
  import {
    buildDemoCatalog,
    computeDemoFacets,
    computeMiniLayoutFrame,
    filterAndSortDemoDevices,
    groupDemoDevicesByVendor,
    shouldGroupDemoByVendor,
    type DemoDeviceEntry,
    type DemoFilterState,
    type DemoSortBy,
    type FormFactorId,
    type LayoutGeometry,
  } from "../lib/demo-catalog";
  import { prefsStore } from "../lib/state/prefs-store";
  import type { KeyboardDefinition } from "../lib/types";
  import Icon from "./Icon.svelte";

  type ViewMode = "grid" | "list";

  interface Props {
    defs: readonly KeyboardDefinition[];
    currentDefId: string | null;
    disabled?: boolean;
    active?: boolean;
    onselect: (def: KeyboardDefinition) => void;
  }

  let { defs, currentDefId, disabled = false, active = false, onselect }: Props = $props();

  let query = $state("");
  let selectedVendor = $state<string | null>(null);
  let selectedFormFactor = $state<FormFactorId | null>(null);
  let sortBy = $state<DemoSortBy>("brand");
  let viewMode = $state<ViewMode>(prefsStore.get("demoPickerView") === "list" ? "list" : "grid");
  let recentIds = $state<string[]>(readRecentIds());
  let searchEl = $state<HTMLInputElement | undefined>();

  function readRecentIds(): string[] {
    try {
      const raw = prefsStore.get("demoRecent");
      const parsed = raw ? JSON.parse(raw) : [];
      return Array.isArray(parsed) ? parsed.filter((x): x is string => typeof x === "string") : [];
    } catch {
      return [];
    }
  }

  function recordRecent(defId: string) {
    const next = [defId, ...recentIds.filter((id) => id !== defId)].slice(0, 4);
    recentIds = next;
    prefsStore.set("demoRecent", JSON.stringify(next));
  }

  function setView(mode: ViewMode) {
    viewMode = mode;
    prefsStore.set("demoPickerView", mode === "grid" ? null : mode);
  }

  const catalog = $derived(buildDemoCatalog(defs));
  const byId = $derived(new Map(catalog.map((e) => [e.def.id, e])));

  const filterState = $derived<DemoFilterState>({
    query,
    vendor: selectedVendor,
    formFactor: selectedFormFactor,
    sortBy,
  });

  const facets = $derived(computeDemoFacets(catalog, query, selectedVendor, selectedFormFactor));
  const filtered = $derived(filterAndSortDemoDevices(catalog, filterState));
  const grouped = $derived(shouldGroupDemoByVendor(filtered, filterState));
  const groups = $derived(grouped ? groupDemoDevicesByVendor(filtered) : [{ vendor: "", items: filtered }]);

  const hasFilters = $derived(query.trim() !== "" || selectedVendor !== null || selectedFormFactor !== null);

  // Show a quick-access recent strip once the catalog grows past a handful of devices.
  const recentEntries = $derived.by(() => {
    if (catalog.length <= 6 || hasFilters) return [] as DemoDeviceEntry[];
    return recentIds.map((id) => byId.get(id)).filter((e): e is DemoDeviceEntry => !!e).slice(0, 3);
  });

  // Reset invalid facet selections if definitions change underneath.
  $effect(() => {
    if (selectedVendor && !facets.vendors.some((v) => v.value === selectedVendor)) selectedVendor = null;
    if (selectedFormFactor && !facets.formFactors.some((f) => f.value === selectedFormFactor)) selectedFormFactor = null;
  });

  // Focus search input when the Demo tab becomes visible (without stealing focus on mobile touch).
  $effect(() => {
    if (!active || !searchEl) return;
    if (typeof window !== "undefined" && window.matchMedia?.("(pointer: coarse)").matches) return;
    const id = requestAnimationFrame(() => searchEl?.focus({ preventScroll: true }));
    return () => cancelAnimationFrame(id);
  });

  function resetFilters() {
    query = "";
    selectedVendor = null;
    selectedFormFactor = null;
    searchEl?.focus({ preventScroll: true });
  }

  function pick(entry: DemoDeviceEntry) {
    if (disabled) return;
    recordRecent(entry.def.id);
    onselect(entry.def);
  }

  function onSearchKeyDown(e: KeyboardEvent) {
    if (e.key === "Escape" && query) {
      e.preventDefault();
      e.stopPropagation();
      query = "";
      return;
    }
    if (e.key === "Enter" && filtered.length === 1) {
      e.preventDefault();
      pick(filtered[0]);
    }
  }
</script>

{#snippet miniBoard(layout: LayoutGeometry, width: number, height: number, maxUnit: number)}
  {@const frame = computeMiniLayoutFrame(layout, width, height, maxUnit)}
  {@const keyRadius = Math.max(0.6, Math.min(1.8, frame.unit * 0.16))}
  {@const caseRadius = Math.max(1.5, Math.min(4, frame.unit * 0.28))}
  <svg
    class="demo-mini-svg"
    viewBox="0 0 {width} {height}"
    width={width}
    height={height}
    aria-hidden="true"
    shape-rendering="geometricPrecision"
  >
    <rect
      class="demo-mini-case"
      x={frame.caseX}
      y={frame.caseY}
      width={frame.caseW}
      height={frame.caseH}
      rx={caseRadius}
    />
    {#each layout.keys as k, i (i)}
      <rect
        class="demo-mini-key"
        x={frame.originX + k.x * frame.unit}
        y={frame.originY + k.y * frame.unit}
        width={Math.max(1, k.w * frame.unit - frame.gap)}
        height={Math.max(1, k.h * frame.unit - frame.gap)}
        rx={keyRadius}
      />
    {/each}
  </svg>
{/snippet}

{#snippet deviceGrid(items: readonly DemoDeviceEntry[])}
  <div class="demo-grid">
    {#each items as entry (entry.def.id)}
      {@const isCurrent = currentDefId === entry.def.id}
      <button
        type="button"
        class="demo-card"
        class:current={isCurrent}
        {disabled}
        onclick={() => pick(entry)}
      >
        <div class="demo-stage">
          {@render miniBoard(entry.layout, 220, 66, 15)}
        </div>
        <div class="demo-card-body">
          <div class="demo-card-top">
            <span class="demo-vendor">{entry.vendor}</span>
            {#if isCurrent}
              <span class="demo-active"><span class="demo-active-dot" aria-hidden="true"></span>Active</span>
            {/if}
          </div>
          <strong class="demo-name">{entry.def.name}</strong>
          <div class="demo-specs">
            <span>{entry.formFactorLabel}, {entry.keyCount} keys{entry.wireless ? ", 2.4 GHz" : ""}</span>
            <span class="demo-travel">{entry.travelText}</span>
          </div>
        </div>
      </button>
    {/each}
  </div>
{/snippet}

{#snippet deviceList(items: readonly DemoDeviceEntry[])}
  <div class="demo-list">
    {#each items as entry (entry.def.id)}
      {@const isCurrent = currentDefId === entry.def.id}
      <button
        type="button"
        class="demo-list-row"
        class:current={isCurrent}
        {disabled}
        onclick={() => pick(entry)}
      >
        <span class="demo-list-thumb">
          {@render miniBoard(entry.layout, 76, 26, 6.5)}
        </span>
        <span class="demo-list-main">
          <span class="demo-list-title">
            <strong class="demo-name">{entry.def.name}</strong>
            {#if isCurrent}
              <span class="demo-active"><span class="demo-active-dot" aria-hidden="true"></span>Active</span>
            {/if}
          </span>
          <span class="demo-list-sub muted">{entry.vendor}{entry.wireless ? ", 2.4 GHz" : ""}</span>
        </span>
        <span class="demo-list-meta">
          <span>{entry.formFactorLabel}, {entry.keyCount} keys</span>
          <span class="demo-travel">{entry.travelText}</span>
        </span>
      </button>
    {/each}
  </div>
{/snippet}

<div class="demo-picker">
  <div class="demo-controls">
    <div class="demo-toolbar">
      <label class="demo-search">
        <span class="demo-search-icon" aria-hidden="true"><Icon name="search" /></span>
        <input
          bind:this={searchEl}
          type="search"
          class="demo-search-input"
          placeholder="Search model, brand, size, or keys…"
          aria-label="Search demo devices"
          bind:value={query}
          onkeydown={onSearchKeyDown}
        />
        {#if query}
          <button
            type="button"
            class="demo-search-clear"
            aria-label="Clear search"
            onclick={() => { query = ""; searchEl?.focus({ preventScroll: true }); }}
          >
            <Icon name="close" />
          </button>
        {/if}
      </label>

      {#if facets.vendors.length > 1}
        <select
          class="input demo-select"
          aria-label="Filter by brand"
          value={selectedVendor ?? ""}
          onchange={(e) => (selectedVendor = (e.currentTarget as HTMLSelectElement).value || null)}
        >
          <option value="">All brands ({facets.vendors.length})</option>
          {#each facets.vendors as v (v.value)}
            <option value={v.value}>{v.label} ({v.count})</option>
          {/each}
        </select>
      {/if}

      {#if catalog.length > 2}
        <select
          class="input demo-select"
          aria-label="Sort demo devices"
          bind:value={sortBy}
        >
          <option value="brand">Sort: Brand</option>
          <option value="name">Sort: Name</option>
          <option value="keys-asc">Sort: Fewest keys</option>
          <option value="keys-desc">Sort: Most keys</option>
        </select>
      {/if}

      <div class="segmented demo-view-toggle" role="group" aria-label="View mode">
        <button
          type="button"
          class:active={viewMode === "grid"}
          aria-pressed={viewMode === "grid"}
          aria-label="Grid view"
          title="Grid view"
          onclick={() => setView("grid")}
        >
          <Icon name="grid" />
        </button>
        <button
          type="button"
          class:active={viewMode === "list"}
          aria-pressed={viewMode === "list"}
          aria-label="List view"
          title="List view"
          onclick={() => setView("list")}
        >
          <Icon name="list" />
        </button>
      </div>
    </div>

    {#if facets.formFactors.length > 1 || hasFilters}
      <div class="demo-filter-bar">
        {#if facets.formFactors.length > 1}
          <div class="demo-chips" role="group" aria-label="Filter by layout size">
            <button
              type="button"
              class="demo-chip"
              class:active={selectedFormFactor === null}
              aria-pressed={selectedFormFactor === null}
              onclick={() => (selectedFormFactor = null)}
            >
              <span>All</span>
              <span class="demo-chip-n">{facets.formFactors.reduce((sum, f) => sum + f.count, 0)}</span>
            </button>
            {#each facets.formFactors as ff (ff.value)}
              {@const isSelected = selectedFormFactor === ff.value}
              <button
                type="button"
                class="demo-chip"
                class:active={isSelected}
                class:zero={ff.count === 0 && !isSelected}
                aria-pressed={isSelected}
                onclick={() => (selectedFormFactor = isSelected ? null : ff.value)}
              >
                <span>{ff.label}</span>
                <span class="demo-chip-n">{ff.count}</span>
              </button>
            {/each}
          </div>
        {/if}

        <div class="demo-summary">
          <span class="muted small demo-count">
            {#if hasFilters}
              {filtered.length} of {catalog.length}
            {:else}
              {catalog.length} {catalog.length === 1 ? "device" : "devices"}
            {/if}
          </span>
          {#if hasFilters}
            <button type="button" class="demo-reset" onclick={resetFilters}>Reset</button>
          {/if}
        </div>
      </div>
    {/if}
  </div>

  <div class="demo-scroll">
    {#if recentEntries.length > 0}
      <div class="demo-section">
        <h3 class="demo-group-title">Recent</h3>
        <div class="demo-recent-row">
          {#each recentEntries as entry (entry.def.id)}
            <button
              type="button"
              class="demo-chip demo-recent-chip"
              class:active={currentDefId === entry.def.id}
              {disabled}
              onclick={() => pick(entry)}
            >
              <span>{entry.def.name}</span>
              <span class="demo-chip-n">{entry.formFactorLabel}</span>
            </button>
          {/each}
        </div>
      </div>
    {/if}

    {#if filtered.length === 0}
      <div class="demo-empty">
        <p class="muted">No demo devices match your filters.</p>
        {#if hasFilters}
          <button type="button" class="btn small" onclick={resetFilters}>Reset filters</button>
        {/if}
      </div>
    {:else if grouped}
      <div class="demo-groups">
        {#each groups as group (group.vendor)}
          <section class="demo-section">
            <h3 class="demo-group-title">
              <span>{group.vendor}</span>
              <span class="demo-group-n">{group.items.length}</span>
            </h3>
            {#if viewMode === "grid"}
              {@render deviceGrid(group.items)}
            {:else}
              {@render deviceList(group.items)}
            {/if}
          </section>
        {/each}
      </div>
    {:else if viewMode === "grid"}
      {@render deviceGrid(filtered)}
    {:else}
      {@render deviceList(filtered)}
    {/if}
  </div>
</div>

<style>
  .demo-picker {
    display: flex;
    flex-direction: column;
    gap: 12px;
    min-height: 0;
    flex: 1 1 auto;
  }

  .demo-controls {
    display: grid;
    gap: 9px;
    flex: none;
  }

  .demo-toolbar {
    display: flex;
    align-items: center;
    gap: 7px;
    flex-wrap: wrap;
  }

  .demo-search {
    position: relative;
    flex: 1 1 200px;
    min-width: 0;
    display: flex;
    align-items: center;
  }

  .demo-search-icon {
    position: absolute;
    left: 10px;
    color: var(--muted);
    display: grid;
    pointer-events: none;
  }
  .demo-search-icon :global(.icon) {
    width: 15px;
    height: 15px;
  }

  .demo-search-input {
    width: 100%;
    min-width: 0;
    padding: 7px 30px 7px 32px;
    border: 1px solid var(--line);
    border-radius: var(--radius-s);
    background: var(--panel-2);
    color: var(--text);
    font-size: 13.5px;
  }
  .demo-search-input::placeholder {
    color: var(--muted);
  }
  .demo-search-input::-webkit-search-cancel-button {
    display: none;
  }
  .demo-search-input:focus-visible {
    outline: 2px solid var(--accent);
    outline-offset: 1px;
  }

  .demo-search-clear {
    position: absolute;
    right: 5px;
    width: 24px;
    height: 24px;
    border: 0;
    border-radius: var(--radius-xs);
    background: none;
    color: var(--muted);
    display: grid;
    place-items: center;
    cursor: pointer;
    padding: 0;
  }
  .demo-search-clear:hover {
    color: var(--text);
    background: var(--panel);
  }
  .demo-search-clear :global(.icon) {
    width: 14px;
    height: 14px;
  }

  .demo-select {
    font-size: 13px;
    padding: 7px 9px;
    max-width: 170px;
    cursor: pointer;
  }

  .demo-view-toggle {
    display: inline-flex;
    padding: 2px;
    flex: none;
  }
  .demo-view-toggle button {
    padding: 5px 7px;
    display: grid;
    place-items: center;
  }
  .demo-view-toggle :global(.icon) {
    width: 15px;
    height: 15px;
  }

  .demo-filter-bar {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 8px 12px;
    flex-wrap: wrap;
  }

  .demo-chips {
    display: flex;
    align-items: center;
    flex-wrap: wrap;
    gap: 5px;
    min-width: 0;
  }

  .demo-chip {
    display: inline-flex;
    align-items: center;
    gap: 5px;
    padding: 4px 9px;
    border-radius: var(--radius-s);
    border: 1px solid var(--line);
    background: var(--panel-2);
    color: var(--text);
    font-size: 12.5px;
    cursor: pointer;
    transition: border-color .14s, background .14s, opacity .14s;
  }
  .demo-chip:hover:not(:disabled) {
    border-color: var(--accent);
  }
  .demo-chip.active {
    border-color: var(--accent);
    background: var(--accent-soft);
    font-weight: 600;
  }
  .demo-chip.zero {
    opacity: .45;
  }
  .demo-chip-n {
    font-size: 11px;
    color: var(--muted);
    font-variant-numeric: tabular-nums;
  }
  .demo-chip.active .demo-chip-n {
    color: var(--text);
  }

  .demo-summary {
    display: inline-flex;
    align-items: center;
    gap: 8px;
    margin-left: auto;
    white-space: nowrap;
  }
  .demo-count {
    font-variant-numeric: tabular-nums;
  }
  .demo-reset {
    border: 0;
    background: none;
    color: var(--accent);
    font-size: 12.5px;
    font-weight: 550;
    padding: 2px 4px;
    border-radius: var(--radius-xs);
    cursor: pointer;
  }
  .demo-reset:hover {
    text-decoration: underline;
    text-underline-offset: 2px;
  }

  .demo-scroll {
    overflow-y: auto;
    min-height: 0;
    flex: 1 1 auto;
    display: grid;
    align-content: start;
    gap: 14px;
    padding-right: 2px;
  }

  .demo-groups {
    display: grid;
    gap: 14px;
  }

  .demo-section {
    display: grid;
    gap: 8px;
  }

  .demo-group-title {
    display: flex;
    align-items: baseline;
    gap: 6px;
    font-size: 12.5px;
    font-weight: 600;
    color: var(--muted);
  }
  .demo-group-n {
    font-size: 11.5px;
    font-weight: 500;
    color: var(--faint);
    font-variant-numeric: tabular-nums;
  }

  .demo-recent-row {
    display: flex;
    flex-wrap: wrap;
    gap: 6px;
  }
  .demo-recent-chip {
    background: var(--panel);
  }

  /* Grid view */
  .demo-grid {
    display: grid;
    grid-template-columns: repeat(2, minmax(0, 1fr));
    gap: 10px;
    align-items: start;
  }

  .demo-card {
    display: grid;
    padding: 0;
    text-align: left;
    cursor: pointer;
    overflow: hidden;
    border-radius: var(--radius);
    border: 1px solid var(--line);
    background: var(--panel);
    min-width: 0;
    transition: border-color .14s, background .14s;
  }
  .demo-card:hover:not(:disabled) {
    border-color: var(--accent);
  }
  .demo-card.current {
    border-color: var(--accent);
    background: var(--accent-soft);
  }
  .demo-card:disabled {
    cursor: not-allowed;
    opacity: .65;
  }

  .demo-stage {
    display: grid;
    place-items: center;
    padding: 10px 12px 8px;
    background: color-mix(in oklab, var(--bg) 52%, var(--panel));
    border-bottom: 1px solid color-mix(in oklab, var(--line) 60%, transparent);
  }
  .demo-card.current .demo-stage {
    background: color-mix(in oklab, var(--accent) 8%, var(--bg));
    border-bottom-color: color-mix(in oklab, var(--accent) 32%, var(--line));
  }

  .demo-mini-svg {
    display: block;
    max-width: 100%;
    height: auto;
  }
  .demo-mini-case {
    fill: var(--case);
    stroke: color-mix(in oklab, var(--line) 90%, transparent);
    stroke-width: 1;
  }
  .demo-mini-key {
    fill: var(--key-top);
    transition: fill .14s;
  }
  .demo-card:hover:not(:disabled) .demo-mini-key,
  .demo-list-row:hover:not(:disabled) .demo-mini-key {
    fill: color-mix(in oklab, var(--accent) 36%, var(--key-top));
  }
  .demo-card.current .demo-mini-key,
  .demo-list-row.current .demo-mini-key {
    fill: color-mix(in oklab, var(--accent) 52%, var(--key-top));
  }

  .demo-card-body {
    display: grid;
    gap: 3px;
    padding: 10px 12px 11px;
    min-width: 0;
  }

  .demo-card-top {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 8px;
    min-width: 0;
  }

  .demo-vendor {
    font-size: 12px;
    color: var(--muted);
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
  }

  .demo-name {
    font-size: 14px;
    font-weight: 600;
    line-height: 1.3;
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
  }

  .demo-specs {
    display: flex;
    align-items: baseline;
    justify-content: space-between;
    gap: 8px;
    margin-top: 2px;
    font-size: 12px;
    color: var(--muted);
    min-width: 0;
  }
  .demo-specs > span:first-child {
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
  }

  .demo-travel {
    font-family: var(--mono);
    font-size: 11.5px;
    font-variant-numeric: tabular-nums;
    color: var(--muted);
    white-space: nowrap;
    flex: none;
  }

  .demo-active {
    display: inline-flex;
    align-items: center;
    gap: 5px;
    font-size: 12px;
    font-weight: 550;
    color: var(--text);
    white-space: nowrap;
    flex: none;
  }
  .demo-active-dot {
    width: 7px;
    height: 7px;
    border-radius: 50%;
    background: var(--ok);
    flex: none;
  }

  /* Dense list view */
  .demo-list {
    display: grid;
    border: 1px solid var(--line);
    border-radius: var(--radius);
    background: var(--panel);
    overflow: hidden;
  }

  .demo-list-row {
    display: flex;
    align-items: center;
    gap: 12px;
    padding: 9px 12px;
    border: 0;
    background: transparent;
    text-align: left;
    cursor: pointer;
    min-width: 0;
    transition: background .12s;
  }
  .demo-list-row + .demo-list-row {
    border-top: 1px solid color-mix(in oklab, var(--line) 70%, transparent);
  }
  .demo-list-row:hover:not(:disabled) {
    background: var(--panel-2);
  }
  .demo-list-row.current {
    background: var(--accent-soft);
  }
  .demo-list-row:disabled {
    cursor: not-allowed;
    opacity: .65;
  }

  .demo-list-thumb {
    width: 76px;
    flex: none;
    display: grid;
    place-items: center;
  }

  .demo-list-main {
    display: grid;
    gap: 1px;
    flex: 1;
    min-width: 0;
  }

  .demo-list-title {
    display: flex;
    align-items: center;
    gap: 8px;
    min-width: 0;
  }

  .demo-list-sub {
    font-size: 12px;
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
  }

  .demo-list-meta {
    display: grid;
    justify-items: end;
    gap: 1px;
    font-size: 12px;
    color: var(--muted);
    flex: none;
    white-space: nowrap;
  }

  .demo-empty {
    display: grid;
    justify-items: center;
    gap: 10px;
    padding: 28px 16px;
    text-align: center;
    border: 1px dashed var(--line);
    border-radius: var(--radius);
  }
  .demo-empty p {
    margin: 0;
    font-size: 13.5px;
  }

  @media (max-width: 580px) {
    .demo-grid {
      grid-template-columns: minmax(0, 1fr);
    }
    .demo-select {
      flex: 1 1 120px;
      max-width: none;
    }
    .demo-list-row {
      flex-wrap: wrap;
      gap: 8px 10px;
    }
    .demo-list-thumb {
      width: 60px;
    }
    .demo-list-meta {
      width: 100%;
      display: flex;
      justify-content: space-between;
      padding-left: 70px;
    }
  }
</style>
