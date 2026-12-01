<script lang="ts">
  import { toasts } from "../lib/toasts.svelte";
</script>

<div class="toasts" aria-live="polite">
  {#each toasts as t (t.id)}
    <div class="toast {t.kind}" class:out={t.leaving} role={t.kind === "error" ? "alert" : "status"}>{t.message}</div>
  {/each}
</div>
