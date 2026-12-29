<script lang="ts">
  import Card from "../Card.svelte";
  import Slider from "../Slider.svelte";
  import Toggle from "../Toggle.svelte";
  import type { Rgb, SideLightingInfo, SideLightingSettings } from "../../lib/types";
  import { hexToRgb } from "../../lib/util";

  interface Props {
    sideInfo: SideLightingInfo | null;
    sideError: string | null;
    swatches: readonly string[];
    onSetSide: (change: Partial<SideLightingSettings>, label: string) => void;
    onRetry: () => void;
  }

  let { sideInfo, sideError, swatches, onSetSide, onRetry }: Props = $props();

  const toHex = ([r, g, b]: Rgb) => "#" + [r, g, b].map((v) => v.toString(16).padStart(2, "0")).join("");
  const side = $derived(sideInfo?.settings);
  const sideIsStatic = $derived(side?.effect === sideInfo?.staticEffect);
  const sideAlwaysRainbow = $derived(!!(side && sideInfo?.alwaysRainbow?.includes(side.effect)));
</script>

<Card title="Light bar & side strips"
  desc="Controls the side strips and logo light bar together (same as Fn + Del; charging status overrides the front bar).">
  {#snippet actions()}
    {#if side}<Toggle label="Light bar on" checked={side.on} onchange={(on) => onSetSide({ on }, on ? "Light bar on" : "Light bar off")} />{/if}
  {/snippet}
  {#if sideInfo && side}
    <div class="choice-grid" role="radiogroup" aria-label="Light bar effect">
      {#each sideInfo.effects as name, i}
        <button class="choice" class:active={side.effect === i} role="radio" aria-checked={side.effect === i} disabled={!side.on}
          onclick={() => onSetSide({ effect: i }, `Light bar: ${name}`)}>{name}</button>
      {/each}
    </div>
    <div class="fields">
      <div class="field"><span>Brightness</span>
        <Slider min={sideInfo.minBrightness ?? 0} max={sideInfo.maxBrightness} step={1} value={side.brightness} label="Light bar brightness" unit="" disabled={!side.on}
          onchange={(v) => onSetSide({ brightness: v }, `Light bar brightness ${v}`)} /></div>
      <div class="field"><span>Speed</span>
        <Slider min={0} max={sideInfo.maxSpeed} step={1} value={side.speed} label="Light bar speed" unit="" disabled={!side.on || sideIsStatic}
          onchange={(v) => onSetSide({ speed: v }, `Light bar speed ${v}`)} /></div>
    </div>
    {#if !sideAlwaysRainbow}
      <div class="row between wrap gap">
        <label class="row gap">
          <Toggle label="Light bar rainbow" checked={side.rainbow} disabled={!side.on}
            onchange={(rainbow) => onSetSide({ rainbow }, rainbow ? "Light bar rainbow" : "Light bar fixed colour")} />
          <span>Rainbow</span>
        </label>
        {#if !side.rainbow}
          <div class="row gap">
            <input type="color" aria-label="Light bar colour" value={toHex(side.color)} disabled={!side.on}
              onchange={(e) => onSetSide({ color: hexToRgb(e.currentTarget.value), rainbow: false }, "Light bar colour set")} />
            <code>{toHex(side.color).toUpperCase()}</code>
          </div>
        {/if}
      </div>
      {#if !side.rainbow}
        <div class="swatches">
          {#each swatches as sw}
            <button class="swatch" style:background={sw} aria-label="Use {sw} for light bar" disabled={!side.on}
              onclick={() => onSetSide({ color: hexToRgb(sw), rainbow: false }, "Light bar colour set")}></button>
          {/each}
        </div>
      {/if}
    {:else}
      <p class="note">Neon automatically cycles through all colours.</p>
    {/if}
  {:else if sideError}
    <div class="row between wrap gap">
      <p class="note warn-text">Couldn't read light bar: {sideError}</p>
      <button type="button" class="btn small" onclick={onRetry}>Retry</button>
    </div>
  {:else}
    <p class="muted">Reading light bar…</p>
  {/if}
</Card>
