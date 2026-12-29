<!-- Lit north-facing LED diffuser lens SVG overlay (40x40 switch viewBox). -->
<script lang="ts">
  import { diffuserRectFor, isRgbLit, rgbCss } from "../lib/key-meta";
  import type { Rgb } from "../lib/types";

  interface Props {
    rgb?: Rgb | null;
    housingShape?: "square" | "ufo";
    /** Compact mode skips the outer halo & specular highlight (used on tiny corner badges). */
    compact?: boolean;
  }

  let { rgb, housingShape = "square", compact = false }: Props = $props();

  const lit = $derived(isRgbLit(rgb));
  const color = $derived(lit ? rgbCss(rgb) : null);
  const rect = $derived(diffuserRectFor(housingShape));
</script>

{#if lit && color}
  {#if !compact}
    <rect
      x={rect.x - 1.6}
      y={rect.y - 1.6}
      width={rect.width + 3.2}
      height={rect.height + 3.2}
      rx={rect.rx + 1.4}
      fill={color}
      fill-opacity="0.38"
    />
  {/if}
  <rect {...rect} fill={color} />
  {#if !compact}
    <rect
      x={rect.x + 1.8}
      y={rect.y + 0.7}
      width={rect.width - 3.6}
      height={rect.height * 0.34}
      rx="0.6"
      fill="#fff"
      fill-opacity="0.55"
    />
  {/if}
{/if}
