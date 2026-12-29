<script lang="ts">
  import ActuationControl from "../components/ActuationControl.svelte";
  import Card from "../components/Card.svelte";
  import FeatureGate from "../components/FeatureGate.svelte";
  import RapidTriggerSensitivity from "../components/RapidTriggerSensitivity.svelte";
  import RapidTriggerToggle from "../components/RapidTriggerToggle.svelte";
  import SelectionHint from "../components/SelectionHint.svelte";
  import Toggle from "../components/Toggle.svelte";
  import { buildQuickPresetPlan, QUICK_PRESETS, type QuickPresetId } from "../lib/quick-presets";
  import { app } from "../lib/state.svelte";

  let superResponse = $state<boolean | null>(null);
  let includeSocd = $state(false);
  let applyingPreset = $state<QuickPresetId | null>(null);

  const supportsSocd = $derived(
    !!app.driver?.has("advanced_keys")
    && (!app.driver.advancedKeyTypes || app.driver.advancedKeyTypes.has("socd")),
  );

  $effect(() => {
    void app.revision;
    const drv = app.driver;
    if (!drv?.has("low_latency")) return;
    const ac = new AbortController();
    drv.getLighting(ac.signal).then((l) => {
      if (!ac.signal.aborted) superResponse = l.settings.superResponse;
    }).catch(() => {});
    return () => ac.abort();
  });

  async function setLowLatency(on: boolean) {
    if (await app.apply(on ? "Low-latency mode on" : "Low-latency mode off", (d) => d.setLighting({ superResponse: on }),
      { reload: false, undo: (d) => d.setLighting({ superResponse: !on }) })) superResponse = on;
  }

  async function applyPreset(id: QuickPresetId) {
    const def = app.def;
    const drv = app.driver;
    if (!def || !drv || applyingPreset) return;
    const wantSocd = id === "fps" && includeSocd && supportsSocd;
    const plan = buildQuickPresetPlan(def, id, { includeSocd: wantSocd });
    const allKeys = plan.groups.flatMap((g) => g.keys);
    const prevSettings = Object.fromEntries(
      allKeys.flatMap((k) => (app.settings?.[k] ? [[k, { ...app.settings[k] }]] : [])),
    );
    const prevAdAdv = wantSocd
      ? app.advanced.filter((a) => a.key === "a" || a.key === "d" || ("other" in a && (a.other === "a" || a.other === "d")))
      : [];

    applyingPreset = id;
    try {
      const ok = await app.apply(
        `Applied ${plan.preset.name} preset${wantSocd ? " + A/D SOCD" : ""}`,
        async (d) => {
          for (const g of plan.groups) {
            if (d.has("actuation")) await d.setActuation(g.keys, g.actuation);
            if (d.has("rapid_trigger")) await d.setRapidTrigger(g.keys, g.rt);
          }
          if (plan.socd && d.has("advanced_keys")) {
            await d.setAdvancedKey(plan.socd);
          }
        },
        {
          undo: async (d) => {
            const byState = new Map<string, string[]>();
            for (const [keyId, s] of Object.entries(prevSettings)) {
              const sig = JSON.stringify({ actuation: s.actuation, rt: s.rt, rtPress: s.rtPress, rtRelease: s.rtRelease });
              byState.set(sig, [...(byState.get(sig) ?? []), keyId]);
            }
            for (const [sig, ids] of byState) {
              const s = JSON.parse(sig) as { actuation: number; rt: boolean; rtPress: number; rtRelease: number };
              if (d.has("actuation")) await d.setActuation(ids, s.actuation);
              if (d.has("rapid_trigger")) {
                await d.setRapidTrigger(ids, s.rt ? { enabled: true, press: s.rtPress, release: s.rtRelease } : { enabled: false });
              }
            }
            if (plan.socd && d.has("advanced_keys")) {
              await d.clearAdvancedKey("a");
              await d.clearAdvancedKey("d");
              for (const a of prevAdAdv) {
                if (a.type !== "macro" && a.type !== "unknown") await d.setAdvancedKey(a);
              }
            }
          },
        },
      );
      if (ok && wantSocd) await app.loadAdvanced();
    } finally {
      applyingPreset = null;
    }
  }
