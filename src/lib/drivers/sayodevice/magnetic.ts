// SayoDevice v2 Hall-effect operations: actuation, rapid trigger, and live travel telemetry.
// Every write validates inputs up front, performs read-modify-write on AnalogKeyInfo2 (cmd 0x1c)
// to preserve calibration (zeroPos/maxValue), polarity, switch type and RT bounds, and commits
// to flash via SaveAll (cmd 0x0d) (docs/protocols/sayodevice.md).

import type { KeyMap, KeySettings } from "../../types.ts";
import { makeAbortError, type RapidTriggerChange } from "../base.ts";
import { actuationRange, checkedUm, round3, rtRange } from "./constants.ts";
import type { SayoDeviceContext } from "./context.ts";

export async function getKeySettings(ctx: SayoDeviceContext, signal?: AbortSignal): Promise<KeyMap<KeySettings>> {
  const out: KeyMap<KeySettings> = {};
  for (const [id, idx] of ctx.index) {
    if (signal?.aborted) throw makeAbortError();
    const rec = await ctx.readAnalogKey(idx, signal);
    out[id] = {
      actuation: round3(rec.triggerLevel / 1000),
      release: round3(rec.releaseLevel / 1000),
      rt: ctx.core.rtEnabled(rec.rtMode),
      rtPress: round3(rec.rapidTriggerLevel / 1000),
      rtRelease: round3(rec.rapidReleaseLevel / 1000),
    };
  }
  return out;
}

export async function setActuation(ctx: SayoDeviceContext, keyIds: string[], mm: number): Promise<void> {
  // Validate everything before enqueueing or sending any packet to the keyboard.
  const [min, max] = actuationRange(ctx.definition.travel);
  const triggerUm = checkedUm(mm, min, max, "actuation");
  const indices = [...new Set(keyIds.map((id) => ctx.indexOf(id)))];
  if (!indices.length) return;

  await ctx.serialize(async () => {
    for (const idx of indices) {
      const cur = await ctx.readAnalogKey(idx);
      // Vendor UI enforces release_level <= trigger_level; keep custom release_level untouched unless
      // the new actuation point drops below it.
      const nextRelease = cur.releaseLevel > triggerUm ? triggerUm : cur.releaseLevel;
      await ctx.writeAnalogKey(idx, {
        ...cur,
        triggerLevel: triggerUm,
        releaseLevel: nextRelease,
      });
    }
    await ctx.saveAll();
  });
}

export async function setRapidTrigger(
  ctx: SayoDeviceContext,
  keyIds: string[],
  change: RapidTriggerChange,
): Promise<void> {
  // Validate all inputs and key ids before enqueueing or sending any packet to the keyboard.
  const [rtMin, rtMax] = rtRange(ctx.definition.travel);
  const pressUm = change.press != null ? checkedUm(change.press, rtMin, rtMax, "rapid trigger press") : null;
  const releaseUm = change.release != null ? checkedUm(change.release, rtMin, rtMax, "rapid trigger release") : null;
  const indices = [...new Set(keyIds.map((id) => ctx.indexOf(id)))];
  if (!indices.length) return;

  await ctx.serialize(async () => {
    for (const idx of indices) {
      const cur = await ctx.readAnalogKey(idx);
      await ctx.writeAnalogKey(idx, {
        ...cur,
        rtMode: ctx.core.withRtEnabled(cur.rtMode, change.enabled),
        rapidTriggerLevel: pressUm ?? cur.rapidTriggerLevel,
        rapidReleaseLevel: releaseUm ?? cur.rapidReleaseLevel,
      });
    }
    await ctx.saveAll();
  });
}

export async function telemetry(ctx: SayoDeviceContext, signal?: AbortSignal): Promise<KeyMap<number>> {
  if (signal?.aborted) throw makeAbortError();
  // One cmd 0x15 sub 0x01 reply returns live travel in µm for every analog key simultaneously.
  const vals = ctx.core.decodeHallInfoUm(await ctx.ask(ctx.core.hallInfoUm(0), signal));
  const out: KeyMap<number> = {};
  for (const [id, idx] of ctx.index) {
    out[id] = idx < vals.length ? round3(vals[idx] / 1000) : 0;
  }
  return out;
}
