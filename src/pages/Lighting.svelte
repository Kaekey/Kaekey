<script lang="ts">
  import AngleDial from "../components/AngleDial.svelte";
  import Card from "../components/Card.svelte";
  import FeatureGate from "../components/FeatureGate.svelte";
  import Slider from "../components/Slider.svelte";
  import Toggle from "../components/Toggle.svelte";
  import type { Driver } from "../lib/drivers/base";
  import { app } from "../lib/state.svelte";
  import type {
    EffectDirectionControl, KeyMap, LightingInfo, LightingSettings, Rgb, SideLightingInfo, SideLightingSettings,
  } from "../lib/types";
  import { hexToRgb, hslToRgb, plural } from "../lib/util";
  import { keyCenters, renderAngledWave } from "../lib/wave";

  const swatches = ["#ff3b5c", "#ff9f1a", "#ffe14d", "#3ddc84", "#22d3ee", "#7c5cff", "#ff5cf0", "#ffffff"];
  const allKeys = $derived(app.def!.layout.flat());
  const centers = $derived(keyCenters(app.def!.layout));
  const toHex = ([r, g, b]: Rgb) => "#" + [r, g, b].map((v) => v.toString(16).padStart(2, "0")).join("");

  const DEFAULT_ANGLE_2WAY: EffectDirectionControl = {
    kind: "angle",
    angles: [
      { value: 0, angle: 0, label: "Left → Right" },
      { value: 1, angle: 180, label: "Right → Left" },
    ],
  };

  // ---- saved lighting -------------------------------------------------------
  let info = $state<LightingInfo | null>(null);
  const s = $derived(info?.settings);
  const isStatic = $derived(s?.effect === info?.staticEffect);
  const isCustom = $derived(s?.effect === info?.customEffect);
  const dirControl = $derived<EffectDirectionControl | null>(
    !info || !s
      ? null
      : (info.effectDirections
          ? (info.effectDirections[s.effect] ?? null)
          : (!isStatic && !isCustom ? DEFAULT_ANGLE_2WAY : null)),
  );
  const currentOpt = $derived(s?.option ?? (s?.direction ? 1 : 0));
  const currentAngle = $derived(
    dirControl?.kind === "angle"
      ? (dirControl.angles.find((a) => a.value === currentOpt)?.angle ?? dirControl.angles[0].angle)
      : 0,
  );

  // ---- light bar & side strips (rgb_side) -----------------------------------
  let sideInfo = $state<SideLightingInfo | null>(null);
  const side = $derived(sideInfo?.settings);
  const sideIsStatic = $derived(side?.effect === sideInfo?.staticEffect);
  const sideAlwaysRainbow = $derived(!!(side && sideInfo?.alwaysRainbow?.includes(side.effect)));

  $effect(() => {
    void app.revision; // reload after undo / profile switch
    const drv = app.driver;
    if (drv?.has("rgb_effects")) drv.getLighting().then((l) => (info = l)).catch(() => (info = null));
    else info = null;
    if (drv?.has("rgb_side")) drv.getSideLighting().then((l) => (sideInfo = l)).catch(() => (sideInfo = null));
    else sideInfo = null;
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

  async function setSide(change: Partial<SideLightingSettings>, label: string) {
    if (!sideInfo) return;
    const before = $state.snapshot(sideInfo.settings);
    const prev = Object.fromEntries(Object.keys(change).map((k) => [k, before[k as keyof SideLightingSettings]])) as Partial<SideLightingSettings>;
    Object.assign(sideInfo.settings, change); // optimistic
    const ok = await app.apply(label, (d) => d.setSideLighting(change), { reload: false, undo: (d) => d.setSideLighting(prev) });
    if (!ok) sideInfo.settings = before;
  }

  // ---- live 360-degree angled wave -----------------------------------------
  let waveRunning = $state(false);
  let waveAngle = $state(45);
  let waveSpeed = $state(0.8);        // cycles per second
  let waveBrightness = $state(100);   // percent
  let waveRainbow = $state(true);
  let waveColor = $state("#7c5cff");
  let waveToken = 0;
  let waveLoop: Promise<void> | null = null;

  function startWave() {
    const drv = app.driver;
    if (!drv?.has("rgb_live") || waveRunning) return;
    waveRunning = true;
    const myToken = ++waveToken;
    const frameIntervalMs = 50; // ~20 fps; serialized per device so USB never backs up
    let phase = 0;
    let lastTs = performance.now();

    waveLoop = (async () => {
      try {
        while (waveRunning && waveToken === myToken && app.driver === drv) {
          const now = performance.now();
          const dt = Math.min(0.25, (now - lastTs) / 1000);
          lastTs = now;
          phase = (phase + dt * waveSpeed) % 1;

          const frame = renderAngledWave(centers, {
            angleDeg: waveAngle,
            phase,
            rainbow: waveRainbow,
            color: hexToRgb(waveColor),
            brightness: waveBrightness / 100,
          });
          app.liveColors = frame;
          await drv.rgbLiveSet(frame);

          const elapsed = performance.now() - now;
          const wait = Math.max(10, frameIntervalMs - elapsed);
          await new Promise<void>((r) => setTimeout(r, wait));
        }
      } catch {
        // Disconnect or HID error ends the stream cleanly.
      } finally {
        if (waveToken === myToken) waveRunning = false;
      }
    })();
  }

  async function stopWave(release = true) {
    const wasRunning = waveRunning;
    waveRunning = false;
    waveToken++;
    if (waveLoop) {
      await waveLoop.catch(() => undefined);
      waveLoop = null;
    }
    if (release && wasRunning && app.driver?.has("rgb_live")) {
      await app.apply("Live wave stopped", async (d) => {
        await d.rgbLiveRelease();
        app.liveColors = {};
      }, { reload: false });
    }
  }

  // Stop live wave cleanly on page leave or driver disconnect/switch.
  $effect(() => {
    const drv = app.driver;
    return () => {
      if (!waveRunning) return;
      waveRunning = false;
      waveToken++;
      const loop = waveLoop;
      waveLoop = null;
      (loop ?? Promise.resolve()).finally(() => {
        if (drv && app.driver === drv && drv.has("rgb_live")) {
          drv.rgbLiveRelease().catch(() => undefined);
          app.liveColors = {};
        }
      });
    };
  });

  // ---- live colours (paint keys) -------------------------------------------
  async function push(colors: KeyMap<Rgb>, label: string) {
    if (waveRunning) await stopWave(false);
    await app.apply(label, async (d) => {
      await d.rgbLiveSet(colors);
      Object.assign(app.liveColors, colors);
    }, { reload: false });
  }
  const paint = (ids: string[]) => Object.fromEntries(ids.map((id) => [id, hexToRgb(app.ui.color)]));

  function rainbow() {
    // Hue follows each key's horizontal position.
    const colors: KeyMap<Rgb> = {};
    const width = Math.max(...app.def!.layout.map((row) => row.reduce((sum, k) => sum + (k.x ?? 0) + (k.w ?? 1), 0)));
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
    if (waveRunning) await stopWave(false);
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
    if (waveRunning) await stopWave(false);
    await app.apply(null, async (d) => {
      const saved = await d.getKeyColors();
      await d.rgbLiveSet(saved);
      app.liveColors = saved;
    }, { reload: false });
  }

  async function stopPainting() {
    if (waveRunning) {
      await stopWave(true);
      return;
    }
    await app.apply("Painting stopped", async (d) => {
      await d.rgbLiveRelease();
      app.liveColors = {};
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

          {#if dirControl?.kind === "angle"}
            <div class="field">
              <span>Direction</span>
              <AngleDial
                label="Effect direction"
                angle={currentAngle}
                snaps={dirControl.angles}
                disabled={!s.on}
                onchange={(deg, snapVal) => {
                  const opt = snapVal ?? 0;
                  set({ option: opt, direction: opt === 1 }, `Direction ${deg}°`);
                }}
              />
            </div>
          {:else if dirControl?.kind === "variant"}
            <div class="field">
              <span>Pattern style</span>
              <div class="segmented wrap" role="radiogroup" aria-label="Pattern style">
                {#each dirControl.options as opt}
                  <button
                    class:active={currentOpt === opt.value}
                    role="radio"
                    aria-checked={currentOpt === opt.value}
                    disabled={!s.on}
                    onclick={() => set({ option: opt.value, direction: opt.value === 1 }, `Style: ${opt.label}`)}
                  >{opt.label}</button>
                {/each}
              </div>
            </div>
          {/if}

          <div class="row between wrap gap">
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

    {#if app.driver?.has("rgb_side")}
      <Card title="Light bar & side strips"
        desc="Controls the side strips and logo light bar together (same as Fn + Del; charging status overrides the front bar).">
        {#snippet actions()}
          {#if side}<Toggle label="Light bar on" checked={side.on} onchange={(on) => setSide({ on }, on ? "Light bar on" : "Light bar off")} />{/if}
        {/snippet}
        {#if sideInfo && side}
          <div class="choice-grid" role="radiogroup" aria-label="Light bar effect">
            {#each sideInfo.effects as name, i}
              <button class="choice" class:active={side.effect === i} role="radio" aria-checked={side.effect === i} disabled={!side.on}
                onclick={() => setSide({ effect: i }, `Light bar: ${name}`)}>{name}</button>
            {/each}
          </div>
          <div class="fields">
            <div class="field"><span>Brightness</span>
              <Slider min={sideInfo.minBrightness ?? 0} max={sideInfo.maxBrightness} step={1} value={side.brightness} label="Light bar brightness" unit="" disabled={!side.on}
                onchange={(v) => setSide({ brightness: v }, `Light bar brightness ${v}`)} /></div>
            <div class="field"><span>Speed</span>
              <Slider min={0} max={sideInfo.maxSpeed} step={1} value={side.speed} label="Light bar speed" unit="" disabled={!side.on || sideIsStatic}
                onchange={(v) => setSide({ speed: v }, `Light bar speed ${v}`)} /></div>
          </div>
          {#if !sideAlwaysRainbow}
            <div class="row between wrap gap">
              <label class="row gap">
                <Toggle label="Light bar rainbow" checked={side.rainbow} disabled={!side.on}
                  onchange={(rainbow) => setSide({ rainbow }, rainbow ? "Light bar rainbow" : "Light bar fixed colour")} />
                <span>Rainbow</span>
              </label>
              {#if !side.rainbow}
                <div class="row gap">
                  <input type="color" aria-label="Light bar colour" value={toHex(side.color)} disabled={!side.on}
                    onchange={(e) => setSide({ color: hexToRgb(e.currentTarget.value), rainbow: false }, "Light bar colour set")} />
                  <code>{toHex(side.color).toUpperCase()}</code>
                </div>
              {/if}
            </div>
            {#if !side.rainbow}
              <div class="swatches">
                {#each swatches as sw}
                  <button class="swatch" style:background={sw} aria-label="Use {sw} for light bar" disabled={!side.on}
                    onclick={() => setSide({ color: hexToRgb(sw), rainbow: false }, "Light bar colour set")}></button>
                {/each}
              </div>
            {/if}
          {:else}
            <p class="note">Neon automatically cycles through all colours.</p>
          {/if}
        {:else}
          <p class="muted">Reading light bar…</p>
        {/if}
      </Card>
    {/if}

    <FeatureGate feature="rgb_live">
      <Card title="Live angled wave (360°)"
        desc="Stream a wave at any angle (0°–359°) directly to the keyboard's RAM while this page is open.">
        {#snippet actions()}
          <div class="row gap">
            {#if waveRunning}<span class="badge ok">Live</span>{/if}
            <button class="btn small" class:primary={!waveRunning}
              onclick={() => (waveRunning ? stopWave(true) : startWave())}>
              {waveRunning ? "Stop" : "Start"}
            </button>
          </div>
        {/snippet}
        <AngleDial
          label="Wave angle"
          angle={waveAngle}
          oninput={(deg) => (waveAngle = deg)}
          onchange={(deg) => (waveAngle = deg)}
        />
        <div class="fields">
          <div class="field"><span>Speed</span>
            <Slider min={0.2} max={2.5} step={0.1} value={waveSpeed} label="Wave speed" unit="Hz"
              oninput={(v) => (waveSpeed = v)} onchange={(v) => (waveSpeed = v)} /></div>
          <div class="field"><span>Brightness</span>
            <Slider min={10} max={100} step={5} value={waveBrightness} label="Wave brightness" unit="%"
              oninput={(v) => (waveBrightness = v)} onchange={(v) => (waveBrightness = v)} /></div>
        </div>
        <div class="row between wrap gap">
          <label class="row gap">
            <Toggle label="Rainbow wave" checked={waveRainbow} onchange={(on) => (waveRainbow = on)} />
            <span>Rainbow</span>
          </label>
          {#if !waveRainbow}
            <div class="row gap">
              <input type="color" aria-label="Wave colour" bind:value={waveColor} />
              <code>{waveColor.toUpperCase()}</code>
            </div>
          {/if}
        </div>
        {#if !waveRainbow}
          <div class="swatches">
            {#each swatches as sw}
              <button class="swatch" style:background={sw} aria-label="Use {sw} for wave" onclick={() => (waveColor = sw)}></button>
            {/each}
          </div>
        {/if}
        <p class="note">Hold Shift while dragging the dial for 15° steps. Stopping restores your saved keyboard effect.</p>
      </Card>
    </FeatureGate>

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
          <button class="btn ghost" onclick={stopPainting}>Stop painting</button>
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
