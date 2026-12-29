<!-- Range + number box kept in sync. `oninput` fires while dragging, `onchange` on release. -->
<script lang="ts">
  let { min, max, step, value, label, unit = "mm", ends, disabled = false, oninput, onchange }: {
    min: number; max: number; step: number; value: number; label: string; unit?: string;
    ends?: [string, string]; disabled?: boolean;
    oninput?: (v: number) => void; onchange?: (v: number) => void;
  } = $props();

  // Follows `value` from the parent, but can be moved locally while dragging.
  let v = $derived(value);
  const decimals = $derived(Math.max(0, (String(step).split(".")[1] ?? "").length));
  const pct = $derived(((v - min) / (max - min)) * 100);
  const clamp = (x: number) => Math.min(max, Math.max(min, Math.round(x / step) * step));

  function fromNumberBox(e: Event) {
    const x = clamp(+(e.currentTarget as HTMLInputElement).value || min);
    v = x;
    oninput?.(x);
    onchange?.(x);
  }
</script>

<div class="slider" class:disabled>
  <div class="slider-row">
    <input type="range" {min} {max} {step} aria-label={label} {disabled} bind:value={v} style:--pct="{pct}%"
      oninput={() => oninput?.(v)} onchange={() => onchange?.(v)} />
    <label class="num-wrap">
      <input type="number" class="num" {min} {max} {step} aria-label="{label} value" {disabled}
        value={v.toFixed(decimals)} onchange={fromNumberBox} />
      {#if unit}<span class="unit">{unit}</span>{/if}
    </label>
  </div>
  {#if ends}<div class="slider-ends"><span>{ends[0]}</span><span>{ends[1]}</span></div>{/if}
</div>
