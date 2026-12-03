<script lang="ts">
  import Card from "../components/Card.svelte";
  import FeatureGate from "../components/FeatureGate.svelte";
  import { exportBackup, importBackup, validateBackup } from "../lib/backup";
  import { app } from "../lib/state.svelte";
  import { toast } from "../lib/toasts.svelte";

  let busy = $state(false);
  let status = $state("");
  let warnings = $state<string[]>([]);
  let fileInput: HTMLInputElement | undefined;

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
        { reload: false, undo: async () => { app.setLocalProfileName(i, old); } },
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
      const blob = new Blob([json], { type: "application/json" });
      const url = URL.createObjectURL(blob);
      const date = new Date().toISOString().slice(0, 10);
      const a = document.createElement("a");
      a.href = url;
      a.download = `${app.def.id}-backup-${date}.json`;
      a.click();
      URL.revokeObjectURL(url);
      status = "";
      toast("Backup exported", "ok", 2000);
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
      const result = await importBackup(app.driver, parsed, (s) => (status = s));
      warnings = result.warnings;
      if (result.reconnects) app.expectReconnect();
      await Promise.all([app.loadSettings(), app.loadProfiles()]);
      app.revision++;
      status = "";
      toast("Backup restored to current profile", "ok", 2400);
    } catch (e) {
      status = "";
      toast(`Import failed: ${(e as Error).message}`, "error");
    } finally {
      busy = false;
    }
  }
</script>

<div class="page">
  <div class="grid two">
    <FeatureGate feature="profiles">
      <Card title="Onboard profiles"
        desc="Each profile keeps its own actuation, rapid trigger, keymap, advanced keys and lighting. Switching applies it right away.">
        {#if app.profiles}
          {@const canRename = app.driver?.canRenameProfiles ?? true}
          <ul class="list">
            {#each app.profiles.names as name, i}
              {@const active = app.profiles.active === i}
              <li class="list-item">
                <div class="grow field">
                  <span>Profile {i + 1}{#if !canRename} <small class="muted">(local label)</small>{/if}</span>
                  <input class="input" value={name} placeholder="Profile {i + 1}" maxlength="49" aria-label="Name of profile {i + 1}"
                    onchange={(e) => rename(i, e.currentTarget.value)}
                    onkeydown={(e) => { if (e.key === "Enter") e.currentTarget.blur(); }} />
                </div>
                {#if active}<span class="badge ok">Active</span>
                {:else}<button class="btn" onclick={() => app.switchProfile(i)}>Switch</button>{/if}
              </li>
            {/each}
          </ul>
          <p class="note">{canRename
            ? "Names are stored on the keyboard. The keyboard can also switch profiles with its own key combo."
            : "This keyboard stores numbered profiles only, so custom names are saved locally in this browser. You can also switch profiles with the keyboard's own key combo."}</p>
        {:else}
          <p class="muted">Reading profiles…</p>
        {/if}
      </Card>
    </FeatureGate>

    <Card title="Backup & restore (JSON)"
      desc="Export the current profile's actuation, deadzones, rapid trigger, keymaps, macros, advanced keys, lighting and device tuning to a JSON file, or restore one.">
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
