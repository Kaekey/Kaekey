<script lang="ts">
  import Card from "../components/Card.svelte";
  import FeatureGate from "../components/FeatureGate.svelte";
  import Slider from "../components/Slider.svelte";
  import Toggle from "../components/Toggle.svelte";
  import type { Driver } from "../lib/drivers/base";
  import { app } from "../lib/state.svelte";
  import type { KeyMap, LightingInfo, LightingSettings, Rgb } from "../lib/types";
  import { hexToRgb, hslToRgb, plural } from "../lib/util";

  const swatches = ["#ff3b5c", "#ff9f1a", "#ffe14d", "#3ddc84", "#22d3ee", "#7c5cff", "#ff5cf0", "#ffffff"];
  const allKeys = $derived(app.def!.layout.flat());
  const toHex = ([r, g, b]: Rgb) => "#" + [r, g, b].map((v) => v.toString(16).padStart(2, "0")).join("");

  // ---- saved lighting -------------------------------------------------------
  let info = $state<LightingInfo | null>(null);
  const s = $derived(info?.settings);
  const isStatic = $derived(s?.effect === info?.staticEffect);
  const isCustom = $derived(s?.effect === info?.customEffect);

  $effect(() => {
    void app.revision; // reload after undo / profile switch
    if (app.driver?.has("rgb_effects")) app.driver.getLighting().then((l) => (info = l)).catch(() => (info = null));
  });

  async function set(change: Partial<LightingSettings>, label: string) {
    if (!info) return;
    const before = $state.snapshot(info.settings);
    const prev = Object.fromEntries(Object.keys(change).map((k) => [k, before[k as keyof LightingSettings]])) as Partial<LightingSettings>;
    Object.assign(info.settings, change); // optimistic
    const ok = await app.apply(label, (d) => d.setLighting(change), { reload: false, undo: (d) => d.setLighting(prev) });
    if (!ok) info.settings = before;
  }

  function setSlot(i: number, hex: string) {
    const colors = $state.snapshot(info!.settings.colors);
    colors[i] = hexToRgb(hex);
    set({ colors }, `Colour ${i + 1} set`);
  }

  // ---- live colours ---------------------------------------------------------
  function push(colors: KeyMap<Rgb>, label: string) {
    app.apply(label, async (d) => {
      await d.rgbLiveSet(colors);
      Object.assign(app.liveColors, colors);
    }, { reload: false });
  }
  const paint = (ids: string[]) => Object.fromEntries(ids.map((id) => [id, hexToRgb(app.ui.color)]));

  function rainbow() {
    // Hue follows each key's horizontal position.
    const colors: KeyMap<Rgb> = {};
    const width = Math.max(...app.def!.layout.map((row) => row.reduce((s, k) => s + (k.x ?? 0) + (k.w ?? 1), 0)));
    for (const row of app.def!.layout) {
      let x = 0;
      for (const k of row) {
        x += k.x ?? 0;
        colors[k.id] = hslToRgb((x / width) * 360, 1, 0.5);
        x += k.w ?? 1;
      }
    }
    push(colors, "Rainbow");
  }

  /** Keep the painted colours: save them per key and switch to the custom effect. */
  async function savePainted() {
    if (!info || info.customEffect == null) return;
    const painted = $state.snapshot(app.liveColors);
    let before: { colors: KeyMap<Rgb>; lighting: LightingSettings } | null = null;
    const ok = await app.apply(`Saved ${plural(Object.keys(painted).length, "key colour")} to the keyboard`, async (d: Driver) => {
      before ??= { colors: await d.getKeyColors(), lighting: (await d.getLighting()).settings };
      await d.setKeyColors(painted);
      await d.setLighting({ effect: info!.customEffect, on: true });
      await d.rgbLiveRelease();
    }, { reload: false, undo: async (d) => {
      if (!before) return;
      await d.setKeyColors(Object.fromEntries(Object.keys(painted).map((id) => [id, before!.colors[id]])));
      await d.setLighting({ effect: before.lighting.effect, on: before.lighting.on });
    } });
    if (ok) {
      app.liveColors = {};
      app.revision++;
    }
  }

  async function showSaved() {
    await app.apply(null, async (d) => {
      const saved = await d.getKeyColors();
      await d.rgbLiveSet(saved);
      app.liveColors = saved;
    }, { reload: false });
  }
</script>

