<script lang="ts">
  import { untrack } from "svelte";
  import Card from "../components/Card.svelte";
  import FeatureGate from "../components/FeatureGate.svelte";
  import {
    BackupExecutionError,
    BackupValidationError,
    cloneProfile,
    exportBackup,
    importBackup,
    validateBackup,
  } from "../lib/backup";
  import { here, saveFile } from "../lib/platform";
  import { app } from "../lib/state.svelte";
  import { toast } from "../lib/toasts.svelte";

  let busy = $state(false);
  let status = $state("");
  let cloneStatus = $state("");
  let warnings = $state<string[]>([]);
  let fileInput: HTMLInputElement | undefined;
  let cloneSrc = $state(0);
  let cloneDst = $state(1);

  $effect(() => {
    const p = app.profiles;
    if (!p || p.names.length < 2) return;
    const count = p.names.length;
    const active = p.active;
    untrack(() => {
      if (cloneSrc >= count) cloneSrc = active;
      if (cloneDst >= count || cloneDst === cloneSrc) cloneDst = (cloneSrc + 1) % count;
    });
  });

  function onCloneSrcChange(nextSrc: number) {
    cloneSrc = nextSrc;
    const count = app.profiles?.names.length ?? 0;
    if (count > 1 && cloneDst === nextSrc) {
      cloneDst = (nextSrc + 1) % count;
    }
  }

  async function refreshAfterPartialFailure() {
    if (!app.driver) return;
    await Promise.all([app.loadSettings(), app.loadProfiles(), app.loadAdvanced()]);
    app.loadSwitchLabels();
    app.refreshInfo();
    app.revision++;
  }

  async function doCloneProfile(src = cloneSrc, dst = cloneDst) {
    if (!app.driver || !app.profiles || busy || src === dst) return;
    const srcLabel = app.profileName(src);
    const dstLabel = app.profileName(dst);
    busy = true;
    warnings = [];
    try {
      const result = await app.trackWrite(
        `Cloned ${srcLabel} → ${dstLabel}`,
        () => cloneProfile(app.driver!, src, dst, (s) => (cloneStatus = s)),
        async () => {
          if (busy) { toast("Wait for the current backup or clone to finish, then retry.", "info"); return; }
          await doCloneProfile(src, dst);
        },
      );
      warnings = result.warnings;
      app.liveColors = {};
      app.previewColors = {};
      app.past = [];
      app.future = [];
      await Promise.all([app.loadSettings(), app.loadProfiles(), app.loadAdvanced()]);
      app.cloneLocalSwitchLabels(src, dst);
      app.loadSwitchLabels();
      app.revision++;
      app.refreshInfo();
      cloneStatus = "";
      toast(`Cloned ${srcLabel} → ${dstLabel}`, "ok", 2600);
    } catch (e) {
      cloneStatus = "";
      if (e instanceof BackupExecutionError) {
        warnings = [
          e.partial
            ? `Stopped during "${e.step}" after ${e.completedSteps.length} step(s) wrote to the keyboard. Current settings were refreshed from the device.`
            : `Stopped during "${e.step}" before writing changes.`,
        ];
        if (e.partial) await refreshAfterPartialFailure();
      }
      toast(`Clone failed: ${(e as Error).message}`, "error");
    } finally {
      busy = false;
    }
  }

  async function rename(i: number, name: string) {
    const old = app.profiles?.names[i] ?? "";
    name = name.trim();
    if (name === old) return;
    if (app.driver?.canRenameProfiles ?? true) {
      const ok = await app.apply(name ? `Renamed to “${name}”` : "Name cleared", (d) => d.renameProfile(i, name),
        { reload: false, undo: (d) => d.renameProfile(i, old).then(() => app.loadProfiles()) });
      if (ok) await app.loadProfiles();
    } else {
      await app.apply(
        name ? `Saved local name “${name}”` : "Local name cleared",
        async () => { app.setLocalProfileName(i, name); },
        { reload: false, local: true, undo: async () => { app.setLocalProfileName(i, old); } },
      );
    }
  }

  async function doExport() {
    if (!app.driver || !app.def || busy) return;
    busy = true;
    warnings = [];
    try {
      const backup = await exportBackup(app.driver, (s) => (status = s));
      const json = JSON.stringify(backup, null, 2);
      const date = new Date().toISOString().slice(0, 10);
      const saved = await saveFile(`${app.def.id}-backup-${date}.json`, json);
      status = "";
      if (saved) toast("Backup exported", "ok", 2000);
    } catch (e) {
      status = "";
      toast(`Export failed: ${(e as Error).message}`, "error");
    } finally {
      busy = false;
    }
  }

  async function onFileSelected(e: Event) {
    const input = e.currentTarget as HTMLInputElement;
    const file = input.files?.[0];
    input.value = "";
    if (!file || !app.driver || busy) return;
    busy = true;
    warnings = [];
    try {
      status = "Reading backup file…";
      const parsed = validateBackup(JSON.parse(await file.text()));
      const result = await app.trackWrite(
        "Backup restored",
        () => importBackup(app.driver!, parsed, (s) => (status = s)),
      );
      warnings = result.warnings;
      if (result.reconnects) app.expectReconnect();
      await Promise.all([app.loadSettings(), app.loadProfiles(), app.loadAdvanced()]);
      app.loadSwitchLabels();
      app.refreshInfo();
      app.revision++;
      status = "";
      toast("Backup restored to current profile", "ok", 2400);
    } catch (e) {
      status = "";
      if (e instanceof BackupExecutionError) {
        warnings = [
          e.partial
            ? `Restore stopped during "${e.step}" after ${e.completedSteps.length} step(s) already wrote to the keyboard. Current settings were refreshed from the device.`
            : `Restore stopped during "${e.step}" before modifying the keyboard.`,
        ];
        if (e.partial) await refreshAfterPartialFailure();
        toast(`Import failed: ${e.message}`, "error");
      } else if (e instanceof BackupValidationError) {
        toast(`Invalid backup file: ${e.message}`, "error");
      } else {
        toast(`Import failed: ${(e as Error).message}`, "error");
      }
    } finally {
      busy = false;
    }
  }
