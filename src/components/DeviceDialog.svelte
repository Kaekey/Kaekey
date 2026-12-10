<script lang="ts">
  import { DRIVERS, isHardware, type DriverEntry, type PairedDevice } from "../lib/drivers/registry";
  import { desktop } from "../lib/platform";
  import { app } from "../lib/state.svelte";
  import Icon from "./Icon.svelte";

  let dialog: HTMLDialogElement;
  const hardware = DRIVERS.filter((d) => d.id !== "demo");
  const demo = DRIVERS.find((d) => d.id === "demo")!;
  let paired = $state<{ entry: DriverEntry; device: PairedDevice }[]>([]);
  let scanned = $state(false);

  $effect(() => {
    if (app.deviceDialogOpen && !dialog.open) {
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
</script>

<dialog bind:this={dialog} aria-labelledby="device-dialog-title" onclose={() => (app.deviceDialogOpen = false)}>
  <form method="dialog" class="dialog-head">
    <h2 id="device-dialog-title">Devices</h2>
    <button class="icon-btn" aria-label="Close"><Icon name="close" /></button>
  </form>
  <div class="dialog-body">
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

    <h3 class="section-title">Demo devices</h3>
    <div class="device-list">
      {#each app.defs as def (def.id)}
        <button class="device-row" class:current={app.def?.id === def.id && app.driverEntry?.id === "demo"}
          onclick={async () => { app.deviceDialogOpen = false; await app.connectDemo(demo, def); }}>
          <Icon name="keyboard" />
          <span class="grow"><strong>{def.name}</strong>
            <small class="muted">{demo.label} · {def.layout.flat().length} keys</small></span>
        </button>
      {/each}
    </div>
  </div>
</dialog>
