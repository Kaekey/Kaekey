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
    /** Slider collar shape override ("circle" for cylindrical walls, "delta" for rounded-triangle Jade Delta stems). */
    stemShape?: "cross" | "box" | "circle" | "delta";
    /** Outer top-housing silhouette ("ufo" for GravaStar's 360° circular skeletal saucer). */
    housingShape?: "square" | "ufo";
    /** Icon pixel size (square). */
    size?: number;
  }

  let {
    stem,
    housing = "#d4d8e2",
    translucent = false,
    boxStem = false,
    stemShape,
    housingShape = "square",
    size = 36,
  }: Props = $props();

  const effectiveShape = $derived(stemShape ?? (boxStem ? "box" : "cross"));
  const isUfo = $derived(housingShape === "ufo");
</script>

<svg
  class="sw-icon"
  width={size}
  height={size}
  viewBox="0 0 40 40"
  fill="none"
  aria-hidden="true"
>
  {#if isUfo}
    <!-- Four diagonal skeletal mecha corner stabilizer legs -->
    <rect
      x="17.5"
      y="1.2"
      width="5"
      height="37.6"
      rx="1.8"
      transform="rotate(45 20 20)"
      fill={housing}
      stroke="rgba(0,0,0,0.42)"
      stroke-width="1"
    />
    <rect
      x="17.5"
      y="1.2"
      width="5"
      height="37.6"
      rx="1.8"
      transform="rotate(-45 20 20)"
      fill={housing}
      stroke="rgba(0,0,0,0.42)"
      stroke-width="1"
    />

    <!-- Circular 360° UFO saucer dome housing -->
    <circle
      cx="20"
      cy="20"
      r="16.4"
      fill={housing}
      fill-opacity={translucent ? 0.8 : 1}
      stroke="rgba(0,0,0,0.45)"
      stroke-width="1.3"
    />

    <!-- Dome rim specular & stepped ring bevels -->
    <circle
      cx="20"
      cy="20"
      r="14.5"
      stroke="rgba(255,255,255,0.38)"
      stroke-width="1"
    />
    <circle
      cx="20"
      cy="20"
      r="12.2"
      fill="rgba(0,0,0,0.1)"
      stroke="rgba(0,0,0,0.18)"
      stroke-width="0.8"
    />

    <!-- Translucent polycarbonate saucer canopy sheen -->
    {#if translucent}
      <path
        d="M8.6 12.2 A13.8 13.8 0 0 1 25.8 6.8"
        stroke="rgba(255,255,255,0.44)"
        stroke-width="2"
        stroke-linecap="round"
      />
      <path
        d="M7.5 15.8 A13.8 13.8 0 0 1 8.1 13.8"
        stroke="rgba(255,255,255,0.32)"
        stroke-width="1.7"
        stroke-linecap="round"
      />
    {/if}

    <!-- Independent north LED light-guide lens & skeletal dome cutout portholes -->
    <rect
      x="14.8"
      y="4.8"
      width="10.4"
      height="3.2"
      rx="1.5"
      fill={translucent ? "rgba(255,255,255,0.62)" : "rgba(255,255,255,0.36)"}
      stroke="rgba(0,0,0,0.28)"
      stroke-width="0.7"
    />
    <ellipse
      cx="6.8"
      cy="20"
      rx="1.65"
      ry="4.1"
      fill="rgba(10,12,18,0.48)"
      stroke="rgba(255,255,255,0.22)"
      stroke-width="0.6"
    />
    <ellipse
      cx="33.2"
      cy="20"
      rx="1.65"
      ry="4.1"
      fill="rgba(10,12,18,0.48)"
      stroke="rgba(255,255,255,0.22)"
      stroke-width="0.6"
    />
    <ellipse
      cx="20"
      cy="33.2"
      rx="3.9"
      ry="1.5"
      fill="rgba(10,12,18,0.44)"
      stroke="rgba(255,255,255,0.2)"
      stroke-width="0.6"
    />

    <!-- Centered circular recessed stem well -->
    <circle
      cx="20"
      cy="20"
      r="9.6"
      fill="rgba(12,15,22,0.56)"
      stroke="rgba(0,0,0,0.36)"
      stroke-width="1"
    />
  {:else}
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
  {/if}

  <!-- Stem base, optional collar (delta / circle / box), and center MX '+' cross -->
  <g transform={isUfo ? "translate(0, -2.2)" : undefined}>
    {#if effectiveShape === "delta"}
      <path
        d="M20 13.2 C24.5 13.2 28.8 21.0 28.4 26.8 C28.1 29.5 11.9 29.5 11.6 26.8 C11.2 21.0 15.5 13.2 20 13.2 Z"
        fill="rgba(10,12,18,0.44)"
        stroke={stem}
        stroke-width="2.1"
        stroke-linejoin="round"
      />
      <path
        d="M20 13.2 C24.5 13.2 28.8 21.0 28.4 26.8 C28.1 29.5 11.9 29.5 11.6 26.8 C11.2 21.0 15.5 13.2 20 13.2 Z"
        stroke="rgba(0,0,0,0.28)"
        stroke-width="0.65"
        stroke-linejoin="round"
      />
    {:else if effectiveShape === "circle"}
      <circle
        cx="20"
        cy="22.2"
        r="7.4"
        fill="rgba(10,12,18,0.44)"
        stroke={stem}
        stroke-width="2.2"
      />
      <circle
        cx="20"
        cy="22.2"
        r="7.4"
        stroke="rgba(0,0,0,0.28)"
        stroke-width="0.65"
      />
    {:else if effectiveShape === "box"}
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
  </g>
</svg>

<style>
  .sw-icon {
    flex: none;
    display: inline-block;
    vertical-align: middle;
    filter: drop-shadow(0 1px 1.5px rgba(0, 0, 0, 0.25));
  }
</style>
