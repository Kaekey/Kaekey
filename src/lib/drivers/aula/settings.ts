// AULA HE onboard profiles (order 112, names via order 70), keymaps (per-key fields 0-3),
// and device settings (polling rate, Win/Mac mode, Win-lock).

import { FIELD, ORDER, POLLING_HZ, PROFILES } from "../../core/aula-core.ts";
import type { DeviceSettings, KeyMap, ProfileInfo } from "../../types.ts";
import { PROFILE_SWITCH_MS, sleep } from "./constants.ts";
import type { AulaContext } from "./context.ts";

// ---- profiles --------------------------------------------------------------

export async function getProfiles(ctx: AulaContext): Promise<ProfileInfo> {
  const active = await ctx.value(ORDER.profile, PROFILES); // arg PROFILES (4) = query
  const names: string[] = [];
  for (let i = 0; i < PROFILES; i++) names.push(ctx.core.decodeProfileName(await ctx.ask(ctx.core.profileName(0, i)), i));
  return { active, names };
}

export async function setActiveProfile(ctx: AulaContext, index: number) {
  if (!(index >= 0 && index < PROFILES)) throw new Error(`profile must be 0-${PROFILES - 1}`);
  await ctx.exchange(ctx.core.query(ORDER.profile, index), { optional: true });
  await sleep(PROFILE_SWITCH_MS);
}

export async function renameProfile(ctx: AulaContext, index: number, name: string) {
  await ctx.ask(ctx.core.profileName(1, index, name));
}

// ---- keymaps ---------------------------------------------------------------
// Fields 0-3 hold the base layer and Fn1-Fn3; code 1 in an Fn layer means "transparent".

export async function getKeymap(ctx: AulaContext, layer: number): Promise<KeyMap<number>> {
  const field = FIELD.layer0 + layer;
  const f = await ctx.readFields([...ctx.code.values()], [field]);
  const out: KeyMap<number> = {};
  for (const [id, c] of ctx.code) out[id] = f.get(c)?.get(field) ?? 0;
  return out;
}

export async function setKeymap(ctx: AulaContext, layer: number, layers: number, changes: KeyMap<number>) {
  if (!(layer >= 0 && layer < layers)) throw new Error(`layer must be 0-${layers - 1}`);
  await ctx.writeFields(Object.entries(changes).map(([id, code]) => ({ key: ctx.codeOf(id), field: FIELD.layer0 + layer, value: code })));
}

// ---- device settings -------------------------------------------------------

export async function getDeviceSettings(ctx: AulaContext): Promise<DeviceSettings> {
  return {
    pollingRate: POLLING_HZ[await ctx.value(ORDER.polling, 7)], pollingRates: [...POLLING_HZ], // arg 7 = query
    osMode: (await ctx.value(ORDER.isMac)) === 1 ? "mac" : "win",
    winLock: (await ctx.value(ORDER.winLock, 0xff)) === 1, // arg 0xFF = query
  };
}

export async function setDeviceSettings(ctx: AulaContext, change: DeviceSettings) {
  if (change.osMode) {
    const order = change.osMode === "mac" ? ORDER.setMac : ORDER.setWin;
    if ((await ctx.value(order)) !== 1) throw new Error(`the keyboard refused ${change.osMode} mode`);
  }
  if (change.winLock != null) {
    const now = (await ctx.value(ORDER.winLock, 0xff)) === 1;
    if (now !== change.winLock) await ctx.exchange(ctx.core.query(ORDER.winLock, 1), { optional: true }); // a toggle; no reply
  }
  if (change.pollingRate != null) {
    const code = POLLING_HZ.indexOf(change.pollingRate as (typeof POLLING_HZ)[number]);
    if (code < 0) throw new Error(`polling rate must be one of ${POLLING_HZ.join(", ")} Hz`);
    await ctx.exchange(ctx.core.query(ORDER.polling, code), { optional: true });
    return { reconnects: true }; // the keyboard re-enumerates on USB
  }
}
