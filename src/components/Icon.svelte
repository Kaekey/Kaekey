<script lang="ts">
  import { ICONS, type IconName } from "../lib/icons";
  let { name, big = false }: { name: IconName; big?: boolean } = $props();
</script>

<span class="icon" class:big aria-hidden="true">{@html ICONS[name]}</span>