<div class="page">
  <div class="grid two">
    <FeatureGate feature="rgb_effects">
      <Card title="Lighting effect" desc="Saved on the keyboard (per profile).">
        {#snippet actions()}
          {#if s}<Toggle label="Lighting on" checked={s.on} onchange={(on) => set({ on }, on ? "Lighting on" : "Lighting off")} />{/if}
        {/snippet}
        {#if info && s}
          <div class="choice-grid" role="radiogroup" aria-label="Effect">
            {#each info.effects as name, i}
              <button class="choice" class:active={s.effect === i} role="radio" aria-checked={s.effect === i} disabled={!s.on}
                onclick={() => set({ effect: i }, `Effect: ${name}`)}>{name}</button>
            {/each}
          </div>
          <div class="fields">
            <div class="field"><span>Brightness</span>
              <Slider min={0} max={info.maxBrightness} step={1} value={s.brightness} label="Brightness" unit="" disabled={!s.on}
                onchange={(v) => set({ brightness: v }, `Brightness ${v}`)} /></div>
            <div class="field"><span>Speed</span>
              <Slider min={0} max={info.maxSpeed} step={1} value={s.speed} label="Speed" unit="" disabled={!s.on || isStatic || isCustom}
                onchange={(v) => set({ speed: v }, `Speed ${v}`)} /></div>
          </div>
          <div class="row between wrap gap">
            <label class="row gap"><Toggle label="Reverse direction" checked={s.direction} disabled={!s.on || isStatic || isCustom}
              onchange={(on) => set({ direction: on }, on ? "Direction reversed" : "Direction normal")} /><span>Reverse direction</span></label>
            <label class="row gap"><span class="muted small">Turn off after</span>
              <select class="input" aria-label="Sleep timer" value={s.sleepMinutes}
                onchange={(e) => set({ sleepMinutes: +e.currentTarget.value }, "Sleep timer set")}>
                {#each info.sleepOptions as m}<option value={m}>{m ? `${m} min idle` : "Never"}</option>{/each}
              </select></label>
          </div>
        {:else}
          <p class="muted">Reading lighting…</p>
        {/if}
      </Card>
    </FeatureGate>

    {#if info && s && app.driver?.has("rgb_effects")}
      <Card title="Colours" desc={isCustom ? "The custom effect shows the per-key colours saved below." : "Colour slots used by the static and animated effects."}>
        <div class="slots">
          {#each s.colors as c, i}
            <label class="slot" class:active={(isStatic && s.staticColor === i) || (!isStatic && s.effectColor === i + 1)}>
              <input type="color" value={toHex(c)} aria-label="Colour slot {i + 1}" onchange={(e) => setSlot(i, e.currentTarget.value)} />
              {i + 1}
            </label>
          {/each}
        </div>
        {#if isStatic}
          <span class="label">Static colour</span>
          <div class="segmented wrap" role="radiogroup" aria-label="Static colour">
            {#each s.colors as _, i}
              <button class:active={s.staticColor === i} role="radio" aria-checked={s.staticColor === i}
                onclick={() => set({ staticColor: i }, `Static colour ${i + 1}`)}>{i + 1}</button>
            {/each}
            <button class:active={s.staticColor === 7} role="radio" aria-checked={s.staticColor === 7}
              onclick={() => set({ staticColor: 7 }, "Multicolour")}>Multi</button>
          </div>
        {:else if !isCustom}
          <span class="label">Effect colour</span>
          <div class="segmented wrap" role="radiogroup" aria-label="Effect colour">
            <button class:active={s.effectColor === 0} role="radio" aria-checked={s.effectColor === 0}
              onclick={() => set({ effectColor: 0 }, "Rainbow colours")}>Rainbow</button>
            {#each s.colors as _, i}
              <button class:active={s.effectColor === i + 1} role="radio" aria-checked={s.effectColor === i + 1}
                onclick={() => set({ effectColor: i + 1 }, `Effect colour ${i + 1}`)}>{i + 1}</button>
            {/each}
          </div>
        {/if}
      </Card>
    {/if}

    <FeatureGate feature="rgb_live">
      <Card title="Paint keys"
        desc="Paint keys instantly. Painted colours are temporary until you save them as the keyboard's per-key colours.">
        <div class="row gap">
          <input type="color" aria-label="Colour" bind:value={app.ui.color} />
          <code>{app.ui.color.toUpperCase()}</code>
        </div>
        <div class="swatches">
          {#each swatches as sw}
            <button class="swatch" style:background={sw} aria-label="Use {sw}" onclick={() => (app.ui.color = sw)}></button>
          {/each}
        </div>
        <div class="row gap wrap">
          <button class="btn primary" disabled={!app.selection.size}
            onclick={() => push(paint([...app.selection]), `Painted ${plural(app.selection.size, "key")}`)}>Paint selected</button>
          <button class="btn" onclick={() => push(paint(allKeys.map((k) => k.id)), "Filled all keys")}>Fill all</button>
          <button class="btn" onclick={rainbow}>Rainbow</button>
          <button class="btn ghost" onclick={() => app.apply("Painting stopped", async (d) => {
            await d.rgbLiveRelease();
            app.liveColors = {};
          }, { reload: false })}>Stop painting</button>
        </div>
        {#if app.driver?.has("rgb_effects") && info?.customEffect != null}
          <div class="row gap wrap">
            <button class="btn" disabled={!Object.keys(app.liveColors).length} onclick={savePainted}>Save painted keys to keyboard</button>
            <button class="btn ghost" onclick={showSaved}>Load saved colours</button>
          </div>
          <p class="note">Saving switches the effect to “{info.effects[info.customEffect]}”, which shows the saved per-key colours.</p>
        {/if}
      </Card>
    </FeatureGate>
  </div>
</div>
