<script lang="ts">
  import Card from "../components/Card.svelte";
  import FeatureGate from "../components/FeatureGate.svelte";
  import HelpTip, { type HelpDiagram } from "../components/HelpTip.svelte";
  import KeyPicker from "../components/KeyPicker.svelte";
  import Slider from "../components/Slider.svelte";
  import { DEFAULT_ADVANCED_KEY_CONSTRAINTS, isAbortError } from "../lib/drivers/base";
  import { app } from "../lib/state.svelte";
  import type { AdvancedKey, AdvancedKeyType, Keycode } from "../lib/types";

  type Editable = Exclude<AdvancedKeyType, "macro" | "unknown">;
  const TYPES: { type: Editable; name: string; desc: string; help: string; tip?: string; diagram?: HelpDiagram; pair?: boolean }[] = [
    {
      type: "mod_tap", name: "Mod-tap", desc: "Tap for one action, hold for another.",
      help: "A quick tap sends the Tap key; holding past the hold time sends the Hold key instead.",
      tip: "Popular setup: Caps Lock → tap for Escape, hold for Left Ctrl.",
    },
    {
      type: "toggle", name: "Toggle", desc: "Tap to latch an action on, tap again to release it.",
      help: "Turns a momentary key into an on/off switch so you don't have to keep holding it down.",
      tip: "Handy for crouch, sprint, or push-to-talk.",
    },
    {
      type: "release", name: "Release trigger", desc: "Fire an action when the key is released.",
      help: "Sends a brief keypress only when you lift your finger off the key instead of when pressing it down.",
    },
    {
      type: "dks", name: "Dynamic keystroke", desc: "Up to 4 actions on press, bottom-out and release stages.",
      help: "Bind different keys to different depths of a single keypress: half-press down, full bottom-out, lifting off bottom, and full release.",
      tip: "Classic example: half-press W to walk, bottom-out W to hold Shift+W (sprint).",
      diagram: "dks",
    },
    {
      type: "multi_point", name: "Multi-point", desc: "Different actions at up to 3 press depths.",
      help: "Fires up to three independent actions as the key passes each chosen depth on the way down.",
    },
    {
      type: "combo_burst", name: "Combo burst", desc: "Presses 2 or 3 keys simultaneously from a single keypress.",
      help: "Pressing one physical key outputs 2 or 3 normal keys together without needing a timed macro.",
    },
    {
      type: "socd", name: "SOCD", desc: "Two keys that cancel each other (e.g. A / D strafing).",
      help: "Simultaneous Opposite Cardinal Directions (also called Snap Tap): when you hold both keys at once, the keyboard resolves the conflict automatically instead of stopping movement.",
      tip: "Note: Counter-Strike 2 bans SOCD / Snap Tap in Valve servers.",
      diagram: "socd",
      pair: true,
    },
    {
      type: "depth_duel", name: "Depth duel", desc: "Two keys face off: whichever is pressed deeper wins.",
      help: "Compares live magnetic travel on two paired keys and only outputs whichever key is currently pressed further down.",
      pair: true,
    },
  ];
  const nameOf = (t: string) => TYPES.find((x) => x.type === t)?.name ?? t;
  const SOCD_MODES = ["Last pressed wins", "First key wins", "Second key wins", "Neutral (both cancel)"];
  // Dynamic-keystroke timeline: 4 press/release points and the spans between them (bit masks as the keyboard stores them).
  const STAGES = [["Press", 0x01], ["…", 0x02], ["Bottom out", 0x04], ["Held", 0x18], ["Leave bottom", 0x20], ["…", 0x40], ["Release", 0x80]] as const;

  const t = $derived(app.def!.travel);
  const supported = $derived(app.driver?.advancedKeyTypes ?? null);
  const availableTypes = $derived(supported ? TYPES.filter((x) => supported.has(x.type)) : TYPES);
  const constraints = $derived(app.driver?.advancedKeyConstraints ?? DEFAULT_ADVANCED_KEY_CONSTRAINTS);
  const dksMin = $derived(constraints.dksDepthRange?.[0] ?? t.min);
  const dksMax = $derived(constraints.dksDepthRange?.[1] ?? t.max);
  // Only offer keycodes this keyboard can store in an advanced key.
  const keyFilter = $derived.by(() => {
    const ok = app.driver?.advancedKeyCode;
    return ok ? (k: Keycode) => ok(k.code) : undefined;
  });
  const selected = $derived([...app.selection]);
  let type = $state<Editable>("mod_tap");
  const meta = $derived(TYPES.find((x) => x.type === type)!);

  $effect(() => {
    if (availableTypes.length && !availableTypes.some((x) => x.type === type)) {
      type = availableTypes[0].type;
    }
  });

  // form values
  let tap = $state<number | null>(null), hold = $state<number | null>(null), holdMs = $state(200);
  let code = $state<number | null>(null);
  let codes = $state<(number | null)[]>([null, null, null, null]);
  let masks = $state([0x01, 0, 0, 0]);
  let depth = $state(1.5);
  let depths = $state([1.0, 2.0, 3.0]);
  let socdMode = $state(0);

  $effect(() => {
    void app.revision;
    void app.driver;
    if (!app.driver?.has("advanced_keys")) return;
    const ac = new AbortController();
    void load(ac.signal);
    return () => ac.abort();
  });
  async function load(signal?: AbortSignal) {
    const drv = app.driver;
    if (!drv) return;
    try {
      const list = await drv.getAdvancedKeys(signal);
      if (!signal?.aborted) app.advanced = list;
    } catch (e) {
      if (signal?.aborted || isAbortError(e)) return;
      app.advanced = [];
    }
  }

  function describe(a: AdvancedKey): string {
    const n = (c: number) => app.keycodeName(c);
    switch (a.type) {
      case "mod_tap": return `Tap ${n(a.tap)}, hold ${n(a.hold)} (${a.holdMs} ms)`;
      case "toggle": return constraints.toggleMode === "tap_or_long"
        ? `Toggles ${n(a.code)} (${a.holdMs > 0 ? "long press" : "tap"})`
        : `Toggles ${n(a.code)}`;
      case "release": return `On release: ${n(a.code)}`;
      case "dks": return `${a.codes.filter(Boolean).map(n).join(", ")} (${a.depth.toFixed(2)} mm)`;
      case "multi_point": return a.codes.map((c, i) => (c ? `${n(c)} @ ${a.depths[i].toFixed(2)} mm` : "")).filter(Boolean).join(", ");
      case "combo_burst": return a.codes.filter(Boolean).map(n).join(" + ");
      case "socd": return `With ${app.keyName(a.other)} (${SOCD_MODES[a.mode] ?? a.mode})`;
      case "depth_duel": return `With ${app.keyName(a.other)}`;
      default: return "Set up in another app";
    }
  }

  function edit(a: AdvancedKey) {
    app.selection.clear();
    app.selection.add(a.key);
    if (a.type === "macro" || a.type === "unknown") return;
    type = a.type;
    if (a.type === "mod_tap") { tap = a.tap; hold = a.hold; holdMs = a.holdMs; }
    if (a.type === "toggle") { code = a.code; holdMs = a.holdMs; }
    if (a.type === "release") code = a.code;
    if (a.type === "dks") { codes = a.codes.map((c) => c || null); masks = [...a.masks]; depth = a.depth; }
    if (a.type === "multi_point") { codes = [...a.codes.map((c) => c || null), null]; depths = [...a.depths]; }
    if (a.type === "combo_burst") { codes = [a.codes[0] || null, a.codes[1] || null, a.codes[2] || null, null]; }
    if ("other" in a) { app.selection.add(a.other); if (a.type === "socd") socdMode = a.mode; }
  }

  const item = $derived.by((): AdvancedKey | null => {
    const [key, other] = selected;
    if (!key || (meta.pair && (!other || selected.length !== 2))) return null;
    const c = (v: number | null) => v ?? 0;
    switch (type) {
      case "mod_tap": return tap && hold ? { type, key, tap, hold, holdMs } : null;
      case "toggle": return code ? { type, key, code, holdMs } : null;
      case "release": return code ? { type, key, code } : null;
      case "dks": return codes.some(Boolean) ? { type, key, codes: codes.map(c), masks: [...masks], depth } : null;
      case "multi_point": return codes.slice(0, 3).some(Boolean) ? { type, key, codes: codes.slice(0, 3).map(c), depths: [...depths] } : null;
      case "combo_burst": {
        const list = codes.slice(0, 3).filter((v): v is number => !!v);
        return list.length >= 2 ? { type, key, codes: list } : null;
      }
      case "socd": return {
        type,
        key,
        other,
        mode: constraints.socdModes.includes(socdMode) ? socdMode : (constraints.socdModes[0] ?? 0),
      };
      case "depth_duel": return { type, key, other };
    }
  });

  /** Undo puts back whatever the involved keys had (or clears them). */
  function undoFor(keys: string[]) {
    const prev = app.advanced.filter((a) => keys.includes(a.key) || ("other" in a && keys.includes(a.other)));
    return async (d: import("../lib/drivers/base").Driver) => {
      for (const k of keys) await d.clearAdvancedKey(k);
      for (const a of prev) if (a.type !== "macro" && a.type !== "unknown") await d.setAdvancedKey(a);
    };
  }

  async function save() {
    const a = item;
    if (!a) return;
    const keys = "other" in a ? [a.key, a.other] : [a.key];
    if (await app.apply(`${nameOf(a.type)} on ${app.keyName(a.key)}`, (d) => d.setAdvancedKey(a), { reload: false, undo: undoFor(keys) })) await load();
  }

  async function remove(a: AdvancedKey) {
    if (await app.apply(`Removed ${nameOf(a.type)} from ${app.keyName(a.key)}`, (d) => d.clearAdvancedKey(a.key),
      { reload: false, undo: undoFor("other" in a ? [a.key, a.other] : [a.key]) })) await load();
  }
