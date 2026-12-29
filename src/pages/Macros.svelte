<script lang="ts">
  import Card from "../components/Card.svelte";
  import FeatureGate from "../components/FeatureGate.svelte";
  import KeyPicker from "../components/KeyPicker.svelte";
  import SelectionHint from "../components/SelectionHint.svelte";
  import { isAbortError } from "../lib/drivers/base";
  import { saveFile } from "../lib/platform";
  import { app } from "../lib/state.svelte";
  import { toast } from "../lib/toasts.svelte";
  import type { Keycode, KeyMap, MacroEvent, MacroInfo } from "../lib/types";
  import { plural } from "../lib/util";

  const macroCodec = $derived(app.driver?.macroCodec ?? null);
  const keycodeCodec = $derived(app.driver?.keycodeCodec ?? null);
  const macroKeyFilter = (k: Keycode) => (macroCodec ? macroCodec.isValidEventCode(k.code) : k.code > 0 && k.code <= 0xff);

  let info = $state<MacroInfo | null>(null);
  let loadError = $state<string | null>(null);
  let baseKeymap = $state<KeyMap<number> | null>(null);
  let activeSlot = $state(0);
  let importInput = $state<HTMLInputElement | undefined>();

  // Editable draft for the selected slot
  let events = $state<MacroEvent[]>([]);
  let repeat = $state(1);
  let dirty = $state(false);
  let textInput = $state("");
  let bulkDelayMs = $state(20);

  // Live recorder state
  let recording = $state(false);
  let recordFixedDelay = $state(false);
  let lastRecordTs = 0;

  // Bind-to-key controls
  let bindMode = $state(0);
  const selected = $derived([...app.selection]);
  const maxBytes = $derived(info?.maxBytes ?? macroCodec?.maxBytes ?? 0);
  const bytesUsed = $derived(macroCodec ? macroCodec.measureBytes(events) : 0);
  const overLimit = $derived(maxBytes > 0 && bytesUsed > maxBytes);

  const boundKeysBySlot = $derived.by(() => {
    const out = new Map<number, { keyId: string; mode: number }[]>();
    if (!baseKeymap || !keycodeCodec?.decodeMacroBind) return out;
    for (const [keyId, code] of Object.entries(baseKeymap)) {
      const m = keycodeCodec.decodeMacroBind(code);
      if (!m) continue;
      const list = out.get(m.slot) ?? [];
      list.push({ keyId, mode: m.mode });
      out.set(m.slot, list);
    }
    return out;
  });

  function loadDraft(slotIdx: number, data: MacroInfo | null) {
    const s = data?.slots[slotIdx];
    events = s ? s.events.map((e) => ({ ...e })) : [];
    repeat = s?.repeat ?? 1;
    dirty = false;
  }

  let activeLoad: AbortController | null = null;

  async function refresh(signal?: AbortSignal) {
    const drv = app.driver;
    if (!drv?.has("macros")) { info = null; baseKeymap = null; loadError = null; return; }
    let localAc: AbortController | null = null;
    if (!signal) {
      activeLoad?.abort();
      localAc = new AbortController();
      activeLoad = localAc;
      signal = localAc.signal;
    }
    loadError = null;
    try {
      const m = await drv.getMacros(signal);
      if (signal.aborted) return;
      const km = drv.has("remap") ? await drv.getKeymap(0, signal) : null;
      if (signal.aborted) return;
      info = m;
      baseKeymap = km;
      if (activeSlot >= m.count) activeSlot = 0;
      loadDraft(activeSlot, m);
    } catch (e) {
      if (signal.aborted || isAbortError(e)) return;
      info = null;
      loadError = (e as Error).message;
      toast(`Couldn't read macros: ${loadError}`, "error");
    } finally {
      if (localAc && activeLoad === localAc) activeLoad = null;
    }
  }

  $effect(() => {
    void app.revision;
    void app.driver;
    activeLoad?.abort();
    const ac = new AbortController();
    activeLoad = ac;
    refresh(ac.signal);
    return () => {
      ac.abort();
      if (activeLoad === ac) activeLoad = null;
    };
  });

  function selectSlot(slotIdx: number) {
    if (recording) stopRecording();
    activeSlot = slotIdx;
    loadDraft(slotIdx, info);
  }

  function startRecording() {
    recording = true;
    lastRecordTs = 0;
  }

  function stopRecording() {
    recording = false;
    lastRecordTs = 0;
  }

  function pushRecordedEvent(code: number, down: boolean) {
    const fixed = Math.max(0, Math.min(65535, Math.round(bulkDelayMs) || 20));
    const now = performance.now();
    if (!recordFixedDelay && lastRecordTs > 0 && events.length > 0) {
      const delta = Math.max(1, Math.min(65535, Math.round(now - lastRecordTs)));
      events[events.length - 1] = { ...events[events.length - 1], delayMs: delta };
    }
    lastRecordTs = now;
    const next: MacroEvent[] = [...events, { code, down, delayMs: recordFixedDelay ? fixed : 20 }];
    if (macroCodec && maxBytes > 0 && macroCodec.measureBytes(next) > maxBytes) {
      stopRecording();
      toast(`Macro reached the ${maxBytes}-byte onboard limit`, "info");
      return;
    }
    events = next;
    dirty = true;
  }

  function onWindowKey(e: KeyboardEvent, down: boolean) {
    if (!recording || !macroCodec) return;
    if (down && e.repeat) return;
    const code = macroCodec.domCodeToEventCode(e.code);
    if (code == null) return;
    e.preventDefault();
    e.stopPropagation();
    pushRecordedEvent(code, down);
  }

  function onRecordMouse(e: MouseEvent, down: boolean) {
    if (!recording || !macroCodec) return;
    const btn = macroCodec.mouseButtons.find((b) => b.domButton === e.button);
    if (!btn) return;
    e.preventDefault();
    e.stopPropagation();
    pushRecordedEvent(btn.code, down);
  }

  function addTap(code = 0x04) {
    const d = Math.max(1, Math.min(65535, Math.round(bulkDelayMs) || 20));
    events = [...events, { code, down: true, delayMs: d }, { code, down: false, delayMs: d }];
    dirty = true;
  }

  function addStep(code = 0x04) {
    const d = Math.max(1, Math.min(65535, Math.round(bulkDelayMs) || 20));
    events = [...events, { code, down: true, delayMs: d }];
    dirty = true;
  }

  function insertText() {
    if (!textInput || !macroCodec) return;
    const d = Math.max(1, Math.min(65535, Math.round(bulkDelayMs) || 20));
    const added = macroCodec.textToEvents(textInput, d);
    if (!added.length) {
      toast("Only printable ASCII characters, Tab, and Enter can be converted to HID macro events", "info");
      return;
    }
    const next = [...events, ...added];
    if (maxBytes > 0 && macroCodec.measureBytes(next) > maxBytes) {
      toast(`Adding that text would exceed the ${maxBytes}-byte onboard macro limit`, "error");
      return;
    }
    events = next;
    textInput = "";
    dirty = true;
  }

  function applyBulkDelay() {
    if (!events.length) return;
    const d = Math.max(0, Math.min(65535, Math.round(bulkDelayMs) || 0));
    events = events.map((ev) => ({ ...ev, delayMs: d }));
    dirty = true;
  }

  function updateEvent(idx: number, patch: Partial<MacroEvent>) {
    events[idx] = { ...events[idx], ...patch };
    dirty = true;
  }

  function removeEvent(idx: number) {
    events = events.filter((_, i) => i !== idx);
    dirty = true;
  }

  function moveEvent(idx: number, dir: -1 | 1) {
    const target = idx + dir;
    if (target < 0 || target >= events.length) return;
    const copy = [...events];
    [copy[idx], copy[target]] = [copy[target], copy[idx]];
    events = copy;
    dirty = true;
  }

  async function saveSlot() {
    if (recording) stopRecording();
    if (!info || overLimit) return;
    const slot = activeSlot;
    const prev = info.slots[slot];
    const prevEvents = prev ? prev.events.map((e) => ({ ...e })) : [];
    const prevRepeat = prev?.repeat ?? 1;
    const nextEvents = events.map((e) => ({ ...e }));
    const nextRepeat = Math.max(1, Math.min(65535, Math.round(repeat) || 1));

    const ok = await app.apply(
      nextEvents.length ? `Saved Macro M${slot + 1}` : `Cleared Macro M${slot + 1}`,
      (d) => (nextEvents.length ? d.setMacro(slot, nextEvents, nextRepeat) : d.clearMacro(slot)),
      {
        reload: false,
        undo: (d) => (prevEvents.length ? d.setMacro(slot, prevEvents, prevRepeat) : d.clearMacro(slot)),
      },
    );
    if (ok) await refresh();
  }

  async function clearSlot() {
    if (recording) stopRecording();
    if (!info) return;
    const slot = activeSlot;
    const prev = info.slots[slot];
    const prevEvents = prev ? prev.events.map((e) => ({ ...e })) : [];
    const prevRepeat = prev?.repeat ?? 1;

    const ok = await app.apply(`Cleared Macro M${slot + 1}`, (d) => d.clearMacro(slot), {
      reload: false,
      undo: (d) => (prevEvents.length ? d.setMacro(slot, prevEvents, prevRepeat) : d.clearMacro(slot)),
    });
    if (ok) await refresh();
  }

  async function bindToSelected() {
    if (!selected.length || !baseKeymap || !keycodeCodec?.encodeMacroBind || !macroCodec) return;
    const slot = activeSlot;
    const mode = bindMode;
    const code = keycodeCodec.encodeMacroBind(slot, mode);
    const changes: KeyMap<number> = Object.fromEntries(selected.map((id) => [id, code]));
    const prev: KeyMap<number> = Object.fromEntries(selected.map((id) => [id, baseKeymap![id]]));
    const ok = await app.apply(
      `${plural(selected.length, "key")} → M${slot + 1} (${macroCodec.modeLabel(mode)})`,
      (d) => d.setKeymap(0, changes),
      { reload: false, undo: (d) => d.setKeymap(0, prev) },
    );
    if (ok) {
      baseKeymap = { ...baseKeymap, ...changes };
      if (app.remap.layer === 0 && app.remap.map) app.remap.map = { ...app.remap.map, ...changes };
    }
  }

  async function exportMacroFile() {
    if (!events.length || !macroCodec) return;
    const payload = macroCodec.exportMacro(events, repeat, `M${activeSlot + 1}`);
    try {
      if (await saveFile(`kaekey-macro-m${activeSlot + 1}.json`, JSON.stringify(payload, null, 2))) {
        toast(`Exported Macro M${activeSlot + 1}`, "ok", 1800);
      }
    } catch (e) {
      toast(`Export failed: ${(e as Error).message}`, "error");
    }
  }

  async function onMacroFileSelected(e: Event) {
    const input = e.currentTarget as HTMLInputElement;
    const file = input.files?.[0];
    input.value = "";
    if (!file || !macroCodec) return;
    if (recording) stopRecording();
    try {
      const parsed = macroCodec.validateImport(JSON.parse(await file.text()));
      events = parsed.events;
      repeat = parsed.repeat;
      dirty = true;
      toast(`Loaded ${plural(parsed.events.length, "event")} into M${activeSlot + 1} — click Save to write to keyboard`, "ok", 2600);
    } catch (err) {
      toast(`Import failed: ${(err as Error).message}`, "error");
    }
  }