</script>

<div class="page">
  <div class="grid two">
    <FeatureGate feature="profiles">
      <Card title="Onboard profiles">
        {#if app.profiles}
          {@const canRename = app.driver?.canRenameProfiles ?? true}
          <ul class="list prof-list">
            {#each app.profiles.names as name, i}
              {@const active = app.profiles.active === i}
              <li class="list-item prof-row" class:active>
                <span class="prof-idx muted small">{i + 1}</span>
                <input class="prof-input grow" value={name} placeholder="Profile {i + 1}" maxlength="49"
                  aria-label="Name of profile {i + 1}"
                  title={canRename ? "Click to rename profile on keyboard" : "Click to set a local label"}
                  onchange={(e) => rename(i, e.currentTarget.value)}
                  onkeydown={(e) => { if (e.key === "Enter") e.currentTarget.blur(); }} />
                {#if active}
                  <span class="prof-active"><span class="prof-dot" aria-hidden="true"></span>Active</span>
                {:else}
                  <button class="btn small" disabled={busy} onclick={() => app.switchProfile(i)}>Switch</button>
                {/if}
              </li>
            {/each}
          </ul>
          {#if app.profiles.names.length > 1}
            <hr class="sep" />
            <div class="field">
              <span>Clone profile</span>
              <div class="row gap wrap">
                <select class="input" aria-label="Source profile" value={cloneSrc} disabled={busy}
                  onchange={(e) => onCloneSrcChange(+e.currentTarget.value)}>
                  {#each app.profiles.names as _, i}<option value={i}>{app.profileName(i)}</option>{/each}
                </select>
                <span class="muted" aria-hidden="true">→</span>
                <select class="input" aria-label="Destination profile" bind:value={cloneDst} disabled={busy}>
                  {#each app.profiles.names as _, i}
                    {#if i !== cloneSrc}<option value={i}>{app.profileName(i)}</option>{/if}
                  {/each}
                </select>
                <button class="btn small" disabled={busy || !app.driver || cloneSrc === cloneDst} onclick={() => doCloneProfile()}>
                  Clone
                </button>
              </div>
              {#if cloneStatus}
                <p class="note">{cloneStatus}</p>
              {/if}
              <p class="note">{app.driver?.switchesGlobal
                ? "Copies actuation, deadzones, rapid trigger, keymaps, advanced keys and lighting into the target profile without touching global switch calibration, macros or polling rate."
                : "Copies actuation, deadzones, rapid trigger, switches, keymaps, advanced keys and lighting into the target profile without touching global macros or polling rate."}</p>
            </div>
          {/if}
          <p class="note">{canRename
            ? "Click any profile name to rename it on the keyboard."
            : `Numbered onboard profiles; custom labels are saved locally ${here}.`}</p>
        {:else}
          <p class="muted">Reading profiles…</p>
        {/if}
      </Card>
    </FeatureGate>

    <Card title="Backup & restore (JSON)">
      <div class="row gap wrap">
        <button class="btn primary" disabled={!app.driver || busy} onclick={doExport}>Export JSON</button>
        <button class="btn" disabled={!app.driver || busy} onclick={() => fileInput?.click()}>Import JSON…</button>
        <input bind:this={fileInput} type="file" accept="application/json,.json" hidden onchange={onFileSelected} />
      </div>
      {#if status}
        <p class="note">{status}</p>
      {/if}
      {#if warnings.length}
        <div class="field">
          {#each warnings as w}
            <p class="note warn-text">{w}</p>
          {/each}
        </div>
      {/if}
      <p class="note">Importing applies settings to the currently active profile and writes onboard macros/device options.</p>
    </Card>
  </div>
</div>

<style>
  .prof-idx {
    width: 18px;
    text-align: center;
    font-family: var(--mono);
    font-variant-numeric: tabular-nums;
    flex: none;
  }
  .prof-input {
    font: inherit;
    font-size: 14px;
    font-weight: 500;
    color: var(--text);
    background: transparent;
    border: 1px solid transparent;
    border-radius: var(--radius-xs);
    padding: 5px 8px;
    min-width: 0;
    transition: border-color .12s, background .12s;
  }
  .prof-input:hover {
    border-color: var(--line);
    background: var(--panel-2);
  }
  .prof-input:focus {
    outline: 2px solid var(--accent);
    outline-offset: 1px;
    border-color: transparent;
    background: var(--panel-2);
  }
  .prof-active {
    display: inline-flex;
    align-items: center;
    gap: 6px;
    font-size: 12.5px;
    font-weight: 600;
    color: var(--text);
    padding: 0 6px;
    flex: none;
  }
  .prof-dot {
    width: 7px;
    height: 7px;
    border-radius: 50%;
    background: var(--ok);
  }
</style>
