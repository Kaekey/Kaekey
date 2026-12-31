<script lang="ts">
  import { DRIVERS, isHardware, type DriverEntry, type PairedDevice } from "../lib/drivers/registry";
  import { desktop } from "../lib/platform";
  import { app } from "../lib/state.svelte";
  import type { KeyboardDefinition } from "../lib/types";
  import DemoDevicePicker from "./DemoDevicePicker.svelte";
  import Icon from "./Icon.svelte";

  type DialogTab = "hardware" | "demo";

  let dialog: HTMLDialogElement;
  const hardware = DRIVERS.filter((d) => d.id !== "demo");
  const demo = DRIVERS.find((d) => d.id === "demo")!;
  let paired = $state<{ entry: DriverEntry; device: PairedDevice }[]>([]);
  let scanned = $state(false);
  let activeTab = $state<DialogTab>("hardware");

  $effect(() => {
    if (app.deviceDialogOpen && !dialog.open) {
      activeTab = app.driverEntry?.id === "demo" ? "demo" : "hardware";
      dialog.showModal();
      refreshPaired();
    }
    if (!app.deviceDialogOpen && dialog.open) dialog.close();
  });

  // Desktop: no browser picker, so keep the list of plugged-in keyboards current while open.
  $effect(() => {
    if (!desktop || !app.deviceDialogOpen) return;
    const timer = setInterval(refreshPaired, 1500);
    return () => clearInterval(timer);
  });

  let refreshing = false;
  async function refreshPaired() {
    if (refreshing) return;
    refreshing = true;
    try {
      const lists = await Promise.all(DRIVERS.filter((e) => e.paired && e.supported())
        .map(async (entry) => (await entry.paired!(app.defs).catch(() => [])).map((device) => ({ entry, device }))));
      if (!app.deviceDialogOpen) return;
      paired = lists.flat();
      scanned = true;
    } finally {
      refreshing = false;
    }
  }

  function pick(entry: DriverEntry) {
    app.deviceDialogOpen = false;
    app.connectRequest(entry); // opens the browser's device picker (needs this click)
  }

  async function pickDemo(def: KeyboardDefinition) {
    app.deviceDialogOpen = false;
    await app.connectDemo(demo, def);
  }

  function onBackdropClick(e: MouseEvent) {
    if (e.target === dialog) app.deviceDialogOpen = false;
  }
</script>

<dialog
  bind:this={dialog}
  class="device-dialog"
  aria-labelledby="device-dialog-title"
  onclose={() => (app.deviceDialogOpen = false)}
  onclick={onBackdropClick}
