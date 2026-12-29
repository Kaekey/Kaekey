<script lang="ts">
  import type { SwitchGlyphProps } from "../lib/key-meta";
  import SwitchGlyph from "./SwitchGlyph.svelte";

  interface Props extends SwitchGlyphProps {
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
