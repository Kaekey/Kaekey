<script lang="ts">
  import { FEATURES } from "../lib/drivers/base";
  import { app } from "../lib/state.svelte";

  const todo = Object.entries(FEATURES).filter(([, f]) => f.todo);
  const missing = $derived(app.driver ? Object.entries(FEATURES).filter(([id]) => !app.driver!.has(id as keyof typeof FEATURES)) : []);
</script>

<div class="help-wrap">
  <section class="help-group">
    <h3>Quick reference</h3>
    <div class="help-list">
      <div class="help-row">
        <span class="help-key">Connect a board</span>
        <span class="help-val">Pick your keyboard from the device switcher in the sidebar. Demo devices work without hardware.</span>
      </div>
      <div class="help-row">
        <span class="help-key">Select keys</span>
        <span class="help-val">Click a key, drag across the layout to marquee-select, or use the quick group links below the board.</span>
      </div>
      <div class="help-row">
        <span class="help-key">Save &amp; undo</span>
        <span class="help-val">Changes write directly to the keyboard as you edit. Press <kbd>Ctrl+Z</kbd> to undo or <kbd>Ctrl+Y</kbd> to redo.</span>
      </div>
    </div>
  </section>

  {#if todo.length || missing.length}
    <section class="help-group">
      <h3>Board feature support</h3>
      <div class="help-list">
        {#if todo.length}
          {#each todo as [id, f]}
            <div class="help-row">
              <span class="help-key">{f.label}</span>
              <span class="help-val"><code>{id}</code></span>
            </div>
          {/each}
        {/if}
        {#if missing.length}
          <div class="help-row">
            <span class="help-key">Not available on {app.def?.name}</span>
            <span class="help-val">{missing.map(([, f]) => f.label).join(", ")}</span>
          </div>
        {/if}
      </div>
    </section>
  {/if}
</div>

<style>
  .help-wrap {
    max-width: 740px;
    display: grid;
    gap: 20px;
  }
  .help-group {
    display: grid;
    gap: 8px;
  }
  .help-group h3 {
    font-size: 13.5px;
    font-weight: 600;
    color: var(--muted);
  }
  .help-list {
    background: var(--panel);
    border: 1px solid color-mix(in oklab, var(--line) 75%, transparent);
    border-radius: var(--radius);
    overflow: hidden;
  }
  .help-row {
    display: grid;
    grid-template-columns: 160px minmax(0, 1fr);
    gap: 12px;
    padding: 13px 16px;
    font-size: 13.5px;
  }
  .help-row + .help-row {
    border-top: 1px solid color-mix(in oklab, var(--line) 70%, transparent);
  }
  .help-key {
    font-weight: 550;
    color: var(--text);
  }
  .help-val {
    color: var(--muted);
  }
  .help-val kbd {
    font: 600 12px/1 var(--mono);
    padding: 2px 5px;
    border-radius: var(--radius-xs);
    border: 1px solid var(--line);
    background: var(--panel-2);
    color: var(--text);
  }
  @media (max-width: 640px) {
    .help-row {
      grid-template-columns: 1fr;
      gap: 4px;
    }
  }
</style>
