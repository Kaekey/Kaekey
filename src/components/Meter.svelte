<script lang="ts">
  import { fmt } from "../lib/util";
  let { label, value, max, mark, on = true }: {
    label: string; value: number; max: number; mark?: number; on?: boolean;
  } = $props();
</script>

<div class="meter" class:on>
  <span class="meter-label">{label}</span>
  <div class="meter-track">
    <div class="meter-bar" style:width="{(value / max) * 100}%"></div>
    {#if mark != null}<div class="meter-mark" style:left="{(mark / max) * 100}%"></div>{/if}
  </div>
  <span class="meter-val">{fmt(value)} mm</span>
</div>
