<script lang="ts">
  import Card from "../components/Card.svelte";
  import FeatureGate from "../components/FeatureGate.svelte";
  import { app } from "../lib/state.svelte";

  async function rename(i: number, name: string) {
    const old = app.profiles?.names[i] ?? "";
    name = name.trim();
    if (name === old) return;
    const ok = await app.apply(name ? `Renamed to “${name}”` : "Name cleared", (d) => d.renameProfile(i, name),
      { reload: false, undo: (d) => d.renameProfile(i, old).then(() => app.loadProfiles()) });
    if (ok) await app.loadProfiles();
  }
</script>

<div class="page">
  <FeatureGate feature="profiles">
    <Card title="Onboard profiles"
      desc="Each profile keeps its own actuation, rapid trigger, keymap, advanced keys and lighting. Switching applies it right away.">
      {#if app.profiles}
        <ul class="list">
          {#each app.profiles.names as name, i}
            {@const active = app.profiles.active === i}
            <li class="list-item">
              <div class="grow field">
                <span>Profile {i + 1}</span>
                <input class="input" value={name} placeholder="Profile {i + 1}" maxlength="49" aria-label="Name of profile {i + 1}"
                  onchange={(e) => rename(i, e.currentTarget.value)}
                  onkeydown={(e) => { if (e.key === "Enter") e.currentTarget.blur(); }} />
              </div>
              {#if active}<span class="badge ok">Active</span>
              {:else}<button class="btn" onclick={() => app.switchProfile(i)}>Switch</button>{/if}
            </li>
          {/each}
        </ul>
        <p class="note">Names are stored on the keyboard. The keyboard can also switch profiles with its own key combo.</p>
      {:else}
        <p class="muted">Reading profiles…</p>
      {/if}
    </Card>
  </FeatureGate>
</div>
