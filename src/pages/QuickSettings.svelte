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
    <Card title="Quick presets"
      desc="One-click setups for the current profile. Every preset is saved straight to the keyboard and can be undone with Ctrl+Z.">
      <div class="preset-grid">
        {#each QUICK_PRESETS as p (p.id)}
          <div class="preset-card" style:--preset-accent={p.accent}>
            <div class="preset-top">
              <strong>{p.name}</strong>
              <button type="button" class="btn small primary" disabled={applyingPreset !== null}
                onclick={() => applyPreset(p.id)}>
                {applyingPreset === p.id ? "Applying…" : "Apply"}
              </button>
            </div>
            <p class="muted small preset-desc">{p.tagline}</p>
            <div class="preset-tags">
              {#each p.highlights as h}
                <span class="preset-tag">{h}</span>
              {/each}
            </div>
            {#if p.supportsSocdOption && supportsSocd}
              <label class="preset-opt">
                <input type="checkbox" bind:checked={includeSocd} />
                <span>Also enable A/D SOCD (Snap Tap) <small class="muted">— note: restricted in CS2</small></span>
              </label>
            {/if}
          </div>
        {/each}
      </div>
    </Card>
  {/if}

  <SelectionHint what="actuation and rapid trigger" />
  <div class="grid three">
    <FeatureGate feature="actuation">
      <Card title="Actuation point" desc="How far a key travels before it registers.">
        <ActuationControl />
      </Card>
    </FeatureGate>
    <FeatureGate feature="rapid_trigger">
      <Card title="Rapid trigger" desc="Re-trigger as soon as the key reverses direction, instead of at a fixed point.">
        {#snippet actions()}<RapidTriggerToggle />{/snippet}
        <RapidTriggerSensitivity />
      </Card>
    </FeatureGate>
    <FeatureGate feature="low_latency"
      why="{app.def?.name ?? 'This keyboard'} doesn't offer a low-latency mode (the official app only shows it on some AULA models).">
      <Card title="Low-latency mode" desc="Prioritise input speed; actuation precision drops slightly.">
        {#snippet actions()}
          <Toggle label="Low-latency mode" checked={!!superResponse} disabled={superResponse == null} onchange={setLowLatency} />
        {/snippet}
      </Card>
    </FeatureGate>
  </div>
</div>

<style>
  .preset-grid {
    display: grid;
    grid-template-columns: repeat(auto-fit, minmax(220px, 1fr));
    gap: 10px;
  }
  .preset-card {
    display: grid;
    gap: 8px;
    align-content: start;
    padding: 12px 14px;
    border-radius: 12px;
    border: 1px solid var(--line);
    border-top: 3px solid var(--preset-accent, var(--accent));
    background: var(--panel-2);
  }
  .preset-top {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 8px;
  }
  .preset-desc { margin: 0; line-height: 1.4; }
  .preset-tags { display: flex; flex-wrap: wrap; gap: 5px; }
  .preset-tag {
    font-size: 11.5px;
    padding: 2px 7px;
    border-radius: 99px;
    background: var(--panel);
    border: 1px solid var(--line);
    color: var(--muted);
    white-space: nowrap;
  }
  .preset-opt {
    display: flex;
    align-items: flex-start;
    gap: 7px;
    font-size: 12px;
    color: var(--text);
    padding-top: 4px;
    border-top: 1px solid var(--line);
    cursor: pointer;
  }
  .preset-opt input { margin-top: 2px; accent-color: var(--accent); }
</style>
