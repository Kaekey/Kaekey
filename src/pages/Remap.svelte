<script lang="ts">
  import Card from "../components/Card.svelte";
  import FeatureGate from "../components/FeatureGate.svelte";
  import KeyPicker from "../components/KeyPicker.svelte";
  import SelectionHint from "../components/SelectionHint.svelte";
  import Toggle from "../components/Toggle.svelte";
  import { app } from "../lib/state.svelte";
  import type { DeviceSettings, KeyMap } from "../lib/types";
  import { plural } from "../lib/util";

  const layers = $derived(app.driver?.layers ?? 0);
  const layerName = (l: number) => (l === 0 ? "Base" : `Fn${l}`);
  const selected = $derived([...app.selection]);
  const map = $derived(app.remap.map);
  const first = $derived(selected[0] && map ? map[selected[0]] : null);

  $effect(() => {
    void app.revision;
    const layer = app.remap.layer;
    if (!app.driver?.has("remap")) return;
    app.driver.getKeymap(layer).then((m) => { if (app.remap.layer === layer) app.remap.map = m; }).catch(() => (app.remap.map = null));
  });

  async function assign(ids: string[], code: (id: string) => number | null, label: string) {
    const layer = app.remap.layer;
    const changes: KeyMap<number> = {};
    for (const id of ids) { const c = code(id); if (c != null) changes[id] = c; }
    if (!Object.keys(changes).length || !app.remap.map) return;
    const prev = Object.fromEntries(Object.keys(changes).map((id) => [id, app.remap.map![id]]));
    const ok = await app.apply(label, (d) => d.setKeymap(layer, changes), { reload: false, undo: (d) => d.setKeymap(layer, prev) });
    if (ok && app.remap.layer === layer) app.remap.map = { ...app.remap.map, ...changes };
  }

  // ---- Win / Mac, Win-lock
  let device = $state<DeviceSettings | null>(null);
  $effect(() => {
    void app.revision;
    if (app.driver?.has("os_mode")) app.driver.getDeviceSettings().then((d) => (device = d)).catch(() => (device = null));
  });
  async function setDevice(change: DeviceSettings, label: string) {
    const prev = Object.fromEntries(Object.keys(change).map((k) => [k, device?.[k as keyof DeviceSettings]])) as DeviceSettings;
    const ok = await app.apply(label, (d) => d.setDeviceSettings(change), { reload: false, undo: (d) => d.setDeviceSettings(prev) });
    if (ok) {
      device = { ...device, ...change };
      if (change.osMode) app.revision++; // the other mode has its own keymap
    }
  }
</script>

<div class="page">
  <SelectionHint what="remapping" />
  <div class="grid two">
    <FeatureGate feature="remap">
      <Card title="Remap keys" desc="Pick keys on the keyboard, then choose what they send. Saved on the keyboard (current profile and OS mode).">
        <div class="segmented" role="radiogroup" aria-label="Layer">
          {#each { length: layers } as _, l}
            <button class:active={app.remap.layer === l} role="radio" aria-checked={app.remap.layer === l}
              onclick={() => { app.remap.layer = l; app.remap.map = null; }}>{layerName(l)}</button>
          {/each}
        </div>
        <p class="note">{app.remap.layer === 0 ? "What each key sends normally."
          : `What keys send while Fn${app.remap.layer} is held. “Fn / transparent” falls through to the base layer.`}</p>
        {#if !map}
          <p class="muted">Reading keymap…</p>
        {:else if !selected.length}
          <p class="muted">Select one or more keys above.</p>
        {:else}
          <div class="field">
            <span>{selected.length === 1 ? app.keyName(selected[0]) : plural(selected.length, "key")} on {layerName(app.remap.layer)}</span>
            <KeyPicker label="Key action" value={first}
              onpick={(code) => assign(selected, () => code, `${plural(selected.length, "key")} → ${app.keycodeName(code)}`)} />
          </div>
          <div class="row gap wrap">
            <button class="btn ghost" onclick={() => assign(selected, (id) => app.defaultKeycode(id, app.remap.layer), "Reset to default")}>Reset to default</button>
          </div>
        {/if}
        {#if map}
          {@const changed = Object.keys(map).filter((id) => map[id] !== app.defaultKeycode(id, app.remap.layer))}
          <p class="note">{changed.length ? `${plural(changed.length, "key")} differ from the default on this layer (marked on the keyboard).` : "No changes on this layer."}
            {#if changed.length}<button class="btn small ghost" onclick={() => assign(changed, (id) => app.defaultKeycode(id, app.remap.layer), `Reset ${layerName(app.remap.layer)} layer`)}>Reset layer</button>{/if}
          </p>
        {/if}
      </Card>
    </FeatureGate>

    <FeatureGate feature="os_mode">
      <Card title="Win / Mac mode" desc="The keyboard keeps a separate keymap for each mode.">
        {#if device}
          <div class="segmented" role="radiogroup" aria-label="OS mode">
            <button class:active={device.osMode === "win"} role="radio" aria-checked={device.osMode === "win"}
              onclick={() => setDevice({ osMode: "win" }, "Windows mode")}>Windows</button>
            <button class:active={device.osMode === "mac"} role="radio" aria-checked={device.osMode === "mac"}
              onclick={() => setDevice({ osMode: "mac" }, "macOS mode")}>macOS</button>
          </div>
          {#if device.winLock !== undefined}
            <label class="row gap"><Toggle label="Lock Windows key" checked={!!device.winLock}
              onchange={(on) => setDevice({ winLock: on }, on ? "Windows key locked" : "Windows key unlocked")} /><span>Lock the Windows key</span></label>
          {/if}
        {:else}
          <p class="muted">Reading…</p>
        {/if}
      </Card>
    </FeatureGate>
  </div>
</div>
