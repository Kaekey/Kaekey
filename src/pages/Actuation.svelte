<script lang="ts">
  import ActuationControl from "../components/ActuationControl.svelte";
  import Card from "../components/Card.svelte";
  import FeatureGate from "../components/FeatureGate.svelte";
  import HelpTip from "../components/HelpTip.svelte";
  import Meter from "../components/Meter.svelte";
  import SelectionHint from "../components/SelectionHint.svelte";
  import Slider from "../components/Slider.svelte";
  import TravelDiagram from "../components/TravelDiagram.svelte";
  import { app } from "../lib/state.svelte";
  import type { DeadzoneChange } from "../lib/types";
  import { fmt, plural } from "../lib/util";

  const watched = $derived([...app.selection].slice(0, 6));
  const selected = $derived([...app.selection]);
  const t = $derived(app.def!.travel);
  const max = $derived(t.max);
  const sel = $derived(app.firstSelected);
  const firstId = $derived(selected[0] ?? null);
  const firstTravel = $derived(firstId ? (app.telemetry[firstId] ?? 0) : 0);
  const topDz = $derived(sel?.topDeadzone ?? 0);
  const bottomDz = $derived(sel?.bottomDeadzone ?? 0);
  const releasePt = $derived(sel?.release ?? sel?.actuation ?? 2.0);
  const disabled = $derived(!selected.length);

  const switchTypes = $derived(app.driver?.switchTypes ?? []);
  const switchSummary = $derived.by(() => {
    if (!switchTypes.length || !app.settings) return [];
    const counts = new Map<string, { name: string; color: string; count: number }>();
    for (const id of Object.keys(app.settings)) {
      const sw = app.switchForKey(id);
      if (!sw) continue;
      const cur = counts.get(sw.id);
      if (cur) cur.count += 1;
      else counts.set(sw.id, { name: sw.name, color: sw.color, count: 1 });
    }
    return [...counts.values()].sort((a, b) => b.count - a.count);
  });

  const switchCatalog = $derived(!!app.driver?.switchCatalog);
  const releasePoint = $derived(app.driver?.releasePoint ?? true);
  // Plain switch list (no catalogue): the selected keys' switch, or -1 when they differ.
  const selectedSwitch = $derived.by(() => {
    const ids = new Set(selected.map((id) => app.settings?.[id]?.switchType));
    if (ids.size !== 1) return -1;
    const [v] = ids;
    return v ?? -1;
  });

  function setSwitch(switchId: number) {
    if (!selected.length || switchId < 0) return;
    const keys = [...selected];
    const name = switchTypes.find((s) => s.id === switchId)?.name ?? `Switch ${switchId}`;
    app.apply(`${name} on ${plural(keys.length, "key")}`, (d) => d.setSwitchType(keys, switchId), { keys });
  }

  function setDz(change: DeadzoneChange, label: string) {
    if (!selected.length) return;
    const keys = [...selected];
    app.apply(`${label} on ${plural(keys.length, "key")}`, (d) => d.setDeadzones(keys, change), { keys });
  }
</script>

