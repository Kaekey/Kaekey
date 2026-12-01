<script lang="ts">
  let { checked = false, disabled = false, label, onchange }: {
    checked?: boolean; disabled?: boolean; label: string; onchange?: (on: boolean) => void;
  } = $props();
</script>

<input type="checkbox" role="switch" class="switch" aria-label={label} {checked} {disabled}
  onchange={(e) => onchange?.(e.currentTarget.checked)} />