</script>

<div class="page">
  <div class="grid two">
    <FeatureGate feature="advanced_keys">
      <Card title="New advanced key" desc={meta.pair ? "Select exactly two keys on the keyboard." : "Select a key on the keyboard."}>
        <div class="choice-grid" role="radiogroup" aria-label="Type">
          {#each availableTypes as x}
            <button class="choice" class:active={type === x.type} role="radio" aria-checked={type === x.type} title={x.desc}
              onclick={() => (type = x.type)}>{x.name}</button>
          {/each}
        </div>
        <div class="row gap" style="align-items: center">
          <p class="note">{meta.desc}</p>
          <HelpTip term={meta.name} text={meta.help} tip={meta.tip} diagram={meta.diagram} />
        </div>

        {#if type === "mod_tap"}
          <div class="fields">
            <div class="field"><span>Tap</span><KeyPicker filter={keyFilter} label="Tap action" value={tap} onpick={(c) => (tap = c)} /></div>
            <div class="field"><span>Hold</span><KeyPicker filter={keyFilter} label="Hold action" value={hold} onpick={(c) => (hold = c)} /></div>
          </div>
        {:else if type === "toggle" || type === "release"}
          <div class="field"><span>Action</span><KeyPicker filter={keyFilter} label="Action" value={code} onpick={(c) => (code = c)} /></div>
        {:else if type === "dks"}
          <div class="field"><span>Press depth</span>
            <Slider min={dksMin} max={dksMax} step={t.step} value={depth} label="Press depth" onchange={(v) => (depth = v)} /></div>
          <div class="stage-grid" role="group" aria-label="Actions per stage">
            <span></span>{#each STAGES as [label]}<span class="head">{label}</span>{/each}
            {#each codes as c, i}
              <KeyPicker filter={keyFilter} label="Action {i + 1}" value={c} onpick={(v) => (codes[i] = v)} />
              {#each STAGES as [label, bit]}
                <input type="checkbox" aria-label="Action {i + 1}: {label}" checked={(masks[i] & bit) === bit}
                  onchange={(e) => (masks[i] = e.currentTarget.checked ? masks[i] | bit : masks[i] & ~bit)} />
              {/each}
            {/each}
          </div>
          <p class="note">Experimental: the stage layout follows the official app; the firmware's exact timing per stage isn't verified yet.</p>
        {:else if type === "multi_point"}
          {#each [0, 1, 2] as i}
            <div class="fields">
              <div class="field"><span>Action {i + 1}</span><KeyPicker filter={keyFilter} label="Action {i + 1}" value={codes[i]} onpick={(v) => (codes[i] = v)} /></div>
              <div class="field"><span>Depth</span>
                <Slider min={t.min} max={t.max} step={t.step} value={depths[i]} label="Depth {i + 1}" onchange={(v) => (depths[i] = v)} /></div>
            </div>
          {/each}
        {:else if type === "combo_burst"}
          <div class="fields">
            <div class="field"><span>Key 1</span><KeyPicker filter={keyFilter} label="Combo key 1" value={codes[0]} onpick={(v) => (codes[0] = v)} /></div>
            <div class="field"><span>Key 2</span><KeyPicker filter={keyFilter} label="Combo key 2" value={codes[1]} onpick={(v) => (codes[1] = v)} /></div>
          </div>
          <div class="field">
            <div class="row between">
              <span>Key 3 (optional)</span>
              {#if codes[2]}<button type="button" class="btn small ghost" onclick={() => (codes[2] = null)}>Clear</button>{/if}
            </div>
            <KeyPicker filter={keyFilter} label="Combo key 3" value={codes[2]} onpick={(v) => (codes[2] = v)} />
          </div>
        {:else if type === "socd"}
          {#if constraints.socdModes.length <= 1}
            <p class="note">Snap Tap: when both keys are pressed, {SOCD_MODES[constraints.socdModes[0] ?? 0]?.toLowerCase() ?? "the last pressed key wins"}.</p>
          {:else}
            <label class="field"><span>When both are pressed</span>
              <select class="input" bind:value={socdMode}>{#each constraints.socdModes as mode}<option value={mode}>{SOCD_MODES[mode] ?? mode}</option>{/each}</select></label>
          {/if}
        {/if}
        {#if type === "mod_tap" || (type === "toggle" && constraints.toggleMode === "ms")}
          <div class="field"><span>Hold time</span>
            <Slider min={10} max={1000} step={10} value={holdMs} unit="ms" label="Hold time" onchange={(v) => (holdMs = v)} /></div>
        {:else if type === "toggle" && constraints.toggleMode === "tap_or_long"}
          <div class="field"><span>Toggle mode</span>
            <div class="segmented" role="radiogroup" aria-label="Toggle mode">
              <button class:active={holdMs === 0} role="radio" aria-checked={holdMs === 0} onclick={() => (holdMs = 0)}>Tap to toggle</button>
              <button class:active={holdMs > 0} role="radio" aria-checked={holdMs > 0} onclick={() => (holdMs = 200)}>Long press</button>
            </div>
          </div>
        {/if}

        <div class="row between wrap gap">
          <span class="muted small">{selected.length ? selected.map((id) => app.keyName(id)).join(" + ") : "No key selected"}</span>
          <button class="btn primary" disabled={!item} onclick={save}>Save</button>
        </div>
      </Card>
    </FeatureGate>

    {#if app.driver?.has("advanced_keys")}
      <Card title="On this profile" desc="Saving over a key replaces what it had.">
        {#if app.advanced.length}
          <ul class="list">
            {#each app.advanced as a (a.key)}
              <li class="list-item">
                <div class="grow">
                  <strong>{app.keyName(a.key)}{"other" in a ? ` + ${app.keyName(a.other)}` : ""}</strong> <span class="muted small">({nameOf(a.type)})</span>
                  <span class="muted small">{describe(a)}</span>
                </div>
                {#if a.type !== "macro" && a.type !== "unknown"}<button class="btn small" onclick={() => edit(a)}>Edit</button>{/if}
                <button class="btn small ghost" onclick={() => remove(a)}>Remove</button>
              </li>
            {/each}
          </ul>
        {:else}
          <p class="muted">No advanced keys yet.</p>
        {/if}
      </Card>
    {/if}
  </div>
</div>
