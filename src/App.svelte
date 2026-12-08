<script lang="ts">
  import DeviceDialog from "./components/DeviceDialog.svelte";
  import EmptyState from "./components/EmptyState.svelte";
  import Icon from "./components/Icon.svelte";
  import Keyboard from "./components/Keyboard.svelte";
  import Toasts from "./components/Toasts.svelte";
  import { APPEARANCE_CSS_KEYS, computeAppearance } from "./lib/appearance";
  import { isAbortError } from "./lib/drivers/base";
  import { DRIVERS } from "./lib/drivers/registry";
  import { keyGroupsFor, matchingSettingKeys, type MatchScope } from "./lib/key-groups";
  import { pwa } from "./lib/pwa.svelte";
  import { route } from "./lib/router.svelte";
  import { app } from "./lib/state.svelte";
  import { toast } from "./lib/toasts.svelte";
  import { NAV_GROUPS, PAGES } from "./pages";

  const page = $derived(PAGES.find((p) => p.id === route.id) ?? PAGES[0]);
  const showKeyboard = $derived(app.connected && page.keyboard !== "hidden");
  const rail = $derived(page.id === "settings" || page.id === "help" ? page.id : "keyboard");
  const keyGroups = $derived(app.def ? keyGroupsFor(app.def) : []);
  const matchScope = $derived<MatchScope>(
    page.id === "switches" ? "switch"
    : page.id === "rapid" ? "rt"
    : page.id === "actuation" ? "actuation"
    : "all",
  );
  const matchScopeTitle = $derived(
    matchScope === "switch" ? "Select all keys using the same switch type as the selected key"
    : matchScope === "rt" ? "Select all keys with the same Rapid Trigger settings"
    : matchScope === "actuation" ? "Select all keys with the same actuation & deadzone settings"
    : "Select all keys sharing actuation, Rapid Trigger & switch settings",
  );

  function isGroupActive(keys: string[]) {
    return keys.length > 0 && keys.every((id) => app.selection.has(id));
  }

  function pickGroup(keys: string[], additive: boolean) {
    const allIn = keys.every((id) => app.selection.has(id));
    if (additive) {
      if (allIn) for (const id of keys) app.selection.delete(id);
      else for (const id of keys) app.selection.add(id);
      return;
    }
    const exactOnly = allIn && app.selection.size === keys.length;
    app.selection.clear();
    if (!exactOnly) for (const id of keys) app.selection.add(id);
  }

  function invertSelection() {
    if (!app.def) return;
    const prev = new Set(app.selection);
    app.selection.clear();
    for (const k of app.def.layout.flat()) {
      if (!prev.has(k.id)) app.selection.add(k.id);
    }
  }

  function selectSameSettings() {
    const ref = [...app.selection][0];
    if (!ref || !app.settings) return;
    const matches = matchingSettingKeys(app.settings, ref, matchScope);
    app.selection.clear();
    for (const id of matches) app.selection.add(id);
  }

  // Boot: definitions, then auto-connect the last or only granted keyboard.
  $effect(() => {
    void app.loadDefinitions().then(() => app.autoConnectPaired(DRIVERS, { reason: "boot" }));
  });

  // Auto-connect when an already-granted WebHID keyboard is plugged back in.
  $effect(() => {
    const hid = navigator.hid;
    if (!hid) return;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const onConnect = () => {
      if (timer !== undefined) clearTimeout(timer);
      timer = setTimeout(() => {
        timer = undefined;
        if (app.defs.length) void app.autoConnectPaired(DRIVERS, { reason: "plug" });
      }, 300);
    };
    hid.addEventListener("connect", onConnect);
    return () => {
      if (timer !== undefined) clearTimeout(timer);
      hid.removeEventListener("connect", onConnect);
    };
  });

  // Warn before closing the tab while a flash write is still in progress.
  $effect(() => {
    if (app.writesInFlight <= 0) return;
    const onBeforeUnload = (e: BeforeUnloadEvent) => {
      e.preventDefault();
      e.returnValue = "";
    };
    window.addEventListener("beforeunload", onBeforeUnload);
    return () => window.removeEventListener("beforeunload", onBeforeUnload);
  });

  // Track OS color scheme when theme === "system" so surface presets stay in sync.
  let systemLight = $state(
    typeof window !== "undefined" && window.matchMedia?.("(prefers-color-scheme: light)").matches,
  );
  $effect(() => {
    const mq = window.matchMedia?.("(prefers-color-scheme: light)");
    if (!mq) return;
    systemLight = mq.matches;
    const onChange = (e: MediaQueryListEvent) => { systemLight = e.matches; };
    mq.addEventListener("change", onChange);
    return () => mq.removeEventListener("change", onChange);
  });

  // Theme + accent/surface custom properties on <html>.
  $effect(() => {
    const root = document.documentElement;
    if (app.theme === "system") delete root.dataset.theme;
    else root.dataset.theme = app.theme;

    const effectiveMode: "dark" | "light" = app.theme === "system" ? (systemLight ? "light" : "dark") : app.theme;
    app.effectiveTheme = effectiveMode;
    const resolved = computeAppearance(app.appearance, effectiveMode);
    for (const key of APPEARANCE_CSS_KEYS) {
      const val = resolved.vars[key];
      if (val) root.style.setProperty(key, val);
      else root.style.removeProperty(key);
    }
    if (resolved.forcedScheme) root.style.colorScheme = resolved.forcedScheme;
    else root.style.removeProperty("color-scheme");

    const meta = document.querySelector<HTMLMetaElement>('meta[name="theme-color"]');
    if (meta) meta.content = resolved.themeColor;
  });

  // Selection only makes sense on "select" pages.
  $effect(() => { if (page.keyboard !== "select") app.selection.clear(); });

  // Live telemetry while a live page is open (~30 Hz wired, ~8 Hz on 2.4 GHz wireless,
  // strictly non-overlapping so slower HID/2.4G transports never build a backlog).
  $effect(() => {
    const driver = app.driver;
    if (!driver || app.connecting || !page.live || !driver.has("telemetry")) return;
    const pollMs = driver.wireless ? 120 : 33;
    const ac = new AbortController();
    let timer: ReturnType<typeof setTimeout> | undefined;
    let consecutiveErrors = 0;
    const tick = async () => {
      if (ac.signal.aborted) return;
      try {
        const frame = await driver.telemetry(ac.signal);
        if (ac.signal.aborted) return;
        app.telemetry = frame;
        consecutiveErrors = 0;
        timer = setTimeout(tick, pollMs);
      } catch (e) {
        if (ac.signal.aborted || isAbortError(e)) return;
        consecutiveErrors += 1;
        if (consecutiveErrors >= 3) {
          toast(`Live data stopped: ${(e as Error).message}`, "error");
          return;
        }
        timer = setTimeout(tick, 250);
      }
    };
    tick();
    return () => {
      ac.abort();
      if (timer !== undefined) clearTimeout(timer);
    };
  });

  // Gentle periodic battery/charging refresh for 2.4 GHz wireless receivers (dongle-local 0xF7,
  // zero RF traffic to the keyboard) every 45 s and when returning to the browser tab.
  $effect(() => {
    const driver = app.driver;
    if (!driver || app.connecting || !driver.wireless) return;
    const ac = new AbortController();
    let inFlight = false;
    const pollBattery = async () => {
      if (ac.signal.aborted || inFlight || document.visibilityState !== "visible") return;
      inFlight = true;
      try {
        await driver.refreshStatus(ac.signal);
        if (!ac.signal.aborted && app.driver === driver) app.refreshInfo();
      } catch {
        // Silent: transient HID busy or disconnect will be handled by active operations.
      } finally {
        inFlight = false;
      }
    };
    const interval = setInterval(pollBattery, 45_000);
    const onVis = () => { if (document.visibilityState === "visible") void pollBattery(); };
    document.addEventListener("visibilitychange", onVis);
    return () => {
      ac.abort();
      clearInterval(interval);
      document.removeEventListener("visibilitychange", onVis);
    };
  });

  const batteryRaw = $derived(app.deviceInfo.Battery ?? null);
  const batteryPct = $derived.by(() => {
    if (!batteryRaw) return null;
    const m = batteryRaw.match(/(\d+)/);
    return m ? Number(m[1]) : null;
  });
  const batteryCharging = $derived(!!batteryRaw && /charg/i.test(batteryRaw));
  const connectionInfo = $derived(app.deviceInfo.Connection ?? null);
  const connectionBadge = $derived(connectionInfo ? (/dongle|2\.4/i.test(connectionInfo) ? "2.4G" : "USB") : null);
  const batteryTone = $derived(
    batteryPct == null ? "" : (batteryPct <= 15 ? "low" : (batteryPct <= 35 ? "mid" : "good")),
  );
  const lastUndoLabel = $derived(app.past.at(-1)?.label ?? null);

  function shortcuts(e: KeyboardEvent) {
    if (!(e.ctrlKey || e.metaKey) || e.altKey) return;
    const t = e.target as HTMLElement;
    if (t.closest("input, textarea, select, [contenteditable]")) return; // keep native text undo
    const k = e.key.toLowerCase();
    if (k === "z" && !e.shiftKey) { e.preventDefault(); app.undo(); }
    else if ((k === "z" && e.shiftKey) || k === "y") { e.preventDefault(); app.redo(); }
  }
