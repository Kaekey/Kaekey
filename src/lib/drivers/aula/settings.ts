// AULA HE onboard profiles (order 112, names via order 70), keymaps (per-key fields 0-3),
// and device settings (polling rate, Win/Mac mode, Win-lock).

import { FIELD, ORDER, POLLING_HZ, PROFILES } from "../../core/aula-core.ts";
import type { DeviceSettings, KeyMap, ProfileInfo } from "../../types.ts";
import { makeAbortError } from "../base.ts";
import { checkedIndex } from "../shared.ts";
import { PROFILE_SWITCH_MS } from "./constants.ts";
import type { AulaContext } from "./context.ts";

// ---- profiles --------------------------------------------------------------

export async function getProfiles(ctx: AulaContext, signal?: AbortSignal): Promise<ProfileInfo> {
  if (signal?.aborted) throw makeAbortError();
  const active = await ctx.value(ORDER.profile, PROFILES, signal); // arg PROFILES (4) = query
  const names: string[] = [];
  for (let i = 0; i < PROFILES; i++) {
    if (signal?.aborted) throw makeAbortError();
    names.push(ctx.core.decodeProfileName(await ctx.ask(ctx.core.profileName(0, i), signal), i));
  }
  return { active, names };
}

export async function setActiveProfile(ctx: AulaContext, index: number) {
  checkedIndex(index, PROFILES, "profile");
  await ctx.exchange(ctx.core.query(ORDER.profile, index), { optional: true });
  await ctx.session.delay(PROFILE_SWITCH_MS);
}

export async function renameProfile(ctx: AulaContext, index: number, name: string) {
  await ctx.ask(ctx.core.profileName(1, index, name));
}

// ---- keymaps ---------------------------------------------------------------
// Fields 0-3 hold the base layer and Fn1-Fn3; code 1 in an Fn layer means "transparent".

export async function getKeymap(ctx: AulaContext, layer: number, layers: number, signal?: AbortSignal): Promise<KeyMap<number>> {
  if (signal?.aborted) throw makeAbortError();
  const idx = checkedIndex(layer, layers, "layer");
  const field = FIELD.layer0 + idx;
  const f = await ctx.readFields([...ctx.code.values()], [field], signal);
  const out: KeyMap<number> = {};
  for (const [id, c] of ctx.code) out[id] = f.get(c)?.get(field) ?? 0;
  return out;
}

export async function setKeymap(ctx: AulaContext, layer: number, layers: number, changes: KeyMap<number>) {
  const idx = checkedIndex(layer, layers, "layer");
  await ctx.writeFields(Object.entries(changes).map(([id, code]) => ({ key: ctx.codeOf(id), field: FIELD.layer0 + idx, value: code })));
}

// ---- device settings -------------------------------------------------------

export async function getDeviceSettings(ctx: AulaContext, signal?: AbortSignal): Promise<DeviceSettings> {
  if (signal?.aborted) throw makeAbortError();
  const pollingRate = POLLING_HZ[await ctx.value(ORDER.polling, 7, signal)]; // arg 7 = query
  if (signal?.aborted) throw makeAbortError();
  const osMode = (await ctx.value(ORDER.isMac, undefined, signal)) === 1 ? "mac" : "win";
  if (signal?.aborted) throw makeAbortError();
  const winLock = (await ctx.value(ORDER.winLock, 0xff, signal)) === 1; // arg 0xFF = query
  return { pollingRate, pollingRates: [...POLLING_HZ], osMode, winLock };
}

export async function setDeviceSettings(ctx: AulaContext, change: DeviceSettings) {
  const { osMode, winLock, pollingRate } = change;
  if (osMode !== undefined && osMode !== "mac" && osMode !== "win") throw new Error("invalid OS mode");
  if (winLock !== undefined && typeof winLock !== "boolean") throw new Error("invalid Win lock");
  const code = pollingRate === undefined ? undefined : POLLING_HZ.indexOf(pollingRate as (typeof POLLING_HZ)[number]);
  if (code !== undefined && code < 0) throw new Error(`polling rate must be one of ${POLLING_HZ.join(", ")} Hz`);

  if (osMode !== undefined) {
    const order = osMode === "mac" ? ORDER.setMac : ORDER.setWin;
    if ((await ctx.value(order)) !== 1) throw new Error(`the keyboard refused ${osMode} mode`);
  }
  if (winLock !== undefined) {
    const now = (await ctx.value(ORDER.winLock, 0xff)) === 1;
    if (now !== winLock) await ctx.exchange(ctx.core.query(ORDER.winLock, 1), { optional: true }); // a toggle; no reply
  }
  if (code !== undefined) {
    await ctx.exchange(ctx.core.query(ORDER.polling, code), { optional: true });
    return { reconnects: true }; // the keyboard re-enumerates on USB
  }
}