<div class="page">
  <SelectionHint what="the actuation point" />
  <div class="grid two">
    <FeatureGate feature="actuation">
      <Card title="Set actuation point" desc="Lower values register earlier (lighter touch); higher values need a deeper press.">
        {#snippet actions()}
          <div class="row gap">
            <button class="btn small ghost" disabled={selected.length === 0}
              title="Copy actuation, rapid trigger, deadzones, and switch type from the first selected key"
              onclick={() => app.copySelectedKey()}>Copy key</button>
            <button class="btn small" disabled={selected.length === 0 || !app.copiedKey}
              title={app.copiedKey ? `Paste ${app.copiedKey.sourceLabel} settings to selected keys` : "Copy a key first"}
              onclick={() => app.pasteToSelectedKeys()}>
              {app.copiedKey ? `Paste (${app.copiedKey.sourceLabel})` : "Paste"}
            </button>
          </div>
        {/snippet}
        <ActuationControl />
      </Card>
    </FeatureGate>
    <FeatureGate feature="telemetry">
      <Card title="Live feedback" desc="Press a selected key to see where it actuates.">
        <div class="feedback">
          {#each watched as id (id)}
            {@const act = app.settings?.[id]?.actuation ?? max}
            {@const v = app.telemetry[id] ?? 0}
            <Meter label={app.keyName(id)} value={v} {max} mark={act} on={v >= act} />
          {:else}
            <p class="muted">Select keys to watch them here.</p>
          {/each}
        </div>
      </Card>
    </FeatureGate>
  </div>

  {#if app.driver?.has("deadzones")}
    <FeatureGate feature="deadzones">
      <Card title={releasePoint ? "Deadzones & release travel" : "Deadzones"}
        desc={releasePoint
          ? "Ignore tiny sensor noise at the top or bottom of a keypress, or set an independent release point."
          : "Ignore tiny sensor noise at the top or bottom of a keypress."}>
        {#snippet help()}
          <HelpTip term="Deadzones & Release point" diagram="deadzone"
            text="Top deadzone ignores tiny keycap wobble at rest; bottom deadzone adds cushion at full press so minor flux variations don't drop your key. Release point lets a key release higher or lower than where it actuated."
            tip="Use 0.05–0.15 mm bottom deadzone if a shorter-travel 3rd-party switch feels twitchy when held down." />
        {/snippet}
        <div class="grid two">
          <TravelDiagram
            label={firstId ? app.keyName(firstId) : "Select a key"}
            {max}
            actuation={sel?.actuation ?? 2.0}
            release={releasePt}
            topDeadzone={topDz}
            bottomDeadzone={bottomDz}
            rt={!!sel?.rt}
            rtPress={sel?.rtPress ?? 0.2}
            rtRelease={sel?.rtRelease ?? 0.2}
            travel={firstTravel}
          />
          <div class="stack" style="gap: 14px">
            <div class="field">
              <span>Top deadzone</span>
              <Slider min={0} max={1} step={0.01} value={topDz} label="Top deadzone" {disabled}
                ends={["0.00 mm (none)", "1.00 mm"]}
                onchange={(v) => setDz({ top: v }, `Top deadzone ${fmt(v)} mm`)} />
            </div>
            <div class="field">
              <span>Bottom deadzone</span>
              <Slider min={0} max={1} step={0.01} value={bottomDz} label="Bottom deadzone" {disabled}
                ends={["0.00 mm (none)", "1.00 mm"]}
                onchange={(v) => setDz({ bottom: v }, `Bottom deadzone ${fmt(v)} mm`)} />
            </div>
            {#if releasePoint}
            <div class="field">
              <div class="row between">
                <span>Release point</span>
                {#if sel && sel.release != null && sel.release !== sel.actuation}
                  <button class="btn small ghost" {disabled}
                    onclick={() => setDz({ release: sel.actuation }, `Release point ${fmt(sel.actuation)} mm`)}>
                    Match actuation
                  </button>
                {/if}
              </div>
              <Slider min={t.min} max={t.max} step={t.step} value={releasePt} label="Release point" {disabled}
                ends={[`${t.min} mm`, `${t.max} mm`]}
                onchange={(v) => setDz({ release: v }, `Release point ${fmt(v)} mm`)} />
            </div>
            {/if}
          </div>
        </div>
      </Card>
    </FeatureGate>
  {:else if app.driver?.has("actuation")}
    <Card title="Travel & actuation diagram" desc="Visual overview of the selected key's actuation point, rapid trigger delta, and live press depth.">
      <TravelDiagram
        label={firstId ? app.keyName(firstId) : "Select a key"}
        {max}
        actuation={sel?.actuation ?? 2.0}
        release={releasePt}
        topDeadzone={0}
        bottomDeadzone={0}
        rt={!!sel?.rt}
        rtPress={sel?.rtPress ?? 0.2}
        rtRelease={sel?.rtRelease ?? 0.2}
        travel={firstTravel}
      />
    </Card>
  {/if}

  {#if switchTypes.length > 0 && !switchCatalog}
    <Card title="Switch type" desc="Tell the keyboard which magnetic switch each key has, so it reads the travel correctly.">
      <label class="field">
        <span>Selected keys</span>
        <select class="input" value={selectedSwitch} {disabled} onchange={(e) => setSwitch(+e.currentTarget.value)}>
          {#if selectedSwitch === -1}
            <option value={-1} disabled>{selected.length ? "Mixed" : "Select keys first"}</option>
          {/if}
          {#each switchTypes as sw (sw.id)}
            <option value={sw.id}>{sw.name}{sw.travel ? ` (${sw.travel})` : ""}</option>
          {/each}
        </select>
      </label>
      {#if switchSummary.length > 0}
        <div class="row wrap gap small" style="margin-top: 10px">
          {#each switchSummary as s}
            <span class="row" style="gap: 6px">
              <span style="width: 9px; height: 9px; border-radius: 50%; display: inline-block; background: {s.color}"></span>
              <strong>{s.name}</strong>
              <span class="muted">({s.count})</span>
            </span>
          {/each}
        </div>
      {/if}
    </Card>
  {:else if switchTypes.length > 0}
    <Card title="Installed magnetic switches"
      desc="Assign native, third-party, or custom Hall-effect switch calibration profiles per key in the Switch Selector.">
      {#snippet actions()}
        <a class="btn small primary" href="#/switches">Open Switch Selector →</a>
      {/snippet}
      {#if switchSummary.length > 0}
        <div class="row wrap gap small">
          {#each switchSummary as s}
            <span class="row" style="gap: 6px">
              <span style="width: 9px; height: 9px; border-radius: 50%; display: inline-block; background: {s.color}"></span>
              <strong>{s.name}</strong>
              <span class="muted">({s.count})</span>
            </span>
          {/each}
        </div>
      {/if}
    </Card>
  {/if}
</div>
