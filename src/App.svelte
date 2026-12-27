<script lang="ts">
  import DeviceDialog from "./components/DeviceDialog.svelte";
  import EmptyState from "./components/EmptyState.svelte";
  import Icon from "./components/Icon.svelte";
  import Keyboard from "./components/Keyboard.svelte";
  import Toasts from "./components/Toasts.svelte";
  import { APPEARANCE_CSS_KEYS, computeAppearance } from "./lib/appearance";
  import { isAbortError } from "./lib/drivers/base";
  import { DRIVERS, watchHidPlugIn } from "./lib/drivers/registry";
  import { keyGroupsFor, matchingSettingKeys, type MatchScope } from "./lib/key-groups";
  import { resolveSwitchDisplay, SWITCH_VIEW_OPTIONS } from "./lib/key-meta";
  import { desktop, onQuitRequested, RELEASES_URL, setCloseToTray, setTrayStatus } from "./lib/platform";
  import { route } from "./lib/router.svelte";
  import { app } from "./lib/state.svelte";
  import { toast } from "./lib/toasts.svelte";
  import { NAV_GROUPS, PAGES } from "./pages";

  const page = $derived(PAGES.find((p) => p.id === route.id) ?? PAGES[0]);
  const showKeyboard = $derived(app.connected && page.keyboard !== "hidden");
  const hasSwitchView = $derived(
    app.connected && (app.driver?.switchTypes.length ?? 0) > 0,
  );
  const switchDisplay = $derived(resolveSwitchDisplay(app.switchView, hasSwitchView, page.id));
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

  // Desktop: before quitting, stop any live effect and give the keyboard its own lighting back,
  // or it stays frozen on the last live frame (Caps Lock indicator included).
  $effect(() => onQuitRequested(async () => {
    await app.liveStop?.().catch(() => undefined);
    const d = app.driver;
    if (d?.has("rgb_live")) await d.rgbLiveRelease().catch(() => undefined);
  }));

  // Desktop: tray behaviour and the tray menu's status line follow the app state.
  $effect(() => setCloseToTray(app.closeToTray));
  $effect(() => setTrayStatus(app.connected && app.def ? app.def.name : "No keyboard connected"));

  // Auto-connect when a keyboard is plugged in (in the browser: one granted before).
  $effect(() => {
    let timer: ReturnType<typeof setTimeout> | undefined;
    const onConnect = () => {
      if (timer !== undefined) clearTimeout(timer);
      timer = setTimeout(() => {
        timer = undefined;
        if (app.defs.length) void app.autoConnectPaired(DRIVERS, { reason: "plug" });
      }, 300);
    };
    const stop = watchHidPlugIn(() => app.defs, onConnect);
    return () => {
      if (timer !== undefined) clearTimeout(timer);
      stop();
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
    if (resolved.gradients) root.dataset.gradients = "on";
    else delete root.dataset.gradients;

    const meta = document.querySelector<HTMLMetaElement>('meta[name="theme-color"]');
    if (meta) meta.content = resolved.themeColor;
  });

  // Selection only makes sense on "select" pages.
  $effect(() => { if (page.keyboard !== "select") app.selection.clear(); });

  // Live telemetry while a live page is open. Uses deadline-based pacing (non-overlapping so
  // slower transports never queue up) and single-page focused polling on Key Tester for high Hz.
  $effect(() => {
    const driver = app.driver;
    const isTester = page.id === "tester";
    if (!driver || app.connecting || !page.live || !driver.has("telemetry")) return;
    const pollMs = isTester
      ? (driver.wireless ? 30 : 4)
      : (driver.wireless ? 100 : 16);
    const ac = new AbortController();
    let timer: ReturnType<typeof setTimeout> | undefined;
    let consecutiveErrors = 0;
    let lastFullScan = 0;
    const tick = async () => {
      if (ac.signal.aborted) return;
      const started = performance.now();
      const focus = isTester ? app.telemetryFocus : null;
      // Never switch pages mid-press (prevents page-switch stalls/bleed on held keys).
      // While idle: locked keys refresh the full board sparingly; unlocked auto-follow scans quickly.
      const useFocus = !!focus && (
        focus.active ||
        (started - lastFullScan < (focus.locked ? 1500 : 100))
      );
      try {
        const frame = await driver.telemetry(ac.signal, useFocus ? focus.keyId : undefined);
        if (ac.signal.aborted) return;
        const now = performance.now();
        if (!useFocus) lastFullScan = now;
        if (Object.keys(frame).length > 0) {
          app.emitTelemetry(frame, now, useFocus);
          app.telemetry = useFocus ? { ...app.telemetry, ...frame } : frame;
        }
        consecutiveErrors = 0;
        const waitMs = Math.max(0, pollMs - (now - started));
        timer = setTimeout(tick, waitMs);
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
  // zero RF traffic to the keyboard) every 45 s and when returning to the tab or window.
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
  <aside class="sidebar" aria-label="Navigation">
    <div class="sidebar-head">
      <a class="brand" href="#/quick" aria-label="Kaekey">
        <span class="logo" aria-hidden="true"><svg viewBox="121 121 270 270"><path d="M302.1 216.9C313.4 229.7 327.1 247.3 332.6 258.8L358.8 243.2C352.3 231.5 338 215 326.5 203ZM183.8 203.7C178.6 216.3 167.1 231 154 239.5C160.1 243.6 170.1 251.9 175.8 257.5C190.5 246.9 204.2 229.1 213.1 211.5ZM239.4 152.6V169.8H158.8V198.7H225.1C224.8 214.7 220.7 234.3 196.6 248.6C202.3 252.5 210.5 259.7 216.1 265.8C203.3 278.2 184.7 289.2 158.2 297.3C164.7 302 173.8 313.3 177.7 320.7C189.2 316.2 199.4 311.4 208.5 306.2C213.1 311.4 218.1 316.4 223.5 320.7C202 326.1 177.5 329.4 151 330.9C156.4 337.7 163.4 351.6 165.8 359.4C197.9 356.1 228.5 350.3 254.8 340C278.3 350.5 306.9 356.1 342.5 358.5C346.4 349.8 354.5 336.1 361 328.8C334.3 327.9 311.1 325.5 291.3 320.9C306.5 310.3 319.1 297 328.2 280.5L307.6 267.1L302.4 268.2H252.9L257.8 261.6V262.1C270.2 262.1 280.2 261.9 288.5 257.5C297.2 253.2 298.9 245.8 298.9 233V198.7H353.4V169.8H272V152.6ZM268.3 198.7V232.1C268.3 234.3 267.6 234.7 265.2 234.7C262.8 234.7 255 234.7 249.2 234.5C252.4 241.2 255.7 250.6 257.2 258.4L237.4 254.5C251.8 236.9 254.2 216 254.4 198.7ZM234 292.7H280.6C273.9 299 265.9 304.2 256.8 308.8C247.9 304.2 240.3 299 234 292.7Z" fill="currentColor"/></svg></span>
        <span class="brand-name">Kaekey</span>
      </a>
      <div class="sidebar-head-actions">
        <a class="icon-btn mobile-only" class:active={page.id === "settings"} href="#/settings" aria-label="Settings"><Icon name="settings" /></a>
        <a class="icon-btn mobile-only" class:active={page.id === "help"} href="#/help" aria-label="Help"><Icon name="help" /></a>
        <button class="icon-btn collapse" aria-label="Collapse sidebar" onclick={() => app.toggleNav()}><Icon name="sidebar" /></button>
      </div>
    </div>

    <button class="device-card" class:connected={app.connected} aria-haspopup="dialog"
      onclick={() => (app.deviceDialogOpen = true)}>
      <span class="device-state" aria-hidden="true"></span>
      <span class="device-text">
        <strong>{app.def?.name ?? "No keyboard"}</strong>
        <small class="muted">{app.connected ? app.driverEntry?.label : "Choose a device"}</small>
      </span>
      <span class="chev" aria-hidden="true"><Icon name="chevron" /></span>
    </button>

    <nav class="nav" aria-label="Keyboard pages">
      {#each NAV_GROUPS as group}
        <div class="nav-group">
          <p class="nav-title">{group}</p>
          {#each PAGES.filter((p) => p.group === group && (!p.visible || p.visible())) as p (p.id)}
            <a href="#/{p.id}" class="nav-item" class:active={page.id === p.id}><Icon name={p.icon} /><span>{p.title}</span></a>
          {/each}
        </div>
      {/each}
    </nav>

    <div class="sidebar-util">
      <a href="#/settings" class="nav-item" class:active={page.id === "settings"}><Icon name="settings" /><span>Settings</span></a>
      <a href="#/help" class="nav-item" class:active={page.id === "help"}><Icon name="help" /><span>Help</span></a>
      {#if !desktop}
        <a class="nav-item sidebar-download" href={RELEASES_URL} target="_blank" rel="noopener">
          <Icon name="download" /><span>Desktop app</span>
        </a>
      {/if}
    </div>
  </aside>

  <div class="main-shell">
    <header class="topbar">
      <div class="topbar-left">
        {#if app.navCollapsed}
          <button class="icon-btn" aria-label="Expand sidebar" onclick={() => app.toggleNav()}><Icon name="sidebar" /></button>
        {/if}
        {#if app.profiles}
          <label class="profile">
            <span class="profile-dot" aria-hidden="true"></span>
            <select aria-label="Active profile" value={app.profiles.active}
              onchange={(e) => app.switchProfile(+e.currentTarget.value)}>
              {#each app.profiles.names as _, i}<option value={i}>{app.profileName(i)}</option>{/each}
            </select>
          </label>
        {:else}
          <span class="profile muted"><span class="profile-dot" aria-hidden="true"></span>{app.connected ? "Single profile" : "No device"}</span>
        {/if}
      </div>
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
              <span>Saved</span>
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
            title={[connectionInfo, batteryRaw ? `Battery ${batteryRaw}` : null].filter(Boolean).join(", ")}>
            {#if batteryPct != null}
              <Icon name="battery" />
              <span>{batteryPct}%</span>
              {#if batteryCharging}<Icon name="bolt" />{/if}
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
        {#if app.connected}<button class="btn small ghost" onclick={() => app.disconnect()}>Disconnect</button>{/if}
      </div>
    </header>

    <main class="main">

    {#if showKeyboard && app.def}
      <section class="kb-area" aria-label="Keyboard">
        <Keyboard
          def={app.def}
          overlay={page.overlay}
          mode={page.keyboard === "select" ? "select" : "view"}
          {switchDisplay}
          pageId={page.id}
        />
        {#if (page.keyboard === "select" && keyGroups.length) || hasSwitchView}
          <div class="kb-controls">
            {#if page.keyboard === "select" && keyGroups.length}
              <div class="select-bar" role="toolbar" aria-label="Quick key selection">
                {#each keyGroups as grp (grp.id)}
                  <button type="button" class="sel-chip" class:active={isGroupActive(grp.keys)}
                    title="Select {grp.label} ({grp.keys.length} keys, Shift+click to add or remove)"
                    onclick={(e) => pickGroup(grp.keys, e.shiftKey)}>{grp.label}</button>
                {/each}
                <span class="select-sep" aria-hidden="true"></span>
                <button type="button" class="sel-chip" disabled={!app.selection.size || !app.settings}
                  title={matchScopeTitle} onclick={selectSameSettings}>Same settings</button>
                <button type="button" class="sel-chip" disabled={!app.selection.size}
                  title="Invert current selection" onclick={invertSelection}>Invert</button>
              </div>
            {/if}
            {#if hasSwitchView}
              <div class="kb-view-bar" role="group" aria-label="Switch graphics view">
                <span class="kb-view-label">Switch view</span>
                <div class="segmented kb-view-seg">
                  {#each SWITCH_VIEW_OPTIONS as opt (opt.id)}
                    <button
                      type="button"
                      class:active={app.switchView === opt.id}
                      aria-pressed={app.switchView === opt.id}
                      title={opt.title}
                      onclick={() => app.setSwitchView(opt.id)}
                    >{opt.label}</button>
                  {/each}
                </div>
              </div>
            {/if}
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
          {/if}
          <button class="btn small" onclick={() => app.selectAll()}>Select all</button>
          <button class="btn small ghost" disabled={!app.selection.size} onclick={() => app.selection.clear()}>Clear</button>
        </div>
      {/if}
    </div>

    {#if app.defsError}
      <EmptyState icon="info" title="Couldn't load keyboard definitions" text={app.defsError} />
    {:else if !app.connected && page.keyboard !== "hidden"}
      <EmptyState icon="keyboard" title="No keyboard connected">
        <button class="btn primary" onclick={() => (app.deviceDialogOpen = true)}>Choose a device</button>
      </EmptyState>
    {:else}
      {#key page.id}<page.component />{/key}
    {/if}
    </main>
  </div>
</div>

<DeviceDialog />
<Toasts />
