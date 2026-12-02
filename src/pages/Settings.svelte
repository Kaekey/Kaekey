<script lang="ts">
  import Card from "../components/Card.svelte";
  import FeatureGate from "../components/FeatureGate.svelte";
  import Slider from "../components/Slider.svelte";
  import Toggle from "../components/Toggle.svelte";
  import { app, type Theme } from "../lib/state.svelte";
  import type { DeviceSettings } from "../lib/types";

  const themes: Theme[] = ["system", "dark", "light"];
  const hz = (r: number) => (r >= 1000 ? `${r / 1000} kHz` : `${r} Hz`);
  const RT_STABILITY = ["Off", "Low", "Medium", "High"];
  const SWITCH_PROFILES = [
    "Default magnetic (0)",
    "Switch profile 1",
    "Switch profile 2",
    "Switch profile 3",
    "Switch profile 4",
    "Switch profile 5",
  ];

  let device = $state<DeviceSettings | null>(null);
  const hasTuning = $derived(
    device != null && (
      device.debounce !== undefined
      || device.antiGhosting !== undefined
      || device.rtStability !== undefined
      || device.wasdSwap !== undefined
      || device.switchType !== undefined
    ),
  );

  $effect(() => {
    void app.revision;
    if (app.driver?.has("polling_rate") || app.driver?.has("os_mode")) {
      app.driver.getDeviceSettings().then((d) => (device = d)).catch(() => (device = null));
    } else {
      device = null;
    }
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
      reload: false,
      undo: (d) => d.setDeviceSettings(prev),
    });
    if (ok) device = { ...device, ...change };
  }
</script>

<div class="page">
  <div class="grid two">
    <Card title="Appearance" desc="Theme for this browser.">
      <div class="segmented" role="radiogroup" aria-label="Theme">
        {#each themes as t}
          <button class:active={app.theme === t} role="radio" aria-checked={app.theme === t}
            onclick={() => app.setTheme(t)}>{t[0].toUpperCase() + t.slice(1)}</button>
        {/each}
      </div>
    </Card>
    <Card title="Device" desc={app.connected ? `${app.def?.name} via ${app.driverEntry?.label}` : "No keyboard connected."}>
      {#if app.driver}
        <dl class="facts">
          {#each Object.entries(app.driver.info()) as [k, v]}<dt>{k}</dt><dd>{v}</dd>{/each}
        </dl>
      {/if}
    </Card>
    <FeatureGate feature="polling_rate">
      <Card title="Polling rate" desc="How often the keyboard reports to the computer. Higher is faster but uses more CPU.">
        {#if device?.pollingRates}
          <div class="segmented wrap" role="radiogroup" aria-label="Polling rate">
            {#each [...device.pollingRates].sort((a, b) => a - b) as r}
              <button class:active={device.pollingRate === r} role="radio" aria-checked={device.pollingRate === r}
                onclick={() => setPolling(r)}>{hz(r)}</button>
            {/each}
          </div>
          <p class="note">Changing it makes the keyboard reconnect over USB for a second; Viber reconnects to it automatically.</p>
        {:else}
          <p class="muted">Reading…</p>
        {/if}
      </Card>
    </FeatureGate>
    {#if hasTuning && device}
      <Card title="Keyboard tuning" desc="Hardware debounce, Rapid Trigger stability filtering, switch curve, and convenience options.">
        {#if device.debounce !== undefined}
          <div class="field">
            <span>Debounce level</span>
            <Slider min={1} max={10} step={1} value={device.debounce} unit="lvl" label="Debounce level"
              ends={["Fastest (1)", "Safest (10)"]}
              onchange={(v) => setTuning({ debounce: v }, `Debounce level ${v}`)} />
          </div>
        {/if}
        {#if device.rtStability !== undefined}
          <div class="field">
            <span>Rapid Trigger stability</span>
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
        {#if device.switchType !== undefined}
          <label class="field">
            <span>Magnetic switch profile</span>
            <select class="input" value={device.switchType}
              onchange={(e) => {
                const v = +e.currentTarget.value;
                setTuning({ switchType: v }, `Switch profile ${v}`);
              }}>
              {#each SWITCH_PROFILES as label, i}
                <option value={i}>{label}</option>
              {/each}
            </select>
          </label>
        {/if}
      </Card>
    {/if}
  </div>
</div>