</script>

<svelte:window onkeydown={shortcuts} />

<div class="app" class:nav-collapsed={app.navCollapsed}>
  <nav class="rail" aria-label="Main">
    <div class="logo" aria-label="Viber"><span>V</span></div>
    <a class="rail-btn" class:active={rail === "keyboard"} href="#/quick"><Icon name="keyboard" /><span>Keyboard</span></a>
    <a class="rail-btn" class:active={rail === "settings"} href="#/settings"><Icon name="settings" /><span>Settings</span></a>
    <div class="rail-spacer"></div>
    <a class="rail-btn" class:active={rail === "help"} href="#/help"><Icon name="help" /><span>Help</span></a>
  </nav>

  <aside class="sidebar" aria-label="Keyboard configuration">
    <div class="sidebar-head">
      <span class="sidebar-title">Configuration</span>
      <button class="icon-btn collapse" aria-label={app.navCollapsed ? "Expand sidebar" : "Collapse sidebar"}
        onclick={() => app.toggleNav()}><Icon name="sidebar" /></button>
    </div>
    <button class="device-card" class:connected={app.connected} aria-haspopup="dialog"
      onclick={() => (app.deviceDialogOpen = true)}>
      <span class="device-thumb" aria-hidden="true"><span></span><span></span><span></span></span>
      <span class="device-text">
        <small class="muted">{app.connected ? app.driverEntry?.label : "Choose a device"}</small>
        <strong>{app.def?.name ?? "No keyboard"}</strong>
      </span>
      <span class="chev" aria-hidden="true"><Icon name="chevron" /></span>
    </button>
    <div class="nav">
      {#each NAV_GROUPS as group}
        <div class="nav-group">
          <p class="nav-title">{group}</p>
          {#each PAGES.filter((p) => p.group === group && (!p.visible || p.visible())) as p (p.id)}
            <a href="#/{p.id}" class="nav-item" class:active={page.id === p.id}><Icon name={p.icon} /><span>{p.title}</span></a>
          {/each}
        </div>
      {/each}
    </div>
    <div class="sidebar-foot-wrap">
      {#if pwa.canInstall && !pwa.installed}
        <button type="button" class="btn small sidebar-install" onclick={() => pwa.install()}>
          <Icon name="download" /><span>Install offline app</span>
        </button>
      {/if}
      <p class="sidebar-foot muted">Viber{pwa.offlineReady ? " · offline ready" : ""}</p>
    </div>
  </aside>

  <main class="main">
    <header class="topbar">
      {#if app.profiles}
        <label class="profile">
          <span class="profile-dot" aria-hidden="true"></span>
          <select aria-label="Active profile" value={app.profiles.active}
            onchange={(e) => app.switchProfile(+e.currentTarget.value)}>
            {#each app.profiles.names as _, i}<option value={i}>{app.profileName(i)}</option>{/each}
          </select>
        </label>
      {:else}
        <span class="profile muted"><span class="profile-dot" aria-hidden="true"></span>{app.connected ? "Single profile" : "—"}</span>
      {/if}
      <div class="topbar-actions">
        {#if app.connected && app.save.state !== "idle"}
          <div class="save-pill {app.save.state}" role="status" aria-live="polite"
            title={app.save.state === "error"
              ? `${app.save.label ?? "Write"} failed: ${app.save.error ?? "unknown error"}`
              : app.save.state === "writing"
                ? `Writing to keyboard${app.save.label ? `: ${app.save.label}` : "…"}`
                : `Saved to keyboard${app.save.label ? `: ${app.save.label}` : ""}`}>
            {#if app.save.state === "writing"}
              <span class="save-dot" aria-hidden="true"></span>
              <span>Writing…</span>
            {:else if app.save.state === "saved"}
              <Icon name="check" />
              <span>Saved to keyboard</span>
            {:else}
              <Icon name="alert" />
              <span>Save failed</span>
              {#if app.save.retry}
                <button type="button" class="save-retry" onclick={() => app.save.retry?.()}>Retry</button>
              {/if}
              <button type="button" class="save-dismiss" aria-label="Dismiss save error" onclick={() => app.dismissSaveError()}>×</button>
            {/if}
          </div>
        {/if}
        {#if app.connected && (batteryPct != null || connectionBadge)}
          <a class="status-pill {batteryTone}" href="#/settings"
            title={[connectionInfo, batteryRaw ? `Battery ${batteryRaw}` : null].filter(Boolean).join(" · ")}>
            {#if batteryPct != null}
              <Icon name="battery" />
              <span>{batteryPct}%{batteryCharging ? " ⚡" : ""}</span>
            {/if}
            {#if connectionBadge}
              <span class="status-conn">{connectionBadge}</span>
            {/if}
          </a>
        {/if}
        <button class="btn small ghost undo-btn" aria-label="Undo" disabled={!app.past.length} onclick={() => app.undo()}
          title={lastUndoLabel ? `Undo: ${lastUndoLabel} (Ctrl+Z)` : "Nothing to undo"}>
          <Icon name="undo" />
          {#if app.past.length}<span>Undo ({app.past.length})</span>{/if}
        </button>
        <button class="icon-btn" aria-label="Redo" disabled={!app.future.length} onclick={() => app.redo()}
          title={app.future.length ? `Redo: ${app.future.at(-1)!.label} (Ctrl+Shift+Z)` : "Nothing to redo"}><Icon name="redo" /></button>
        {#if app.connected}<button class="btn ghost" onclick={() => app.disconnect()}>Disconnect</button>{/if}
      </div>
    </header>

    {#if showKeyboard && app.def}
      <section class="kb-area" aria-label="Keyboard">
        <Keyboard def={app.def} overlay={page.overlay} mode={page.keyboard === "select" ? "select" : "view"} />
        {#if page.keyboard === "select" && keyGroups.length}
          <div class="select-bar" role="toolbar" aria-label="Quick key selection">
            {#each keyGroups as grp (grp.id)}
              <button type="button" class="sel-chip" class:active={isGroupActive(grp.keys)}
                title="Select {grp.label} ({grp.keys.length} keys · Shift+click to add/remove)"
                onclick={(e) => pickGroup(grp.keys, e.shiftKey)}>{grp.label}</button>
            {/each}
            <span class="select-sep" aria-hidden="true"></span>
            <button type="button" class="sel-chip" disabled={!app.selection.size || !app.settings}
              title={matchScopeTitle} onclick={selectSameSettings}>Same settings</button>
            <button type="button" class="sel-chip" disabled={!app.selection.size}
              title="Invert current selection" onclick={invertSelection}>Invert</button>
          </div>
        {/if}
      </section>
    {/if}

    <div class="page-head">
      <h2>{page.title}</h2>
      {#if showKeyboard && page.keyboard === "select"}
        <div class="row gap">
          {#if app.selection.size}
            <span class="muted small">{app.selection.size} selected</span>
          {:else}
            <span class="muted small">Click or drag box to select</span>
          {/if}
          <button class="btn small" onclick={() => app.selectAll()}>Select all</button>
          <button class="btn small ghost" disabled={!app.selection.size} onclick={() => app.selection.clear()}>Clear</button>
        </div>
      {/if}
    </div>

    {#if app.defsError}
      <EmptyState icon="info" title="Couldn't load keyboard definitions" text={app.defsError} />
    {:else if !app.connected && page.keyboard !== "hidden"}
      <EmptyState icon="keyboard" title="No keyboard connected"
        text="Connect your keyboard (Chrome, Edge or another Chromium browser), or pick a demo device to explore.">
        <button class="btn primary" onclick={() => (app.deviceDialogOpen = true)}>Choose a device</button>
      </EmptyState>
    {:else}
      {#key page.id}<page.component />{/key}
    {/if}
  </main>
</div>

<DeviceDialog />
<Toasts />