</script>

<div class="page">
  {#if app.driver?.has("actuation")}
    <section class="preset-section" aria-label="Quick presets">
      <div class="preset-head">
        <h3>Quick presets</h3>
      </div>
      <div class="preset-grid">
        {#each QUICK_PRESETS as p (p.id)}
          <div class="preset-cell">
            <div class="preset-top">
              <strong>{p.name}</strong>
              <button type="button" class="btn small preset-apply" disabled={applyingPreset !== null}
                onclick={() => applyPreset(p.id)}>
                {applyingPreset === p.id ? "Applying…" : "Apply"}
              </button>
            </div>
            <ul class="preset-specs">
              {#each p.highlights as h}
                <li>{h}</li>
              {/each}
            </ul>
            {#if p.supportsSocdOption && supportsSocd}
              <label class="preset-opt">
                <input type="checkbox" bind:checked={includeSocd} />
                <span>Include A/D SOCD <small class="muted">(restricted in CS2)</small></span>
              </label>
            {/if}
          </div>
        {/each}
      </div>
    </section>
  {/if}

  <SelectionHint what="actuation and rapid trigger" />
  <div class="grid three">
    <FeatureGate feature="actuation">
      <Card title="Actuation point">
        <ActuationControl />
      </Card>
    </FeatureGate>
    <FeatureGate feature="rapid_trigger">
      <Card title="Rapid trigger">
        {#snippet actions()}<RapidTriggerToggle />{/snippet}
        <RapidTriggerSensitivity />
      </Card>
    </FeatureGate>
    <FeatureGate feature="low_latency"
      why="{app.def?.name ?? 'This keyboard'} doesn't offer a low-latency mode (the official app only shows it on some AULA models).">
      <Card title="Low-latency mode" desc="Faster input response; slightly less actuation precision.">
        {#snippet actions()}
          <Toggle label="Low-latency mode" checked={!!superResponse} disabled={superResponse == null} onchange={setLowLatency} />
        {/snippet}
      </Card>
    </FeatureGate>
  </div>
</div>

<style>
  .preset-section {
    display: grid;
    gap: 8px;
  }
  .preset-head h3 {
    font-size: 13.5px;
    font-weight: 600;
    color: var(--muted);
  }
  .preset-grid {
    display: grid;
    grid-template-columns: repeat(4, minmax(0, 1fr));
    gap: 1px;
    background: color-mix(in oklab, var(--line) 75%, transparent);
    border: 1px solid color-mix(in oklab, var(--line) 75%, transparent);
    border-radius: var(--radius);
    overflow: hidden;
  }
  @media (max-width: 1120px) {
    .preset-grid {
      grid-template-columns: repeat(2, minmax(0, 1fr));
    }
  }
  @media (max-width: 560px) {
    .preset-grid {
      grid-template-columns: minmax(0, 1fr);
    }
  }
  .preset-cell {
    display: grid;
    gap: 10px;
    align-content: start;
    padding: 13px 15px;
    background: var(--panel);
  }
  .preset-apply:hover:not(:disabled) {
    background: var(--accent);
    border-color: var(--accent);
    color: var(--accent-ink);
  }
  .preset-top {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 8px;
  }
  .preset-specs {
    list-style: none;
    margin: 0;
    padding: 0;
    display: grid;
    gap: 3px;
    font-size: 12.5px;
    color: var(--muted);
    font-variant-numeric: tabular-nums;
  }
  .preset-opt {
    display: flex;
    align-items: flex-start;
    gap: 7px;
    font-size: 12px;
    color: var(--text);
    padding-top: 8px;
    border-top: 1px solid var(--line);
    cursor: pointer;
  }
  .preset-opt input { margin-top: 2px; accent-color: var(--accent); }
</style>