>
  <div class="device-dialog-shell">
    <form method="dialog" class="dialog-head">
      <h2 id="device-dialog-title">Devices</h2>
      <button class="icon-btn" aria-label="Close"><Icon name="close" /></button>
    </form>

    <div class="dialog-tabs" role="tablist" aria-label="Device source">
      <button
        type="button"
        role="tab"
        id="tab-hardware"
        class="dialog-tab"
        class:active={activeTab === "hardware"}
        aria-selected={activeTab === "hardware"}
        aria-controls="panel-hardware"
        onclick={() => (activeTab = "hardware")}
      >
        <span>Hardware</span>
        {#if paired.length > 0}
          <span class="tab-live-dot" aria-hidden="true"></span>
          <span class="tab-count">{paired.length}</span>
        {/if}
      </button>
      <button
        type="button"
        role="tab"
        id="tab-demo"
        class="dialog-tab"
        class:active={activeTab === "demo"}
        aria-selected={activeTab === "demo"}
        aria-controls="panel-demo"
        onclick={() => (activeTab = "demo")}
      >
        <span>Demo devices</span>
        {#if app.defs.length > 0}
          <span class="tab-count">{app.defs.length}</span>
        {/if}
      </button>
    </div>

    {#if activeTab === "hardware"}
      <div id="panel-hardware" role="tabpanel" aria-labelledby="tab-hardware" class="device-panel device-panel-hw">
        {#if !desktop}
          <h3 class="section-title">Connect a keyboard</h3>
          <div class="device-list">
            {#each hardware as d (d.id)}
              {@const ready = isHardware(d) && d.supported()}
              <button class="device-row" disabled={!ready || app.connecting} onclick={() => pick(d)}>
                <Icon name="plug" />
                <span class="grow"><strong>{d.label}</strong><small class="muted">{d.description}</small></span>
                {#if !isHardware(d)}<span class="badge todo">Soon</span>
                {:else if !d.supported()}<span class="badge todo">Not in this browser</span>{/if}
              </button>
            {/each}
          </div>
          {#if hardware.some((d) => isHardware(d) && !d.supported())}
            <p class="muted small">This browser has no WebHID. Use Chrome, Edge or another Chromium-based browser over HTTPS or localhost.</p>
          {/if}
        {/if}

        {#if desktop}
          <h3 class="section-title">Keyboards</h3>
          {#if scanned && !paired.length}
            <p class="muted small">No supported keyboard found. Plug one in (or its 2.4 GHz dongle) and it shows up here.
              On Linux, Kaekey also needs access to the keyboard's <code>/dev/hidraw*</code> device (a udev rule; the
              .deb and .rpm packages install one).</p>
          {/if}
        {/if}
        {#if paired.length}
          {#if !desktop}<h3 class="section-title">Paired keyboards</h3>{/if}
          <div class="device-list">
            {#each paired as { entry, device }, i (i)}
              <button class="device-row" class:current={app.def?.id === device.def.id && app.driverEntry?.id === entry.id}
                disabled={app.connecting}
                onclick={async () => { app.deviceDialogOpen = false; await app.connectPaired(entry, device); }}>
                <Icon name="keyboard" />
                <span class="grow"><strong>{device.label}</strong><small class="muted">{entry.label}</small></span>
              </button>
            {/each}
          </div>
        {/if}

        {#if app.defs.length > 0}
          <div class="demo-handoff">
            <span class="muted small">No keyboard plugged in? Try a simulated board.</span>
            <button type="button" class="btn small" onclick={() => (activeTab = "demo")}>
              Browse demo devices
            </button>
          </div>
        {/if}
      </div>
    {:else}
      <div id="panel-demo" role="tabpanel" aria-labelledby="tab-demo" class="device-panel device-panel-demo">
        <DemoDevicePicker
          defs={app.defs}
          currentDefId={app.driverEntry?.id === "demo" ? (app.def?.id ?? null) : null}
          disabled={app.connecting}
          active={app.deviceDialogOpen && activeTab === "demo"}
          onselect={pickDemo}
        />
      </div>
    {/if}
  </div>
</dialog>

<style>
  dialog.device-dialog {
    width: min(680px, calc(100vw - 24px));
    max-height: min(84vh, 720px);
    overflow: hidden;
  }
  dialog.device-dialog[open] {
    display: flex;
    flex-direction: column;
  }

  .device-dialog-shell {
    display: flex;
    flex-direction: column;
    min-height: 0;
    flex: 1 1 auto;
    overflow: hidden;
  }

  .device-dialog-shell > .dialog-head {
    flex: none;
  }

  .dialog-tabs {
    display: flex;
    gap: 4px;
    padding: 8px 18px 0;
    border-bottom: 1px solid var(--line);
    flex: none;
  }

  .dialog-tab {
    display: inline-flex;
    align-items: center;
    gap: 7px;
    padding: 8px 12px 10px;
    border: 0;
    border-bottom: 2px solid transparent;
    margin-bottom: -1px;
    background: none;
    color: var(--muted);
    font-size: 14px;
    font-weight: 500;
    cursor: pointer;
    white-space: nowrap;
    transition: color .12s, border-color .12s;
  }
  .dialog-tab:hover {
    color: var(--text);
  }
  .dialog-tab.active {
    color: var(--text);
    font-weight: 600;
    border-bottom-color: var(--accent);
  }

  .tab-live-dot {
    width: 7px;
    height: 7px;
    border-radius: 50%;
    background: var(--ok);
    flex: none;
  }

  .tab-count {
    font-size: 12px;
    color: var(--muted);
    font-variant-numeric: tabular-nums;
  }
  .dialog-tab.active .tab-count {
    color: var(--text);
  }

  .device-panel {
    padding: 14px 18px 18px;
    min-height: 0;
    flex: 1 1 auto;
  }

  .device-panel-hw {
    display: grid;
    align-content: start;
    gap: 10px;
    overflow-y: auto;
  }
  .device-panel-hw .section-title:first-child {
    margin-top: 0;
  }

  .device-panel-demo {
    display: flex;
    flex-direction: column;
    overflow: hidden;
  }

  .demo-handoff {
    display: flex;
    align-items: center;
    justify-content: space-between;
    flex-wrap: wrap;
    gap: 10px;
    margin-top: 6px;
    padding-top: 12px;
    border-top: 1px solid color-mix(in oklab, var(--line) 75%, transparent);
  }

  @media (max-width: 520px) {
    .dialog-tabs {
      padding: 6px 14px 0;
    }
    .device-panel {
      padding: 12px 14px 16px;
    }
  }
</style>
