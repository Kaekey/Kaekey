<!-- Simple switch drawing: the stem sinks by `depth` (0..1); the dashed line marks the actuation point. -->
<script lang="ts">
  let { actuation = 0.5, depth = 0 }: { actuation?: number; depth?: number } = $props();
  const top = $derived(18 + depth * 26);
  const mark = $derived(44 + actuation * 26);
</script>

<div class="switch-art">
  <svg viewBox="0 0 120 120" aria-hidden="true">
    <rect class="stem" x="50" y={top} width="20" height="34" rx="3" />
    <rect class="housing" x="22" y="44" width="76" height="40" rx="8" />
    <rect class="housing-top" x="18" y="40" width="84" height="10" rx="4" />
    <path class="spring" d="M44 {top + 34} h32 M46 {top + 38} h28" />
    <rect class="pins" x="40" y="84" width="6" height="16" rx="2" />
    <rect class="pins" x="74" y="84" width="6" height="16" rx="2" />
    <line class="mark" x1="8" x2="112" y1={mark} y2={mark} />
  </svg>
</div>
