<script lang="ts">
  import Card from "../components/Card.svelte";
  import FeatureGate from "../components/FeatureGate.svelte";
  import KeyPicker from "../components/KeyPicker.svelte";
  import SelectionHint from "../components/SelectionHint.svelte";
  import Toggle from "../components/Toggle.svelte";
  import {
    decodeMacroBind,
    encodeMacroBind,
    EPOMAKER_MODIFIERS,
    FN_KEY_CODE,
    MACRO_MODES,
    MAX_MACRO_SLOTS,
  } from "../lib/epomaker-macro";
  import { isAbortError } from "../lib/drivers/base";
  import { app } from "../lib/state.svelte";
  import type { DeviceSettings, KeyMap } from "../lib/types";
  import { plural } from "../lib/util";

  const layers = $derived(app.driver?.layers ?? 0);
  const isEpomaker = $derived(app.driver?.keycodeSet === "epomaker");
  const layerName = (l: number) => (l === 0 ? "Base" : `Fn${l}`);
  const selected = $derived([...app.selection]);
  const map = $derived(app.remap.map);
  const first = $derived(selected[0] && map ? map[selected[0]] : null);
  const firstMacro = $derived(first != null && isEpomaker ? decodeMacroBind(first) : null);
  const firstPrefixed = $derived(first != null && isEpomaker && (first & 0xff0000) !== 0);
  const firstModMask = $derived(first != null && isEpomaker && !firstPrefixed ? ((first >> 8) & 0xff) : 0);
  const firstBaseHid = $derived(
    first != null && isEpomaker
      ? (firstMacro ? null : (firstPrefixed ? first : (first & 0xff)))
      : first,
  );

  let baseMap = $state<KeyMap<number> | null>(null);
  let mapError = $state<string | null>(null);
  const fnKeys = $derived(
    baseMap ? Object.entries(baseMap).filter(([, code]) => code === FN_KEY_CODE).map(([id]) => id) : [],
  );

  let macroSlot = $state(0);
  let macroMode = $state(0);

  $effect(() => {
    if (firstMacro) {
      macroSlot = firstMacro.slot;
      macroMode = firstMacro.mode;
    }
  });

  async function loadKeymap(layer: number, signal?: AbortSignal) {
    const drv = app.driver;
    if (!drv?.has("remap")) return;
    mapError = null;
    try {
      const m = await drv.getKeymap(layer, signal);
      if (signal?.aborted) return;
      if (app.remap.layer === layer) app.remap.map = m;
      if (layer === 0) baseMap = m;
      if (layer !== 0 && isEpomaker) {
        const bm = await drv.getKeymap(0, signal);
        if (!signal?.aborted) baseMap = bm;
      }
    } catch (e) {
      if (signal?.aborted || isAbortError(e)) return;
      app.remap.map = null;
      mapError = (e as Error).message;
    }
  }

  $effect(() => {
    void app.revision;
    void app.driver;
    const layer = app.remap.layer;
    const ac = new AbortController();
    void loadKeymap(layer, ac.signal);
    return () => ac.abort();
  });

  async function assign(ids: string[], code: (id: string) => number | null, label: string) {
    const layer = app.remap.layer;
    const changes: KeyMap<number> = {};
    for (const id of ids) { const c = code(id); if (c != null) changes[id] = c; }
    if (!Object.keys(changes).length || !app.remap.map) return;
    const prev = Object.fromEntries(Object.keys(changes).map((id) => [id, app.remap.map![id]]));
    const ok = await app.apply(label, (d) => d.setKeymap(layer, changes), { reload: false, undo: (d) => d.setKeymap(layer, prev) });
    if (ok && app.remap.layer === layer) {
      app.remap.map = { ...app.remap.map, ...changes };
      if (layer === 0) {
        baseMap = app.remap.map;
        void app.loadAdvanced();
      }
    }
  }

  async function assignFnOnBase(targetId: string, move: boolean) {
    if (!baseMap) return;
    const changes: KeyMap<number> = { [targetId]: FN_KEY_CODE };
    if (move) {
      for (const oldId of fnKeys) {
        if (oldId === targetId) continue;
        const defCode = app.defaultKeycode(oldId, 0);
        if (defCode != null && defCode !== FN_KEY_CODE) changes[oldId] = defCode;
      }
    }
    const prev = Object.fromEntries(Object.keys(changes).map((id) => [id, baseMap![id]]));
    const label = move ? `Moved Fn to ${app.keyName(targetId)}` : `Added Fn on ${app.keyName(targetId)}`;
    const ok = await app.apply(label, (d) => d.setKeymap(0, changes), { reload: false, undo: (d) => d.setKeymap(0, prev) });
    if (ok) {
      baseMap = { ...baseMap, ...changes };
      if (app.remap.layer === 0 && app.remap.map) app.remap.map = { ...app.remap.map, ...changes };
      void app.loadAdvanced();
    }
  }

  function pickKey(code: number) {
    const combined = isEpomaker && code > 0 && code <= 0xff ? ((firstModMask << 8) | code) : code;
    assign(selected, () => combined, `${plural(selected.length, "key")} → ${app.keycodeName(combined)}`);
  }

  function toggleModifier(mask: number) {
    if (!isEpomaker || !selected.length || !map || firstPrefixed) return;
    const nextMod = firstModMask ^ mask;
    const hid = firstBaseHid && firstBaseHid > 0 && firstBaseHid <= 0xff ? firstBaseHid : 0;
    const combined = (nextMod << 8) | hid;
    assign(selected, () => combined, `${plural(selected.length, "key")} → ${app.keycodeName(combined)}`);
  }

  function bindMacro() {
    const code = encodeMacroBind(macroSlot, macroMode);
    assign(selected, () => code, `${plural(selected.length, "key")} → ${app.keycodeName(code)}`);
  }

  // ---- Win / Mac, Win-lock, Fn layer index
  let device = $state<DeviceSettings | null>(null);
  let deviceError = $state<string | null>(null);

  async function loadDevice(signal?: AbortSignal) {
    const drv = app.driver;
    if (!drv?.has("os_mode")) { device = null; deviceError = null; return; }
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
          {#if mapError}
            <div class="row between wrap gap">
              <p class="note warn-text">Couldn't read keymap: {mapError}</p>
              <button type="button" class="btn small" onclick={() => loadKeymap(app.remap.layer)}>Retry</button>
            </div>
          {:else}
            <p class="muted">Reading keymap…</p>
          {/if}
        {:else if !selected.length}
          <p class="muted">Select one or more keys above.</p>
        {:else}
          <div class="field">
            <div class="row between">
              <span>{selected.length === 1 ? app.keyName(selected[0]) : plural(selected.length, "key")} on {layerName(app.remap.layer)}</span>
              {#if isEpomaker && first != null && (firstModMask !== 0 || firstMacro)}
                <span class="badge ok">{app.keycodeName(first)}</span>
              {/if}
            </div>
            <KeyPicker label="Key action" value={firstBaseHid} onpick={pickKey} />
          </div>

          {#if isEpomaker}
            <div class="field">
              <span>Combo modifiers (e.g. Ctrl + C, Alt + F4)</span>
              <div class="row gap wrap">
                {#each EPOMAKER_MODIFIERS as m (m.mask)}
                  <button type="button" class="btn small" class:primary={(firstModMask & m.mask) !== 0}
                    disabled={firstPrefixed}
                    title={firstPrefixed ? "Modifiers apply to keyboard keys only" : m.full}
                    onclick={() => toggleModifier(m.mask)}>{m.label}</button>
                {/each}
              </div>
            </div>

            {#if app.remap.layer === 0 && app.driver?.has("macros")}
              <div class="field">
                <span>Bind onboard macro</span>
                <div class="row gap wrap">
                  <select class="input" bind:value={macroSlot} aria-label="Macro slot" style="width:auto">
                    {#each { length: MAX_MACRO_SLOTS } as _, i}
                      <option value={i}>Macro M{i + 1}</option>
                    {/each}
                  </select>
                  <select class="input" bind:value={macroMode} aria-label="Macro mode" style="width:auto">
                    {#each MACRO_MODES as m}
                      <option value={m.value}>{m.label}</option>
                    {/each}
                  </select>
                  <button type="button" class="btn small" onclick={bindMacro}>Bind</button>
                </div>
              </div>
            {/if}
          {/if}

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

    <div class="stack" style="gap: 16px">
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
          {:else if deviceError}
            <div class="row between wrap gap">
              <p class="note warn-text">Couldn't read OS mode: {deviceError}</p>
              <button type="button" class="btn small" onclick={() => loadDevice()}>Retry</button>
            </div>
          {:else}
            <p class="muted">Reading…</p>
          {/if}
        </Card>
      </FeatureGate>

      {#if isEpomaker && (device?.fnIndex !== undefined || baseMap)}
        <Card title="Fn key position & layer" desc="Choose which Fn layer holding Fn activates, or relocate the physical Fn key to another key (e.g. Caps Lock).">
          {#if device?.fnIndex !== undefined}
            <div class="field">
              <span>Active Fn layer (when Fn is held)</span>
              <div class="segmented" role="radiogroup" aria-label="Active Fn layer">
                {#each [0, 1, 2] as idx}
                  <button class:active={device.fnIndex === idx} role="radio" aria-checked={device.fnIndex === idx}
                    onclick={() => setDevice({ fnIndex: idx }, `Active Fn layer: Fn${idx + 1}`)}>Fn{idx + 1}</button>
                {/each}
              </div>
            </div>
          {/if}
          {#if baseMap}
            <div class="field">
              <div class="row between wrap gap">
                <span>Current Fn key{fnKeys.length > 1 ? "s" : ""}</span>
                <span class="badge ok">
                  {fnKeys.length ? fnKeys.map((id) => app.keyName(id)).join(", ") : "None assigned"}
                </span>
              </div>
              <div class="row gap wrap">
                <button type="button" class="btn small" disabled={selected.length !== 1}
                  onclick={() => assignFnOnBase(selected[0], true)}>
                  Move Fn to {selected.length === 1 ? app.keyName(selected[0]) : "selected key"}
                </button>
                <button type="button" class="btn small ghost" disabled={selected.length !== 1}
                  onclick={() => assignFnOnBase(selected[0], false)}>
                  Add extra Fn
                </button>
              </div>
              <p class="note">Select a single key above to move or duplicate the Fn modifier on the Base layer (undoable).</p>
            </div>
          {/if}
        </Card>
      {/if}
    </div>
  </div>
</div>
