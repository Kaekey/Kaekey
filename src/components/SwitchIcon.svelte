<script lang="ts">
  import type { SwitchVisual } from "../lib/key-meta";
  import SwitchGlyph from "./SwitchGlyph.svelte";

  interface Props {
    /** Pass a catalog switch directly, or supply individual visual fields below. */
    sw?: SwitchVisual;
    /** Stem colour (center MX + cross and dustproof box walls). */
    stem?: string;
    /** Outer top-housing colour (falls back to a neutral housing tint if omitted). */
    housing?: string;
    /** Clear / frosted polycarbonate housing sheen. */
    translucent?: boolean;
    /** Dustproof box-wall collar around the MX cross stem. */
    boxStem?: boolean;
    /** Slider collar shape override ("circle" for cylindrical walls, "delta" for rounded-triangle Jade Delta stems). */
    stemShape?: "cross" | "box" | "circle" | "delta";
    /** Outer top-housing silhouette ("ufo" for GravaStar's 360° circular skeletal saucer). */
    housingShape?: "square" | "ufo";
    /** Icon pixel size (square). */
    size?: number;
  }

  let { size = 36, ...glyph }: Props = $props();
</script>

<svg
  class="sw-icon"
  width={size}
  height={size}
  viewBox="0 0 40 40"
  fill="none"
  aria-hidden="true"
>
  <SwitchGlyph {...glyph} />
</svg>

<style>
  .sw-icon {
    flex: none;
    display: inline-block;
    vertical-align: middle;
    filter: drop-shadow(0 1px 1.5px rgba(0, 0, 0, 0.25));
  }
</style>
