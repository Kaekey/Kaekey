<script lang="ts">
  import Card from "../components/Card.svelte";
  import FeatureGate from "../components/FeatureGate.svelte";
  import HelpTip from "../components/HelpTip.svelte";
  import Icon from "../components/Icon.svelte";
  import Slider from "../components/Slider.svelte";
  import Toggle from "../components/Toggle.svelte";
  import { ACCENT_PRESETS, isDefaultAppearance, SURFACE_PRESETS } from "../lib/appearance";
  import { isAbortError } from "../lib/drivers/base";
  import { desktop } from "../lib/platform";
  import { pwa } from "../lib/pwa.svelte";
  import { app, type Theme } from "../lib/state.svelte";
  import { NATIVE_SWITCH_PRESETS } from "../lib/switch-catalog";
  import type { DeviceSettings, SleepTimers } from "../lib/types";

  const themes: Theme[] = ["system", "dark", "light"];
  const hz = (r: number) => (r >= 1000 ? `${r / 1000} kHz` : `${r} Hz`);
  const RT_STABILITY = ["Off", "Low", "Medium", "High"];
  const LIGHT_SLEEP_OPTIONS = [0, 1, 2, 3, 5, 10, 15, 20, 30, 60];
  const DEEP_SLEEP_OPTIONS = [0, 5, 10, 15, 20, 30, 45, 60, 120];
  const withCurrent = (base: number[], cur: number) =>
    base.includes(cur) ? base : [...base, cur].sort((a, b) => a - b);

  let device = $state<DeviceSettings | null>(null);
  let deviceError = $state<string | null>(null);
  const switchTypes = $derived(app.driver?.switchTypes ?? []);
  const boardSwitchIds = $derived(
    new Set(Object.values(app.settings ?? {}).map((s) => s.switchType).filter((v): v is number => v != null)),
  );
  const uniformSwitchId = $derived(boardSwitchIds.size === 1 ? [...boardSwitchIds][0] : (boardSwitchIds.size > 1 ? -1 : device?.switchType));
  const hasTuning = $derived(
    device != null && (
      device.debounce !== undefined
      || device.antiGhosting !== undefined
      || device.rtStability !== undefined
      || device.wasdSwap !== undefined
      || device.autoOs !== undefined
      || device.switchType !== undefined
    ),
  );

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
      reload: false, undo: (d) => { app.expectReconnect(); return d.setDeviceSettings({ pollingRate: prev }); } });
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
    const nativeSw = app.driver?.switchCatalog ? NATIVE_SWITCH_PRESETS.find((s) => s.nativePresetId === switchId) : undefined;
    if (nativeSw) {
      void app.assignCatalogSwitch(keys, nativeSw);
      return;
    }
    const name = switchTypes.find((s) => s.id === switchId)?.name ?? `Switch ${switchId}`;
    void app.apply(`${name} on all keys`, (d) => d.setSwitchType(keys, switchId), { keys });
  }
</script>

