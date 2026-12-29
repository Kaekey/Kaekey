<script lang="ts">
  import HelpTip from "../components/HelpTip.svelte";
  import Icon from "../components/Icon.svelte";
  import Slider from "../components/Slider.svelte";
  import Toggle from "../components/Toggle.svelte";
  import {
    ACCENT_PRESETS,
    CORNER_STYLES,
    GRADIENT_ANGLES,
    GRADIENT_PRESETS,
    isDefaultAppearance,
    SURFACE_PRESETS,
  } from "../lib/appearance";
  import { isAbortError } from "../lib/drivers/base";
  import { desktop, RELEASES_URL } from "../lib/platform";
  import { app, type Theme } from "../lib/state.svelte";
  import type { DeviceSettings, SleepTimers } from "../lib/types";

  type SettingsTab = "appearance" | "device" | "power" | "app";

  const themes: Theme[] = ["system", "dark", "light"];
  const hz = (r: number) => (r >= 1000 ? `${r / 1000} kHz` : `${r} Hz`);
  const RT_STABILITY = ["Off", "Low", "Medium", "High"];
  const LIGHT_SLEEP_OPTIONS = [0, 1, 2, 3, 5, 10, 15, 20, 30, 60];
  const DEEP_SLEEP_OPTIONS = [0, 5, 10, 15, 20, 30, 45, 60, 120];
  const withCurrent = (base: number[], cur: number) =>
    base.includes(cur) ? base : [...base, cur].sort((a, b) => a - b);

  let activeTab = $state<SettingsTab>("appearance");
  let device = $state<DeviceSettings | null>(null);
  let deviceError = $state<string | null>(null);

  const switchTypes = $derived(app.driver?.switchTypes ?? []);
  const boardSwitchIds = $derived(
    new Set(Object.values(app.settings ?? {}).map((s) => s.switchType).filter((v): v is number => v != null)),
  );
  const uniformSwitchId = $derived(
    boardSwitchIds.size === 1 ? [...boardSwitchIds][0] : (boardSwitchIds.size > 1 ? -1 : device?.switchType),
  );
  const hasPolling = $derived(!!app.driver?.has("polling_rate"));
  const hasPerf = $derived(
    hasPolling || device?.debounce !== undefined || device?.rtStability !== undefined,
  );
  const hasBehavior = $derived(
    device?.antiGhosting !== undefined
    || device?.wasdSwap !== undefined
    || device?.autoOs !== undefined
    || (device?.switchType !== undefined && switchTypes.length > 0),
  );
  const hasPower = $derived(!!device?.sleepTimers);

  const tabs = $derived<{ id: SettingsTab; label: string }[]>([
    { id: "appearance", label: "Appearance" },
    { id: "device", label: "Device" },
    ...(hasPower ? [{ id: "power" as const, label: "Power" }] : []),
    { id: "app", label: "App" },
  ]);

  $effect(() => {
    if (activeTab === "power" && !hasPower) activeTab = "device";
  });

  async function loadDevice(signal?: AbortSignal) {
    const drv = app.driver;
    if (!drv?.has("polling_rate") && !drv?.has("os_mode")) {
      device = null;
      deviceError = null;
      return;
    }
    deviceError = null;
    try {
      const d = await drv.getDeviceSettings(signal);
      if (!signal?.aborted) device = d;
    } catch (e) {
      if (signal?.aborted || isAbortError(e)) return;
      device = null;
      deviceError = (e as Error).message;
    }
  }

  $effect(() => {
    void app.revision;
    void app.driver;
    const ac = new AbortController();
    void loadDevice(ac.signal);
    return () => ac.abort();
  });

  async function setPolling(rate: number) {
    const prev = device?.pollingRate;
    if (!prev || rate === prev) return;
    app.expectReconnect(); // the keyboard re-enumerates on USB and comes back
    const ok = await app.apply(`Polling rate ${hz(rate)}`, (d) => d.setDeviceSettings({ pollingRate: rate }), {
      reload: false,
      undo: (d) => { app.expectReconnect(); return d.setDeviceSettings({ pollingRate: prev }); },
    });
    if (ok && device) device.pollingRate = rate;
  }

  async function setTuning(change: DeviceSettings, label: string) {
    if (!device) return;
    const prev = Object.fromEntries(
      Object.keys(change).map((k) => [k, device![k as keyof DeviceSettings]]),
    ) as DeviceSettings;
    const ok = await app.apply(label, (d) => d.setDeviceSettings(change), {
      reload: change.switchType !== undefined,
      undo: (d) => d.setDeviceSettings(prev),
    });
    if (ok) device = { ...device, ...change };
  }

  async function setSleepTimer(patch: Partial<SleepTimers>, label: string) {
    if (!device?.sleepTimers) return;
    const prev = { ...device.sleepTimers };
    const next: SleepTimers = { ...prev, ...patch };
    const ok = await app.apply(label, (d) => d.setDeviceSettings({ sleepTimers: next }), {
      reload: false,
      undo: (d) => d.setDeviceSettings({ sleepTimers: prev }),
    });
    if (ok && device) device = { ...device, sleepTimers: next };
  }

  function setAllSwitches(switchId: number) {
    const keys = app.driver?.keyIds ?? [];
    if (!keys.length) return;
    const nativeSw = app.driver?.switchCatalog ? app.nativeSwitchPresets.find((s) => s.nativePresetId === switchId) : undefined;
    if (nativeSw) {
      void app.assignCatalogSwitch(keys, nativeSw);
      return;
    }
    const name = switchTypes.find((s) => s.id === switchId)?.name ?? `Switch ${switchId}`;
    void app.apply(`${name} on all keys`, (d) => d.setSwitchType(keys, switchId), { keys });
  }
  function swapGradient() {
    app.setAppearance({
      accentMode: "gradient",
      gradientId: "custom",
      customGradientFrom: app.appearance.customGradientTo,
      customGradientTo: app.appearance.customGradientFrom,
    });
  }
