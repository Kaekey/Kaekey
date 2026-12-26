<script lang="ts">
  import {
    advancedForKey,
    formatAdvancedKey,
    formatDeadzone,
    formatRapidTrigger,
    remapCodeForKey,
    rgbCss,
  } from "../lib/key-meta";
  import { app } from "../lib/state.svelte";
  import { fmt, rgbToHex } from "../lib/util";
  import SwitchIcon from "./SwitchIcon.svelte";

  interface Props {
    keyId: string;
    label: string;
    title: string;
    x: number;
    y: number;
    pageId?: string;
  }

  let { keyId, label, title, x, y, pageId }: Props = $props();

  let cardW = $state(320);
  let cardH = $state(120);

  const settings = $derived(app.settings?.[keyId] ?? null);
  const sw = $derived(app.switchForKey(keyId));
  const presetId = $derived(settings?.switchType ?? null);
  const travel = $derived(app.telemetry[keyId] ?? 0);
  const advLabel = $derived(
    formatAdvancedKey(advancedForKey(app.advanced, keyId), keyId, (id) => app.keyName(id)),
  );
  const remapInfo = $derived.by(() => {
    const code = remapCodeForKey(app.remap, keyId, (id, layer) => app.defaultKeycode(id, layer));
    if (code == null) return null;
    const name = app.keycodeName(code);
    return app.remap.layer > 0 ? `${name} (L${app.remap.layer})` : name;
  });

  const rgb = $derived(pageId === "lighting" ? app.displayedKeyColor(keyId) : undefined);
  const rgbHex = $derived(rgb ? rgbToHex(rgb).toUpperCase() : null);

  const rtValue = $derived(settings ? (formatRapidTrigger(settings, { spaced: true, unit: true }) || "Off") : null);
  const deadzoneValue = $derived(settings ? formatDeadzone(settings) : null);

  const pos = $derived.by(() => {
    const pad = 10;
    const vw = typeof window !== "undefined" ? window.innerWidth : 1280;
    const vh = typeof window !== "undefined" ? window.innerHeight : 800;
    const left = Math.max(pad, Math.min(vw - cardW - pad, Math.round(x - cardW / 2)));
    const above = y - cardH - 16;
    const top = above >= pad
      ? Math.round(above)
      : Math.max(pad, Math.min(vh - cardH - pad, Math.round(y + 20)));
    return { left, top };
  });
</script>

<div
  class="key-hover-card"
  role="tooltip"
  bind:clientWidth={cardW}
  bind:clientHeight={cardH}
  style:left="{pos.left}px"
  style:top="{pos.top}px"
