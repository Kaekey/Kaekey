<script lang="ts">
  import ActuationControl from "../components/ActuationControl.svelte";
  import Card from "../components/Card.svelte";
  import FeatureGate from "../components/FeatureGate.svelte";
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
  const selectedSwitchIds = $derived(
    new Set(selected.map((id) => app.settings?.[id]?.switchType).filter((v): v is number => v != null)),
  );
  const activeSwitchId = $derived(selectedSwitchIds.size === 1 ? [...selectedSwitchIds][0] : null);
  const activeSwitch = $derived(activeSwitchId != null ? switchTypes.find((s) => s.id === activeSwitchId) ?? null : null);
  const switchSummary = $derived.by(() => {
    if (!switchTypes.length || !app.settings) return [];
    const counts = new Map<number, number>();
    for (const s of Object.values(app.settings)) {
      if (s.switchType != null) counts.set(s.switchType, (counts.get(s.switchType) ?? 0) + 1);
    }
    return [...counts.entries()].map(([id, count]) => ({
      name: switchTypes.find((x) => x.id === id)?.name ?? `Switch ${id}`,
      count,
    }));
  });

  function setDz(change: DeadzoneChange, label: string) {
    if (!selected.length) return;
    const keys = [...selected];
    app.apply(`${label} on ${plural(keys.length, "key")}`, (d) => d.setDeadzones(keys, change), { keys });
  }

  function setSwitch(switchId: number) {
    if (!selected.length) return;
    const keys = [...selected];
    const name = switchTypes.find((s) => s.id === switchId)?.name ?? `Switch ${switchId}`;
    app.apply(`${name} on ${plural(keys.length, "key")}`, (d) => d.setSwitchType(keys, switchId), { keys });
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
      <Card title="Deadzones & release travel" desc="Ignore tiny sensor noise at the top or bottom of a keypress, or set an independent release point.">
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

  {#if switchTypes.length > 0}
    <Card title="Magnetic switch profile (per-key)"
      desc="Match the firmware's Hall-effect flux-to-mm lookup table to the physical switch installed on one or more selected keys.">
      <div class="row between wrap gap">
        <span class="muted small">
          {#if !selected.length}
            Select one or more keys above to assign a switch profile.
          {:else if selectedSwitchIds.size > 1}
            {plural(selected.length, "key")} selected · <strong>Mixed switches</strong>
          {:else if activeSwitch}
            {selected.length === 1 ? app.keyName(selected[0]) : plural(selected.length, "key")} · <strong>{activeSwitch.name}</strong>
          {/if}
        </span>
        {#if switchSummary.length > 0}
          <span class="muted small">
            Board: {switchSummary.map((s) => `${s.name} (${s.count})`).join(" · ")}
          </span>
        {/if}
      </div>
      <div class="choice-grid" role="radiogroup" aria-label="Magnetic switch profile">
        {#each switchTypes as sw (sw.id)}
          <button class="choice" class:active={activeSwitchId === sw.id} role="radio"
            aria-checked={activeSwitchId === sw.id} {disabled} onclick={() => setSwitch(sw.id)}>
            <div>{sw.name}</div>
            {#if sw.travel || sw.flux}
              <div class="muted small">{[sw.travel, sw.flux].filter(Boolean).join(" · ")}</div>
            {/if}
          </button>
        {/each}
      </div>
    </Card>
  {/if}
</div>