</script>

<div class="settings-wrap">
  <div class="settings-tabs" role="tablist" aria-label="Settings sections">
    {#each tabs as t (t.id)}
      <button type="button" class="settings-tab" class:active={activeTab === t.id}
        role="tab" aria-selected={activeTab === t.id} onclick={() => (activeTab = t.id)}>
        {t.label}
      </button>
    {/each}
  </div>

  <div class="settings-panel" role="tabpanel" aria-label={tabs.find((t) => t.id === activeTab)?.label ?? "Settings"}>
  {#if activeTab === "appearance"}
    <section class="settings-group">
      <div class="settings-group-head">
        <h3>Theme &amp; colours</h3>
        {#if !isDefaultAppearance(app.appearance)}
          <button type="button" class="btn small ghost" onclick={() => app.resetAppearance()}>Reset appearance</button>
        {/if}
      </div>
      <div class="settings-list">
        <div class="setting-row">
          <div class="setting-label">
            <span>Theme mode</span>
          </div>
          <div class="segmented" role="radiogroup" aria-label="Theme">
            {#each themes as t}
              <button class:active={app.theme === t} role="radio" aria-checked={app.theme === t}
                onclick={() => app.setTheme(t)}>{t[0].toUpperCase() + t.slice(1)}</button>
            {/each}
          </div>
        </div>

        <div class="setting-row stack-row">
          <div class="accent-head">
            <div class="setting-label">
              <span>Accent</span>
            </div>
            <div class="segmented compact" role="radiogroup" aria-label="Accent style">
              <button class:active={app.appearance.accentMode === "solid"} role="radio"
                aria-checked={app.appearance.accentMode === "solid"}
                onclick={() => app.setAppearance({ accentMode: "solid" })}>Solid</button>
              <button class:active={app.appearance.accentMode === "gradient"} role="radio"
                aria-checked={app.appearance.accentMode === "gradient"}
                onclick={() => app.setAppearance({ accentMode: "gradient" })}>Gradient</button>
            </div>
          </div>

          <div class="accent-sub">
            <span class="accent-sub-label">Solid</span>
            <div class="theme-swatches" role="radiogroup" aria-label="Solid accent colour">
              {#each ACCENT_PRESETS as p (p.id)}
                {@const isActive = app.appearance.accentMode === "solid" && app.appearance.accentId === p.id}
                <button type="button" class="theme-chip" class:active={isActive}
                  role="radio" aria-checked={isActive} title={p.name}
                  onclick={() => app.setAppearance({ accentMode: "solid", accentId: p.id })}>
                  <span class="theme-dot" style:background={p.accent}></span>
                  <span>{p.name.split(" ").at(-1)}</span>
                </button>
              {/each}
              <label class="theme-chip theme-custom"
                class:active={app.appearance.accentMode === "solid" && app.appearance.accentId === "custom"}
                title="Pick a custom solid accent colour">
                <input type="color" aria-label="Custom solid accent colour" value={app.appearance.customAccent}
                  oninput={(e) => app.setAppearance({ accentMode: "solid", accentId: "custom", customAccent: e.currentTarget.value })}
                  onclick={() => app.setAppearance({ accentMode: "solid", accentId: "custom" })} />
                <span>Custom</span>
              </label>
            </div>
          </div>

          <div class="accent-sub">
            <span class="accent-sub-label">Gradients</span>
            <div class="theme-swatches" role="radiogroup" aria-label="Accent gradient">
              {#each GRADIENT_PRESETS as g (g.id)}
                {@const isActive = app.appearance.accentMode === "gradient" && app.appearance.gradientId === g.id}
                <button type="button" class="theme-chip" class:active={isActive}
                  role="radio" aria-checked={isActive} title={g.name}
                  onclick={() => app.setAppearance({ accentMode: "gradient", gradientId: g.id })}>
                  <span class="theme-dot" style:background={`linear-gradient(${g.angle}deg, ${g.from}, ${g.to})`}></span>
                  <span>{g.name}</span>
                </button>
              {/each}
              <button type="button" class="theme-chip"
                class:active={app.appearance.accentMode === "gradient" && app.appearance.gradientId === "custom"}
                role="radio"
                aria-checked={app.appearance.accentMode === "gradient" && app.appearance.gradientId === "custom"}
                title="Build a custom two-stop accent gradient"
                onclick={() => app.setAppearance({ accentMode: "gradient", gradientId: "custom" })}>
                <span class="theme-dot"
                  style:background={`linear-gradient(${app.appearance.customGradientAngle}deg, ${app.appearance.customGradientFrom}, ${app.appearance.customGradientTo})`}></span>
                <span>Custom</span>
              </button>
            </div>

            {#if app.appearance.accentMode === "gradient" && app.appearance.gradientId === "custom"}
              <div class="grad-editor">
                <div class="grad-preview"
                  style:background={`linear-gradient(${app.appearance.customGradientAngle}deg, ${app.appearance.customGradientFrom}, ${app.appearance.customGradientTo})`}></div>
                <div class="grad-controls">
                  <label class="theme-chip theme-custom grad-stop" title="Gradient start colour">
                    <input type="color" aria-label="Gradient start colour" value={app.appearance.customGradientFrom}
                      oninput={(e) => app.setAppearance({ accentMode: "gradient", gradientId: "custom", customGradientFrom: e.currentTarget.value })} />
                    <span class="grad-hex">{app.appearance.customGradientFrom}</span>
                  </label>
                  <button type="button" class="btn small grad-swap" title="Swap start and end colours"
                    aria-label="Swap gradient colours" onclick={swapGradient}>⇄</button>
                  <label class="theme-chip theme-custom grad-stop" title="Gradient end colour">
                    <input type="color" aria-label="Gradient end colour" value={app.appearance.customGradientTo}
                      oninput={(e) => app.setAppearance({ accentMode: "gradient", gradientId: "custom", customGradientTo: e.currentTarget.value })} />
                    <span class="grad-hex">{app.appearance.customGradientTo}</span>
                  </label>
                  <div class="segmented compact grad-angles" role="radiogroup" aria-label="Gradient direction">
                    {#each GRADIENT_ANGLES as a (a.value)}
                      <button class:active={app.appearance.customGradientAngle === a.value} role="radio"
                        aria-checked={app.appearance.customGradientAngle === a.value}
                        aria-label={a.label} title={a.label}
                        onclick={() => app.setAppearance({ accentMode: "gradient", gradientId: "custom", customGradientAngle: a.value })}>{a.icon}</button>
                    {/each}
                  </div>
                </div>
              </div>
            {/if}
          </div>
        </div>

        <div class="setting-row stack-row">
          <div class="setting-label">
            <span>Background surface</span>
          </div>
          <div class="theme-swatches" role="radiogroup" aria-label="Background surface">
            {#each SURFACE_PRESETS as s (s.id)}
              {@const bgA = app.effectiveTheme === "light" ? s.lightBg : s.darkBg}
              {@const bgB = app.effectiveTheme === "light" ? s.lightSwatch : s.darkSwatch}
              <button type="button" class="theme-chip" class:active={app.appearance.surfaceId === s.id}
                role="radio" aria-checked={app.appearance.surfaceId === s.id} title={s.name}
                onclick={() => app.setAppearance({ surfaceId: s.id })}>
                <span class="theme-dot" style:background={`linear-gradient(135deg, ${bgA} 50%, ${bgB} 50%)`}></span>
                <span>{s.name.split(" ").at(-1)}</span>
              </button>
            {/each}
            <label class="theme-chip theme-custom" class:active={app.appearance.surfaceId === "custom"}
              title="Pick a custom background colour (text contrast adjusts automatically)">
              <input type="color" aria-label="Custom background colour" value={app.appearance.customBg}
                oninput={(e) => app.setAppearance({ surfaceId: "custom", customBg: e.currentTarget.value })}
                onclick={() => app.setAppearance({ surfaceId: "custom" })} />
              <span>Custom</span>
            </label>
          </div>
        </div>
      </div>
    </section>

    <section class="settings-group">
      <div class="settings-group-head">
        <h3>Shape</h3>
      </div>
      <div class="settings-list">
        <div class="setting-row">
          <div class="setting-label">
            <span>Corner style</span>
          </div>
          <div class="segmented" role="radiogroup" aria-label="Corner style">
            {#each CORNER_STYLES as c (c.id)}
              <button class:active={app.appearance.corners === c.id} role="radio" aria-checked={app.appearance.corners === c.id}
                onclick={() => app.setAppearance({ corners: c.id })}>{c.name}</button>
            {/each}
          </div>
        </div>
      </div>
    </section>

  {:else if activeTab === "device"}
    {#if !app.connected}
      <div class="settings-list">
        <div class="setting-row">
          <div class="setting-label">
            <span>No keyboard connected</span>
            <span class="note">Connect a keyboard or demo device to configure device settings.</span>
          </div>
          <button type="button" class="btn small primary" onclick={() => (app.deviceDialogOpen = true)}>Choose a device</button>
        </div>
      </div>
    {:else}
      {#if hasPerf}
        <section class="settings-group">
          <div class="settings-group-head">
            <h3>Performance</h3>
          </div>
          <div class="settings-list">
            {#if hasPolling}
              <div class="setting-row stack-row">
                <div class="setting-label">
                  <span class="row" style="gap: 6px">
                    Polling rate
                    <HelpTip term="Polling rate"
                      text="1 kHz checks the keyboard every 1.0 ms; 8 kHz checks every 0.125 ms. Higher rates slightly lower input jitter in high-refresh competitive games at the cost of a bit more USB/CPU overhead."
                      tip="1 kHz or 2 kHz is plenty for everyday use and laptops; 4–8 kHz is best for competitive FPS on desktops." />
                  </span>
                  <span class="note">Changing it briefly reconnects the keyboard over USB.</span>
                </div>
                {#if device?.pollingRates}
                  <div class="segmented wrap" role="radiogroup" aria-label="Polling rate">
                    {#each [...device.pollingRates].sort((a, b) => a - b) as r}
                      <button class:active={device.pollingRate === r} role="radio" aria-checked={device.pollingRate === r}
                        onclick={() => setPolling(r)}>{hz(r)}</button>
                    {/each}
                  </div>
                {:else if deviceError}
                  <div class="row between wrap gap">
                    <p class="note warn-text">Couldn't read device settings: {deviceError}</p>
                    <button type="button" class="btn small" onclick={() => loadDevice()}>Retry</button>
                  </div>
                {:else}
                  <p class="muted small" style="margin: 0">Reading…</p>
                {/if}
              </div>
            {/if}

            {#if device?.debounce !== undefined}
              <div class="setting-row stack-row">
                <div class="setting-label">
                  <span class="row" style="gap: 6px">
                    Debounce level
                    <HelpTip term="Debounce level" diagram="debounce"
                      text="Filters tiny rapid signal chatter when a key triggers so a single press never double-types. Lower is faster; higher is safer against double-inputs."
                      tip="Keep it at 2–3 unless you notice double-typing." />
                  </span>
                </div>
                <Slider min={1} max={10} step={1} value={device.debounce} unit="lvl" label="Debounce level"
                  ends={["Fastest (1)", "Safest (10)"]}
                  onchange={(v) => setTuning({ debounce: v }, `Debounce level ${v}`)} />
              </div>
            {/if}

            {#if device?.rtStability !== undefined}
              <div class="setting-row">
                <div class="setting-label">
                  <span class="row" style="gap: 6px">
                    Rapid Trigger stability
                    <HelpTip term="Rapid Trigger stability"
                      text="Adds magnetic-noise smoothing to Rapid Trigger. Higher stability prevents phantom releases when holding a key still at ultra-low RT sensitivities (e.g. 0.05–0.10 mm)."
                      tip="Try Low or Medium if keys accidentally let go while held; Off gives the rawest response." />
                  </span>
                </div>
                <div class="segmented" role="radiogroup" aria-label="Rapid Trigger stability">
                  {#each RT_STABILITY as label, i}
                    <button class:active={device.rtStability === i} role="radio" aria-checked={device.rtStability === i}
                      onclick={() => setTuning({ rtStability: i }, `RT stability: ${label}`)}>{label}</button>
                  {/each}
                </div>
              </div>
            {/if}
          </div>
        </section>
      {/if}

      {#if hasBehavior && device}
        <section class="settings-group">
          <div class="settings-group-head">
            <h3>Behavior</h3>
          </div>
          <div class="settings-list">
            {#if device.antiGhosting !== undefined}
              <label class="setting-row clickable">
                <div class="setting-label">
                  <span>Anti-ghosting / full N-key rollover</span>
                </div>
                <Toggle label="Anti-ghosting (NKRO)" checked={device.antiGhosting}
                  onchange={(on) => setTuning({ antiGhosting: on }, on ? "Anti-ghosting on" : "Anti-ghosting off")} />
              </label>
            {/if}

            {#if device.wasdSwap !== undefined}
              <label class="setting-row clickable">
                <div class="setting-label">
                  <span>Swap WASD and Arrow keys</span>
                </div>
                <Toggle label="Swap WASD and Arrow keys" checked={device.wasdSwap}
                  onchange={(on) => setTuning({ wasdSwap: on }, on ? "WASD / Arrows swapped" : "WASD / Arrows restored")} />
              </label>
            {/if}

            {#if device.autoOs !== undefined}
              <label class="setting-row clickable">
                <div class="setting-label">
                  <span>Auto-detect OS (Windows / macOS)</span>
                </div>
                <Toggle label="Auto-detect OS" checked={device.autoOs}
                  onchange={(on) => setTuning({ autoOs: on }, on ? "Auto-OS detection on" : "Auto-OS detection off")} />
              </label>
            {/if}

            {#if switchTypes.length > 0 && device.switchType !== undefined}
              <div class="setting-row">
                <div class="setting-label">
                  <span class="row" style="gap: 6px">
                    <span id="switch-profile-label">Switch profile (all keys)</span>
                    <HelpTip term="Switch calibration curve (LUT)" diagram="lut"
                      text="Each magnetic switch has its own magnet strength and travel curve. Choosing the matching curve tells the keyboard how to turn Hall-sensor Gauss readings into accurate millimetres."
                      tip="Use the Switches tab if you have different switches on WASD vs the rest of the board." />
                  </span>
                  <span class="note">Mix switches per key in the <a class="inline-link" href="#/switches">Switches</a> tab.</span>
                </div>
                <select class="input setting-select" value={uniformSwitchId} aria-labelledby="switch-profile-label"
                  onchange={(e) => {
                    const v = +e.currentTarget.value;
                    if (v >= 0) setAllSwitches(v);
                  }}>
                  {#if uniformSwitchId === -1}
                    <option value={-1} disabled>Mixed (assigned per-key)</option>
                  {/if}
                  {#each switchTypes as sw (sw.id)}
                    <option value={sw.id}>{sw.name}</option>
                  {/each}
                </select>
              </div>
            {/if}
          </div>
        </section>
      {/if}

      <section class="settings-group">
        <div class="settings-group-head">
          <h3>Hardware</h3>
        </div>
        <div class="settings-list">
          <div class="setting-row">
            <span class="muted small">Keyboard</span>
            <span class="small"><strong>{app.def?.name}</strong></span>
          </div>
          <div class="setting-row">
            <span class="muted small">Driver</span>
            <span class="small">{app.driverEntry?.label}</span>
          </div>
          {#each Object.entries(app.deviceInfo) as [k, v]}
            <div class="setting-row">
              <span class="muted small">{k}</span>
              <span class="small">{v}</span>
            </div>
          {/each}
        </div>
      </section>
    {/if}

  {:else if activeTab === "power" && device?.sleepTimers}
    {@const t = device.sleepTimers}
    <section class="settings-group">
      <div class="settings-group-head">
        <h3>Backlight timeout</h3>
      </div>
      <div class="settings-list">
        <label class="setting-row">
          <span class="setting-label"><span>Bluetooth backlight off</span></span>
          <select class="input setting-select" aria-label="Bluetooth backlight off" value={t.btSleepMin}
            onchange={(e) => setSleepTimer({ btSleepMin: +e.currentTarget.value }, "Bluetooth backlight timer set")}>
            {#each withCurrent(LIGHT_SLEEP_OPTIONS, t.btSleepMin) as m}
              <option value={m}>{m ? `${m} min idle` : "Never"}</option>
            {/each}
          </select>
        </label>
        <label class="setting-row">
          <span class="setting-label"><span>2.4 GHz backlight off</span></span>
          <select class="input setting-select" aria-label="2.4 GHz backlight off" value={t.rf24SleepMin}
            onchange={(e) => setSleepTimer({ rf24SleepMin: +e.currentTarget.value }, "2.4 GHz backlight timer set")}>
            {#each withCurrent(LIGHT_SLEEP_OPTIONS, t.rf24SleepMin) as m}
              <option value={m}>{m ? `${m} min idle` : "Never"}</option>
            {/each}
          </select>
        </label>
      </div>
    </section>

    <section class="settings-group">
      <div class="settings-group-head">
        <h3>Deep sleep</h3>
      </div>
      <div class="settings-list">
        <label class="setting-row">
          <span class="setting-label"><span>Bluetooth deep sleep</span></span>
          <select class="input setting-select" aria-label="Bluetooth deep sleep" value={t.btDeepSleepMin}
            onchange={(e) => setSleepTimer({ btDeepSleepMin: +e.currentTarget.value }, "Bluetooth deep-sleep timer set")}>
            {#each withCurrent(DEEP_SLEEP_OPTIONS, t.btDeepSleepMin) as m}
              <option value={m}>{m ? `${m} min idle` : "Never"}</option>
            {/each}
          </select>
        </label>
        <label class="setting-row">
          <span class="setting-label"><span>2.4 GHz deep sleep</span></span>
          <select class="input setting-select" aria-label="2.4 GHz deep sleep" value={t.rf24DeepSleepMin}
            onchange={(e) => setSleepTimer({ rf24DeepSleepMin: +e.currentTarget.value }, "2.4 GHz deep-sleep timer set")}>
            {#each withCurrent(DEEP_SLEEP_OPTIONS, t.rf24DeepSleepMin) as m}
              <option value={m}>{m ? `${m} min idle` : "Never"}</option>
            {/each}
          </select>
        </label>
      </div>
      <p class="note">Deep sleep powers down the radio until a key is pressed. Saved directly on the keyboard.</p>
    </section>

  {:else if activeTab === "app"}
    <section class="settings-group">
      <div class="settings-group-head">
        <h3>Connection &amp; window</h3>
      </div>
      <div class="settings-list">
        <label class="setting-row clickable">
          <div class="setting-label">
            <span>Auto-connect keyboard</span>
            <span class="note">{desktop
              ? "Reconnect automatically on start and when plugged in."
              : "Reconnect previously granted keyboard on load and plug-in."}</span>
          </div>
          <Toggle label="Auto-connect granted keyboard" checked={app.autoConnect}
            onchange={(on) => app.setAutoConnect(on)} />
        </label>

        {#if desktop}
          <label class="setting-row clickable">
            <div class="setting-label">
              <span>Keep running in system tray</span>
              <span class="note">Keeps live lighting active when the window is closed; quit from the tray icon.</span>
            </div>
            <Toggle label="Keep running in the system tray" checked={app.closeToTray}
              onchange={(on) => app.setCloseToTray(on)} />
          </label>
        {:else}
          <div class="setting-row">
            <div class="setting-label">
              <span>Desktop app</span>
              <span class="note">Offline builds for Windows, macOS, and Linux with native HID and system tray.</span>
            </div>
            <a class="btn small primary row gap" href={RELEASES_URL} target="_blank" rel="noopener">
              <Icon name="download" /><span>Download</span>
            </a>
          </div>
        {/if}
      </div>
    </section>
  {/if}
  </div>
</div>

<style>
  .settings-wrap {
    max-width: 740px;
    display: grid;
    gap: 18px;
  }
  .settings-panel {
    display: grid;
    gap: 18px;
  }
  .settings-tabs {
    display: flex;
    gap: 2px;
    border-bottom: 1px solid var(--line);
    overflow-x: auto;
    scrollbar-width: none;
  }
  .settings-tabs::-webkit-scrollbar { display: none; }
  .settings-tab {
    padding: 8px 14px 10px;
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
  .settings-tab:hover {
    color: var(--text);
  }
  .settings-tab.active {
    color: var(--text);
    font-weight: 600;
    border-bottom-color: var(--accent);
  }
  .settings-group {
    display: grid;
    gap: 8px;
  }
  .settings-group-head {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 12px;
    min-height: 28px;
  }
  .settings-group-head h3 {
    font-size: 13.5px;
    font-weight: 600;
    color: var(--muted);
  }
  .settings-list {
    background: var(--panel);
    border: 1px solid color-mix(in oklab, var(--line) 75%, transparent);
    border-radius: var(--radius);
    overflow: hidden;
  }
  .setting-row {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 16px;
    padding: 13px 16px;
  }
  .setting-row + .setting-row {
    border-top: 1px solid color-mix(in oklab, var(--line) 70%, transparent);
  }
  .setting-row.stack-row {
    flex-direction: column;
    align-items: stretch;
    gap: 10px;
  }
  .setting-row.stack-row > .segmented {
    align-self: flex-start;
  }
  .setting-row.clickable {
    cursor: pointer;
  }
  .setting-label {
    display: grid;
    gap: 2px;
    min-width: 0;
    font-size: 14px;
    font-weight: 500;
  }
  .setting-select {
    min-width: 170px;
    max-width: 260px;
  }
  .accent-head {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 12px;
  }
  .accent-sub {
    display: grid;
    gap: 7px;
  }
  .accent-sub + .accent-sub {
    padding-top: 10px;
    border-top: 1px dashed color-mix(in oklab, var(--line) 65%, transparent);
  }
  .accent-sub-label {
    font-size: 12px;
    font-weight: 500;
    color: var(--muted);
  }
  .segmented.compact {
    padding: 2px;
  }
  .segmented.compact button {
    padding: 4px 10px;
    font-size: 12.5px;
  }
  .grad-editor {
    display: grid;
    gap: 10px;
    margin-top: 4px;
    padding: 10px 12px;
    border-radius: var(--radius-s);
    background: var(--bg-elev);
    border: 1px solid color-mix(in oklab, var(--line) 80%, transparent);
  }
  .grad-preview {
    height: 6px;
    border-radius: var(--radius-xs);
  }
  .grad-controls {
    display: flex;
    align-items: center;
    flex-wrap: wrap;
    gap: 8px;
  }
  .grad-stop {
    padding: 5px 9px;
  }
  .grad-hex {
    font-family: var(--mono);
    font-size: 12px;
    color: var(--text);
  }
  .grad-swap {
    padding: 4px 8px;
    min-width: 30px;
  }
  .grad-angles {
    margin-left: auto;
  }
  .grad-angles button {
    min-width: 28px;
    padding: 4px 7px;
  }
  .inline-link {
    color: var(--accent);
    text-decoration: underline;
    text-underline-offset: 2px;
  }
  @media (max-width: 640px) {
    .setting-row:not(.clickable) {
      flex-direction: column;
      align-items: stretch;
      gap: 10px;
    }
    .setting-row > .segmented {
      align-self: stretch;
      display: flex;
    }
    .setting-row > .segmented button {
      flex: 1;
      text-align: center;
    }
    .grad-angles {
      margin-left: 0;
    }
    .setting-select {
      max-width: 100%;
    }
  }
</style>