<div class="page">
  <div class="grid two">
    <Card title="App & appearance" desc={desktop
      ? "Theme, accent & background colours, auto-connect, and the system tray."
      : "Theme, accent & background colours, auto-connect, and offline desktop install."}>
      {#snippet actions()}
        {#if !isDefaultAppearance(app.appearance)}
          <button type="button" class="btn small ghost" onclick={() => app.resetAppearance()}>Reset colours</button>
        {/if}
      {/snippet}
      <div class="field">
        <span>Theme mode</span>
        <div class="segmented" role="radiogroup" aria-label="Theme">
          {#each themes as t}
            <button class:active={app.theme === t} role="radio" aria-checked={app.theme === t}
              onclick={() => app.setTheme(t)}>{t[0].toUpperCase() + t.slice(1)}</button>
          {/each}
        </div>
      </div>

      <div class="field">
        <span>Accent colour</span>
        <div class="theme-swatches" role="radiogroup" aria-label="Accent colour">
          {#each ACCENT_PRESETS as p (p.id)}
            <button type="button" class="theme-chip" class:active={app.appearance.accentId === p.id}
              role="radio" aria-checked={app.appearance.accentId === p.id} title={p.name}
              onclick={() => app.setAppearance({ accentId: p.id })}>
              <span class="theme-dot" style:background="linear-gradient(135deg, {p.accent}, {p.accent2})"></span>
              <span>{p.name.split(" ").at(-1)}</span>
            </button>
          {/each}
          <label class="theme-chip theme-custom" class:active={app.appearance.accentId === "custom"}
            title="Pick a custom accent colour">
            <input type="color" aria-label="Custom accent colour" value={app.appearance.customAccent}
              oninput={(e) => app.setAppearance({ accentId: "custom", customAccent: e.currentTarget.value })}
              onclick={() => app.setAppearance({ accentId: "custom" })} />
            <span>Custom</span>
          </label>
        </div>
      </div>

      <div class="field">
        <span>Background surface</span>
        <div class="theme-swatches" role="radiogroup" aria-label="Background surface">
          {#each SURFACE_PRESETS as s (s.id)}
            {@const bgA = app.effectiveTheme === "light" ? s.lightBg : s.darkBg}
            {@const bgB = app.effectiveTheme === "light" ? s.lightSwatch : s.darkSwatch}
            <button type="button" class="theme-chip" class:active={app.appearance.surfaceId === s.id}
              role="radio" aria-checked={app.appearance.surfaceId === s.id} title={s.name}
              onclick={() => app.setAppearance({ surfaceId: s.id })}>
              <span class="theme-dot" style:background="linear-gradient(135deg, {bgA}, {bgB})"></span>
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

      <label class="row gap">
        <Toggle label="Auto-connect granted keyboard" checked={app.autoConnect}
          onchange={(on) => app.setAutoConnect(on)} />
        <span>{desktop
          ? "Auto-connect the keyboard on start and when it's plugged in"
          : "Auto-connect previously granted keyboard on page load and plug-in"}</span>
      </label>
      {#if desktop}
        <label class="row gap">
          <Toggle label="Keep running in the system tray" checked={app.closeToTray}
            onchange={(on) => app.setCloseToTray(on)} />
          <span>Keep running in the system tray when the window is closed (live lighting keeps going; quit from the tray icon)</span>
        </label>
      {/if}
      <!-- The desktop app is already installed and offline: the web app's install / offline cache doesn't apply. -->
      {#if !desktop}
      <div class="row between wrap gap" style="padding-top: 4px; border-top: 1px solid var(--line)">
        <div class="stack" style="gap: 2px">
          <span class="small">
            <strong>Offline app</strong>
            {#if pwa.installed}
              · <span class="badge ok">Installed</span>
            {:else if pwa.offlineReady}
              · <span class="badge ok">Offline ready</span>
            {/if}
          </span>
          <span class="note">
            {#if pwa.installed}
              Running as a standalone app — cached locally for offline use.
            {:else if pwa.canInstall}
              Install Kaekey as a lightweight desktop window that works without internet.
            {:else if pwa.offlineReady}
              Cached in this browser so it opens even without internet.
            {:else}
              In production builds, Kaekey caches itself locally for offline use (use your browser's Install App icon in the address bar).
            {/if}
          </span>
        </div>
        {#if pwa.canInstall && !pwa.installed}
          <button type="button" class="btn small primary row gap" onclick={() => pwa.install()}>
            <Icon name="download" /><span>Install app</span>
          </button>
        {/if}
      </div>
      {/if}
    </Card>
    <Card title="Device" desc={app.connected ? `${app.def?.name} via ${app.driverEntry?.label}` : "No keyboard connected."}>
      {#if app.driver}
        <dl class="facts">
          {#each Object.entries(app.deviceInfo) as [k, v]}<dt>{k}</dt><dd>{v}</dd>{/each}
        </dl>
      {/if}
    </Card>
    <FeatureGate feature="polling_rate">
      <Card title="Polling rate" desc="How often the keyboard reports to the computer. Higher is faster but uses more CPU.">
        {#snippet help()}
          <HelpTip term="Polling rate"
            text="1 kHz checks the keyboard every 1.0 ms; 8 kHz checks every 0.125 ms. Higher rates slightly lower input jitter in high-refresh competitive games at the cost of a bit more USB/CPU overhead."
            tip="1 kHz or 2 kHz is plenty for everyday use and laptops; 4–8 kHz is best for competitive FPS on desktops." />
        {/snippet}
        {#if device?.pollingRates}
          <div class="segmented wrap" role="radiogroup" aria-label="Polling rate">
            {#each [...device.pollingRates].sort((a, b) => a - b) as r}
              <button class:active={device.pollingRate === r} role="radio" aria-checked={device.pollingRate === r}
                onclick={() => setPolling(r)}>{hz(r)}</button>
            {/each}
          </div>
          <p class="note">Changing it makes the keyboard reconnect over USB for a second; Kaekey reconnects to it automatically.</p>
        {:else if deviceError}
          <div class="row between wrap gap">
            <p class="note warn-text">Couldn't read device settings: {deviceError}</p>
            <button type="button" class="btn small" onclick={() => loadDevice()}>Retry</button>
          </div>
        {:else}
          <p class="muted">Reading…</p>
        {/if}
      </Card>
    </FeatureGate>
    {#if hasTuning && device}
      <Card title="Keyboard tuning" desc="Hardware debounce, Rapid Trigger stability filtering, switch curve, and convenience options.">
        {#if device.debounce !== undefined}
          <div class="field">
            <span class="row" style="gap: 6px">
              Debounce level
              <HelpTip term="Debounce level" diagram="debounce"
                text="Filters tiny rapid signal chatter when a key triggers so a single press never double-types. Lower is faster; higher is safer against double-inputs."
                tip="Keep it at 2–3 unless you notice double-typing." />
            </span>
            <Slider min={1} max={10} step={1} value={device.debounce} unit="lvl" label="Debounce level"
              ends={["Fastest (1)", "Safest (10)"]}
              onchange={(v) => setTuning({ debounce: v }, `Debounce level ${v}`)} />
          </div>
        {/if}
        {#if device.rtStability !== undefined}
          <div class="field">
            <span class="row" style="gap: 6px">
              Rapid Trigger stability
              <HelpTip term="Rapid Trigger stability"
                text="Adds magnetic-noise smoothing to Rapid Trigger. Higher stability prevents phantom releases when holding a key still at ultra-low RT sensitivities (e.g. 0.05–0.10 mm)."
                tip="Try Low or Medium if keys accidentally let go while held; Off gives the rawest response." />
            </span>
            <div class="segmented" role="radiogroup" aria-label="Rapid Trigger stability">
              {#each RT_STABILITY as label, i}
                <button class:active={device.rtStability === i} role="radio" aria-checked={device.rtStability === i}
                  onclick={() => setTuning({ rtStability: i }, `RT stability: ${label}`)}>{label}</button>
              {/each}
            </div>
          </div>
        {/if}
        {#if device.antiGhosting !== undefined}
          <label class="row gap">
            <Toggle label="Anti-ghosting (NKRO)" checked={device.antiGhosting}
              onchange={(on) => setTuning({ antiGhosting: on }, on ? "Anti-ghosting on" : "Anti-ghosting off")} />
            <span>Anti-ghosting / full N-key rollover</span>
          </label>
        {/if}
        {#if device.wasdSwap !== undefined}
          <label class="row gap">
            <Toggle label="Swap WASD and Arrow keys" checked={device.wasdSwap}
              onchange={(on) => setTuning({ wasdSwap: on }, on ? "WASD / Arrows swapped" : "WASD / Arrows restored")} />
            <span>Swap WASD and Arrow keys</span>
          </label>
        {/if}
        {#if device.autoOs !== undefined}
          <label class="row gap">
            <Toggle label="Auto-detect OS" checked={device.autoOs}
              onchange={(on) => setTuning({ autoOs: on }, on ? "Auto-OS detection on" : "Auto-OS detection off")} />
            <span>Auto-detect OS (Windows / macOS)</span>
          </label>
        {/if}
        {#if switchTypes.length > 0}
          <div class="field">
            <span class="row" style="gap: 6px">
              <span id="switch-profile-label">Magnetic switch profile (all keys)</span>
              <HelpTip term="Switch calibration curve (LUT)" diagram="lut"
                text="Each magnetic switch has its own magnet strength and travel curve. Choosing the matching curve tells the keyboard how to turn Hall-sensor Gauss readings into accurate millimetres."
                tip="Use the Switches tab if you have different switches on WASD vs the rest of the board." />
            </span>
            <select class="input" value={uniformSwitchId} aria-labelledby="switch-profile-label"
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
            <span class="note">To mix switches per key or auto-match third-party switches, use the <a href="#/switches">Switches</a> tab.</span>
          </div>
        {/if}
      </Card>
    {/if}
    {#if device?.sleepTimers}
      {@const t = device.sleepTimers}
      <Card title="Wireless sleep timers" desc="Separate backlight-off and deep-sleep timeouts for Bluetooth and 2.4 GHz wireless modes.">
        <div class="fields">
          <label class="field">
            <span>Bluetooth backlight off</span>
            <select class="input" aria-label="Bluetooth backlight off" value={t.btSleepMin}
              onchange={(e) => setSleepTimer({ btSleepMin: +e.currentTarget.value }, "Bluetooth backlight timer set")}>
              {#each withCurrent(LIGHT_SLEEP_OPTIONS, t.btSleepMin) as m}
                <option value={m}>{m ? `${m} min idle` : "Never"}</option>
              {/each}
            </select>
          </label>
          <label class="field">
            <span>2.4 GHz backlight off</span>
            <select class="input" aria-label="2.4 GHz backlight off" value={t.rf24SleepMin}
              onchange={(e) => setSleepTimer({ rf24SleepMin: +e.currentTarget.value }, "2.4 GHz backlight timer set")}>
              {#each withCurrent(LIGHT_SLEEP_OPTIONS, t.rf24SleepMin) as m}
                <option value={m}>{m ? `${m} min idle` : "Never"}</option>
              {/each}
            </select>
          </label>
          <label class="field">
            <span>Bluetooth deep sleep</span>
            <select class="input" aria-label="Bluetooth deep sleep" value={t.btDeepSleepMin}
              onchange={(e) => setSleepTimer({ btDeepSleepMin: +e.currentTarget.value }, "Bluetooth deep-sleep timer set")}>
              {#each withCurrent(DEEP_SLEEP_OPTIONS, t.btDeepSleepMin) as m}
                <option value={m}>{m ? `${m} min idle` : "Never"}</option>
              {/each}
            </select>
          </label>
          <label class="field">
            <span>2.4 GHz deep sleep</span>
            <select class="input" aria-label="2.4 GHz deep sleep" value={t.rf24DeepSleepMin}
              onchange={(e) => setSleepTimer({ rf24DeepSleepMin: +e.currentTarget.value }, "2.4 GHz deep-sleep timer set")}>
              {#each withCurrent(DEEP_SLEEP_OPTIONS, t.rf24DeepSleepMin) as m}
                <option value={m}>{m ? `${m} min idle` : "Never"}</option>
              {/each}
            </select>
          </label>
        </div>
        <p class="note">Deep sleep powers down the radio until a key is pressed. Saved directly on the keyboard.</p>
      </Card>
    {/if}
  </div>
</div>