>
  <div class="khc-left">
    {#if sw}
      <SwitchIcon {sw} led={rgb} size={44} />
      <div class="khc-sw-name">{sw.name}</div>
      {#if presetId != null}
        <div class="khc-sw-meta">Preset #{presetId}</div>
      {:else if sw.brand}
        <div class="khc-sw-meta">{sw.brand}</div>
      {/if}
    {:else}
      <div class="khc-cap">{label}</div>
      <div class="khc-sw-meta">Fixed HE</div>
    {/if}
  </div>

  <div class="khc-div" aria-hidden="true"></div>

  <div class="khc-right">
    <div class="khc-head">
      <strong class="khc-key">{title}</strong>
      {#if travel > 0.04}
        <span class="khc-live">{fmt(travel)} mm</span>
      {/if}
    </div>

    <dl class="khc-specs">
      {#if settings}
        <dt>Actuation</dt>
        <dd>{fmt(settings.actuation)} mm</dd>

        <dt>Rapid trigger</dt>
        <dd class:muted={!settings.rt} class:rt-on={settings.rt}>{rtValue}</dd>

        {#if deadzoneValue}
          <dt>Deadzone</dt>
          <dd>{deadzoneValue}</dd>
        {/if}

        {#if settings.release != null && settings.release > 0}
          <dt>Release</dt>
          <dd>{fmt(settings.release)} mm</dd>
        {/if}
      {/if}

      {#if sw && (pageId === "switches" || !settings)}
        {#if sw.travelMm > 0}
          <dt>Travel</dt>
          <dd>{fmt(sw.travelMm)} mm</dd>
        {/if}
        {#if sw.bottomFluxGs > 0}
          <dt>Flux</dt>
          <dd>{sw.initFluxGs}–{sw.bottomFluxGs} Gs</dd>
        {/if}
      {/if}

      {#if advLabel}
        <dt>Advanced</dt>
        <dd class="khc-accent">{advLabel}</dd>
      {/if}

      {#if remapInfo}
        <dt>Remap</dt>
        <dd class="khc-accent">{remapInfo}</dd>
      {/if}

      {#if rgb && rgbHex}
        <dt>Colour</dt>
        <dd class="khc-rgb">
          <span class="khc-swatch" style:background={rgbCss(rgb)}></span>
          <span>{rgbHex}</span>
        </dd>
      {/if}
    </dl>
  </div>
</div>

<style>
  .key-hover-card {
    position: fixed;
    z-index: 60;
    pointer-events: none;
    display: flex;
    align-items: stretch;
    gap: 12px;
    padding: 10px 14px 10px 12px;
    width: max-content;
    max-width: min(400px, calc(100vw - 20px));
    background: var(--bg-elev);
    color: var(--text);
    border: 1px solid var(--line);
    border-radius: var(--radius);
    box-shadow: var(--shadow);
  }
  .khc-left {
    display: flex;
    flex-direction: column;
    align-items: center;
    justify-content: center;
    gap: 5px;
    width: 110px;
    flex: none;
    text-align: center;
  }
  .khc-sw-name {
    font-size: 11.5px;
    font-weight: 600;
    line-height: 1.25;
    color: var(--text);
    display: -webkit-box;
    -webkit-line-clamp: 3;
    line-clamp: 3;
    -webkit-box-orient: vertical;
    overflow: hidden;
  }
  .khc-sw-meta {
    font-size: 11px;
    color: var(--muted);
    font-variant-numeric: tabular-nums;
  }
  .khc-cap {
    min-width: 38px;
    height: 38px;
    padding: 0 8px;
    display: grid;
    place-items: center;
    background: var(--key-top);
    color: var(--key-text);
    border: 1px solid var(--line);
    border-radius: var(--radius-s);
    font-size: 12px;
    font-weight: 600;
  }
  .khc-div {
    width: 1px;
    flex: none;
    background: var(--line);
    margin: 2px 0;
  }
  .khc-right {
    display: flex;
    flex-direction: column;
    justify-content: center;
    gap: 6px;
    flex: 1 1 auto;
    min-width: 0;
  }
  .khc-head {
    display: flex;
    align-items: baseline;
    justify-content: space-between;
    gap: 12px;
  }
  .khc-key {
    font-size: 13px;
    font-weight: 600;
    color: var(--text);
    white-space: nowrap;
  }
  .khc-live {
    font-family: var(--mono);
    font-size: 11.5px;
    font-weight: 600;
    color: var(--accent);
    font-variant-numeric: tabular-nums;
    white-space: nowrap;
  }
  .khc-specs {
    display: grid;
    grid-template-columns: auto minmax(0, 1fr);
    gap: 3px 14px;
    margin: 0;
    font-size: 12px;
    line-height: 1.35;
    min-width: 0;
  }
  .khc-specs dt {
    color: var(--muted);
    white-space: nowrap;
  }
  .khc-specs dd {
    margin: 0;
    text-align: right;
    font-family: var(--mono);
    font-variant-numeric: tabular-nums;
    color: var(--text);
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
  }
  .khc-specs dd.muted {
    color: var(--muted);
    font-family: inherit;
  }
  .khc-specs dd.rt-on {
    color: var(--accent-2);
  }
  .khc-specs dd.khc-accent {
    color: var(--accent);
    font-family: inherit;
    font-weight: 500;
  }
  .khc-rgb {
    display: inline-flex;
    align-items: center;
    justify-content: flex-end;
    gap: 5px;
  }
  .khc-swatch {
    width: 10px;
    height: 10px;
    border-radius: var(--radius-xs);
    border: 1px solid var(--line);
    flex: none;
  }
</style>