</script>

<svelte:window onkeydown={(e) => onWindowKey(e, true)} onkeyup={(e) => onWindowKey(e, false)} />

<div class="page">
  <SelectionHint what="binding a macro" />
  <FeatureGate feature="macros">
    <div class="grid two">
      <Card title="Onboard macro slots" desc="Stored directly in keyboard flash ({info?.count ?? macroCodec?.maxSlots ?? 0} slots, {maxBytes} bytes each).">
        {#if info}
          <ul class="list macro-slots">
            {#each info.slots as s (s.slot)}
              {@const bound = boundKeysBySlot.get(s.slot) ?? []}
              <li class="list-item macro-slot" class:active={activeSlot === s.slot}>
                <button type="button" class="macro-slot-btn" onclick={() => selectSlot(s.slot)}>
                  <div class="grow">
                    <strong>M{s.slot + 1}</strong>
                    <span class="muted small">
                      {#if s.events.length}
                        {plural(s.events.length, "event")} · {s.bytesUsed ?? 0} / {info.maxBytes} B
                      {:else}
                        Empty
                      {/if}
                    </span>
                  </div>
                  {#if bound.length}
                    <span class="badge ok">{bound.map((b) => app.keyName(b.keyId)).join(", ")}</span>
                  {/if}
                </button>
              </li>
            {/each}
          </ul>
        {:else if loadError}
          <div class="row between wrap gap">
            <p class="note warn-text">Couldn't read macros: {loadError}</p>
            <button type="button" class="btn small" onclick={() => refresh()}>Retry</button>
          </div>
        {:else}
          <p class="muted">Reading onboard macros…</p>
        {/if}
      </Card>

      <Card title="Edit Macro M{activeSlot + 1}" desc="Record keystrokes live or build a sequence manually, then save and bind it to a key.">
        {#if info}
          <div class="row between wrap gap">
            <div class="row gap wrap">
              {#if recording}
                <button class="btn danger" onclick={stopRecording}>Stop recording</button>
              {:else}
                <button class="btn primary" onclick={startRecording}>Record keystrokes</button>
              {/if}
              <button class="btn" onclick={() => addTap()}>+ Add tap</button>
              <button class="btn ghost" onclick={() => addStep()}>+ Add step</button>
              {#if events.length}
                <button class="btn ghost" onclick={() => { events = []; dirty = true; }}>Clear list</button>
              {/if}
            </div>
            <label class="row gap small">
              <span class="muted">Repeat</span>
              <input class="input macro-num" type="number" min="1" max="65535" bind:value={repeat}
                onchange={() => (dirty = true)} aria-label="Repeat count" />
            </label>
          </div>

          {#if recording}
            <div class="macro-rec stack">
              <p class="note">Recording live keystrokes… Type on your keyboard, then click <strong>Stop recording</strong>.</p>
              <div class="row between wrap gap">
                <label class="row gap small">
                  <input type="checkbox" bind:checked={recordFixedDelay} />
                  <span>Use fixed delay ({bulkDelayMs} ms) instead of real timing</span>
                </label>
                <!-- svelte-ignore a11y_no_noninteractive_element_interactions -->
                <div class="macro-mouse-pad" role="region" aria-label="Click here to record mouse buttons"
                  onmousedown={(e) => onRecordMouse(e, true)}
                  onmouseup={(e) => onRecordMouse(e, false)}
                  oncontextmenu={(e) => e.preventDefault()}>
                  Click here to capture mouse buttons
                </div>
              </div>
            </div>
          {/if}

          {#if macroCodec && macroCodec.mouseButtons.length > 0}
            <div class="row gap wrap">
              <span class="muted small">Mouse click:</span>
              {#each macroCodec.mouseButtons as btn (btn.code)}
                <button type="button" class="btn small ghost" title="Insert {btn.label} click"
                  onclick={() => addTap(btn.code)}>+ {btn.short}</button>
              {/each}
            </div>
          {/if}

          <div class="row gap wrap">
            <input class="input grow" type="text" placeholder="Type text to insert as keystrokes…"
              aria-label="Text to insert as macro" bind:value={textInput}
              onkeydown={(e) => { if (!recording && e.key === "Enter") { e.preventDefault(); insertText(); } }} />
            <button type="button" class="btn small" disabled={!textInput} onclick={insertText}>Insert text</button>
          </div>

          <div class="row between wrap gap">
            <div class="row gap small">
              <span class="muted">Delay</span>
              <input class="input macro-num" type="number" min="0" max="65535" bind:value={bulkDelayMs}
                aria-label="Uniform delay in ms" />
              <span class="muted">ms</span>
              <button type="button" class="btn small ghost" disabled={!events.length} onclick={applyBulkDelay}>
                Set all delays
              </button>
            </div>
          </div>

          <div class="macro-meter">
            <div class="row between small">
              <span class="muted">Onboard memory</span>
              <span class:warn-text={overLimit}>{bytesUsed} / {info.maxBytes} bytes</span>
            </div>
            <div class="macro-bar">
              <div class="macro-bar-fill" class:over={overLimit} style:width="{Math.min(100, (bytesUsed / info.maxBytes) * 100)}%"></div>
            </div>
          </div>

          {#if events.length}
            <ul class="list macro-events">
              {#each events as ev, i (i)}
                <li class="macro-ev">
                  <span class="muted small macro-idx">{i + 1}</span>
                  <div class="macro-ev-key">
                    <KeyPicker label="Event {i + 1} key" value={ev.code} filter={macroKeyFilter} onpick={(c) => updateEvent(i, { code: c & 0xff })} />
                  </div>
                  <button type="button" class="btn small" class:primary={ev.down} onclick={() => updateEvent(i, { down: !ev.down })}
                    title="Toggle press/release">{ev.down ? "Down" : "Up"}</button>
                  <label class="row gap small">
                    <input class="input macro-num" type="number" min="0" max="65535" value={ev.delayMs}
                      aria-label="Delay after event {i + 1} in ms"
                      onchange={(e) => updateEvent(i, { delayMs: Math.max(0, Math.min(65535, +e.currentTarget.value || 0)) })} />
                    <span class="muted">ms</span>
                  </label>
                  <div class="row">
                    <button type="button" class="btn small ghost" disabled={i === 0} onclick={() => moveEvent(i, -1)} aria-label="Move up">↑</button>
                    <button type="button" class="btn small ghost" disabled={i === events.length - 1} onclick={() => moveEvent(i, 1)} aria-label="Move down">↓</button>
                    <button type="button" class="btn small ghost" onclick={() => removeEvent(i)} aria-label="Remove event">×</button>
                  </div>
                </li>
              {/each}
            </ul>
          {:else}
            <p class="muted">No events in M{activeSlot + 1}. Click <strong>Record keystrokes</strong> or <strong>+ Add tap</strong>.</p>
          {/if}

          <div class="row between wrap gap">
            <div class="row gap wrap">
              <button class="btn ghost" onclick={clearSlot}>Clear slot on keyboard</button>
              <button class="btn small ghost" disabled={!events.length} onclick={exportMacroFile}>Export M{activeSlot + 1}</button>
              <button class="btn small ghost" onclick={() => importInput?.click()}>Import JSON…</button>
              <input bind:this={importInput} type="file" accept="application/json,.json" hidden onchange={onMacroFileSelected} />
            </div>
            <button class="btn primary" disabled={overLimit || (!dirty && events.length === (info.slots[activeSlot]?.events.length ?? 0))}
              onclick={saveSlot}>Save M{activeSlot + 1} to keyboard</button>
          </div>

          {#if app.driver?.has("remap") && keycodeCodec?.encodeMacroBind && macroCodec}
            <hr class="sep" />
            <div class="field">
              <span>Bind M{activeSlot + 1} to selected key (Base layer)</span>
              <div class="segmented" role="radiogroup" aria-label="Macro playback mode">
                {#each macroCodec.modes as m}
                  <button class:active={bindMode === m.value} role="radio" aria-checked={bindMode === m.value}
                    onclick={() => (bindMode = m.value)}>{m.label}</button>
                {/each}
              </div>
              <p class="note">{macroCodec.modes.find((m) => m.value === bindMode)?.hint}</p>
            </div>
            <div class="row between wrap gap">
              <span class="muted small">{selected.length ? selected.map((id) => app.keyName(id)).join(", ") : "Select a key above to bind"}</span>
              <button class="btn" disabled={!selected.length || !baseKeymap} onclick={bindToSelected}>
                Bind M{activeSlot + 1}
              </button>
            </div>
          {/if}
        {:else if loadError}
          <div class="row between wrap gap">
            <p class="note warn-text">Couldn't read macros: {loadError}</p>
            <button type="button" class="btn small" onclick={() => refresh()}>Retry</button>
          </div>
        {:else}
          <p class="muted">Reading…</p>
        {/if}
      </Card>
    </div>
  </FeatureGate>
</div>
