<script lang="ts">
  interface Props {
    /** Stem colour (center MX + cross and dustproof box walls). */
    stem: string;
    /** Outer top-housing colour (falls back to a neutral housing tint if omitted). */
    housing?: string;
    /** Clear / frosted polycarbonate housing sheen. */
    translucent?: boolean;
    /** Dustproof box-wall collar around the MX cross stem. */
    boxStem?: boolean;
    /** Icon pixel size (square). */
    size?: number;
  }

  let {
    stem,
    housing = "#d4d8e2",
    translucent = false,
    boxStem = false,
    size = 36,
  }: Props = $props();
</script>

<svg
  class="sw-icon"
  width={size}
  height={size}
  viewBox="0 0 40 40"
  fill="none"
  aria-hidden="true"
>
  <!-- Outer housing clips / latches (left & right) -->
  <rect x="0.8" y="9" width="2.6" height="6" rx="1" fill={housing} stroke="rgba(0,0,0,0.38)" stroke-width="0.9" />
  <rect x="0.8" y="25" width="2.6" height="6" rx="1" fill={housing} stroke="rgba(0,0,0,0.38)" stroke-width="0.9" />
  <rect x="36.6" y="9" width="2.6" height="6" rx="1" fill={housing} stroke="rgba(0,0,0,0.38)" stroke-width="0.9" />
  <rect x="36.6" y="25" width="2.6" height="6" rx="1" fill={housing} stroke="rgba(0,0,0,0.38)" stroke-width="0.9" />

  <!-- Outer switch top housing -->
  <rect
    x="2.5"
    y="2.5"
    width="35"
    height="35"
    rx="5.5"
    fill={housing}
    fill-opacity={translucent ? 0.78 : 1}
    stroke="rgba(0,0,0,0.42)"
    stroke-width="1.3"
  />

  <!-- Top housing chamfered bevel -->
  <rect
    x="4.2"
    y="4.2"
    width="31.6"
    height="31.6"
    rx="4.1"
    stroke="rgba(255,255,255,0.36)"
    stroke-width="1"
  />
  <rect
    x="5.8"
    y="5.8"
    width="28.4"
    height="28.4"
    rx="3.2"
    fill="rgba(0,0,0,0.08)"
    stroke="rgba(0,0,0,0.16)"
    stroke-width="0.8"
  />

  <!-- Translucent polycarbonate glass sheen -->
  {#if translucent}
    <path
      d="M8 3.2 H26 L10 36.8 H6.5 C4.3 36.8 3.2 35.6 3.2 33.4 V8 C3.2 5.3 5.3 3.2 8 3.2 Z"
      fill="rgba(255,255,255,0.22)"
    />
    <path
      d="M28.5 3.2 H32.2 L16.2 36.8 H13.2 Z"
      fill="rgba(255,255,255,0.13)"
    />
  {/if}

  <!-- North-facing LED diffuser window -->
  <rect
    x="13"
    y="6.7"
    width="14"
    height="3.6"
    rx="1.5"
    fill={translucent ? "rgba(255,255,255,0.52)" : "rgba(0,0,0,0.28)"}
    stroke="rgba(0,0,0,0.24)"
    stroke-width="0.7"
  />

  <!-- Recessed inner stem cavity (high contrast well so any stem + housing combo pops) -->
  <rect
    x="10.2"
    y="12.4"
    width="19.6"
    height="19.6"
    rx="3.6"
    fill="rgba(12,15,22,0.56)"
    stroke="rgba(0,0,0,0.34)"
    stroke-width="1"
  />

  <!-- Stem base & optional dustproof box collar -->
  {#if boxStem}
    <rect
      x="12.6"
      y="14.8"
      width="14.8"
      height="14.8"
      rx="2.3"
      fill="rgba(10,12,18,0.44)"
      stroke={stem}
      stroke-width="2.1"
    />
    <rect
      x="12.6"
      y="14.8"
      width="14.8"
      height="14.8"
      rx="2.3"
      stroke="rgba(0,0,0,0.28)"
      stroke-width="0.65"
    />
  {:else}
    <circle
      cx="20"
      cy="22.2"
      r="6.8"
      fill="rgba(10,12,18,0.32)"
      stroke="rgba(255,255,255,0.12)"
      stroke-width="0.7"
    />
  {/if}

  <!-- Center MX '+' cross stem -->
  <path
    d="M18.35 16.5 H21.65 V20.55 H25.7 V23.85 H21.65 V27.9 H18.35 V23.85 H14.3 V20.55 H18.35 Z"
    fill={stem}
    stroke="rgba(0,0,0,0.34)"
    stroke-width="0.75"
    stroke-linejoin="round"
  />
  <!-- Subtle specular center highlight on stem -->
  <rect x="19.15" y="21.35" width="1.7" height="1.7" rx="0.4" fill="rgba(255,255,255,0.35)" />
</svg>

<style>
  .sw-icon {
    flex: none;
    display: inline-block;
    vertical-align: middle;
    filter: drop-shadow(0 1px 1.5px rgba(0, 0, 0, 0.25));
  }
</style>
