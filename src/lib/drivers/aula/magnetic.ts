// AULA HE Hall-effect operations: actuation, rapid trigger, dead zones, switch types, live
// travel telemetry, and advanced keys (mod-tap, toggle, release, DKS, multi-point, SOCD, depth duel).

import { ADV, FIELD, TELEMETRY, TOUCH, type KeyRecord, type Request } from "../../core/aula-core.ts";
import type { AdvancedKey, DeadzoneChange, KeyMap, KeySettings, SwitchOption } from "../../types.ts";
import { makeAbortError, type RapidTriggerChange } from "../base.ts";
import { MAX_DEADZONE_UM, UNSET, checkedUm, requireFinite, um } from "./constants.ts";
import type { AulaContext } from "./context.ts";

// ---- per-key performance ---------------------------------------------------

export interface KeySettingsOptions {
  /** Read the per-key dead zones (protocol 1.0.1+). */
  deadzones: boolean;
  /** Length of the keyboard's switch list; 0 skips the switch field (protocol 1.0.2+). */
  switchCount: number;
}

export async function getKeySettings(
  ctx: AulaContext,
  { deadzones, switchCount }: KeySettingsOptions,
  signal?: AbortSignal,
): Promise<KeyMap<KeySettings>> {
  if (signal?.aborted) throw makeAbortError();
  const fields: number[] = [FIELD.mode, FIELD.actuation, FIELD.rtPress, FIELD.rtRelease];
  if (deadzones) fields.push(FIELD.deadPress, FIELD.deadRelease);
  if (switchCount) fields.push(FIELD.switchIndex);
  const f = await ctx.readFields([...ctx.code.values()], fields, signal);
  const out: KeyMap<KeySettings> = {};
  for (const [id, c] of ctx.code) {
    const v = f.get(c)!;
    const s: KeySettings = {
      actuation: (v.get(FIELD.actuation) ?? 0) / 1000,
      rt: ctx.core.touchMode(v.get(FIELD.mode) ?? 0) === TOUCH.rapidTrigger,
      rtPress: (v.get(FIELD.rtPress) ?? 0) / 1000,
      rtRelease: (v.get(FIELD.rtRelease) ?? 0) / 1000,
    };
    const top = v.get(FIELD.deadPress), bottom = v.get(FIELD.deadRelease), sw = v.get(FIELD.switchIndex);
    if (top != null && top !== UNSET) s.topDeadzone = top / 1000;
    if (bottom != null && bottom !== UNSET) s.bottomDeadzone = bottom / 1000;
    if (sw != null && sw < switchCount) s.switchType = sw;
    out[id] = s;
  }
  return out;
}

export async function setActuation(ctx: AulaContext, keyIds: string[], mm: number) {
  const { min, max } = ctx.definition.travel;
  const actuationUm = checkedUm(mm, min, max, "actuation");
  const codes = [...new Set(keyIds.map((id) => ctx.codeOf(id)))];
  if (!codes.length) return;
  await ctx.serialize(async () => {
    const modes = await ctx.modes(codes);
    const recs: KeyRecord[] = [];
    for (const key of codes) {
      const m = modes.get(key)!;
      // Global mode ignores per-key actuation, so switch those keys to per-key mode.
      if (ctx.core.touchMode(m) === TOUCH.global) recs.push({ key, field: FIELD.mode, value: ctx.core.withTouchMode(m, TOUCH.perKey) });
      recs.push({ key, field: FIELD.actuation, value: actuationUm });
    }
    await ctx.writeFields(recs);
  });
}

export async function setRapidTrigger(ctx: AulaContext, keyIds: string[], { enabled, press, release }: RapidTriggerChange) {
  const { rtMin, rtMax } = ctx.definition.travel;
  const pressUm = press != null ? checkedUm(press, rtMin, rtMax, "rapid trigger press") : null;
  const releaseUm = release != null ? checkedUm(release, rtMin, rtMax, "rapid trigger release") : null;
  const codes = [...new Set(keyIds.map((id) => ctx.codeOf(id)))];
  if (!codes.length) return;
  await ctx.serialize(async () => {
    const modes = await ctx.modes(codes);
    const recs: KeyRecord[] = [];
    for (const key of codes) {
      const touch = enabled ? TOUCH.rapidTrigger : TOUCH.perKey;
      recs.push({ key, field: FIELD.mode, value: ctx.core.withTouchMode(modes.get(key)!, touch) }); // keeps advanced-key type
      if (enabled && pressUm != null) recs.push({ key, field: FIELD.rtPress, value: pressUm });
      if (enabled && releaseUm != null) recs.push({ key, field: FIELD.rtRelease, value: releaseUm });
    }
    await ctx.writeFields(recs);
  });
}

/** Top (trigger) and bottom (bottom-out) dead zones, per key, like the official app since protocol 1.0.1. */
export async function setDeadzones(ctx: AulaContext, keyIds: string[], { top, bottom, release }: DeadzoneChange) {
  if (release != null) throw new Error("this keyboard has no independent release point");
  const topUm = top != null ? checkedUm(top, 0, MAX_DEADZONE_UM / 1000, "top dead zone") : null;
  const bottomUm = bottom != null ? checkedUm(bottom, 0, MAX_DEADZONE_UM / 1000, "bottom dead zone") : null;
  const codes = [...new Set(keyIds.map((id) => ctx.codeOf(id)))];
  if (!codes.length || (topUm == null && bottomUm == null)) return;
  const recs: KeyRecord[] = [];
  for (const key of codes) {
    if (topUm != null) recs.push({ key, field: FIELD.deadPress, value: topUm });
    if (bottomUm != null) recs.push({ key, field: FIELD.deadRelease, value: bottomUm });
  }
  await ctx.writeFields(recs);
}

/** `switchId` is a position in `switchTypes` (the keyboard's own switch list). */
export async function setSwitchType(ctx: AulaContext, keyIds: string[], switchId: number, switchTypes: readonly SwitchOption[]) {
  if (!(Number.isInteger(switchId) && switchId >= 0 && switchId < switchTypes.length)) {
    throw new Error(`switch must be one of ${switchTypes.map((s) => s.id).join(", ") || "(none reported)"}`);
  }
  const codes = [...new Set(keyIds.map((id) => ctx.codeOf(id)))];
  if (!codes.length) return;
  await ctx.writeFields(codes.map((key) => ({ key, field: FIELD.switchIndex, value: switchId })));
}

// ---- live travel -------------------------------------------------------------

export async function telemetry(ctx: AulaContext, focusKeyId?: string, signal?: AbortSignal): Promise<KeyMap<number>> {
  if (signal?.aborted) throw makeAbortError();
  const focusPos = focusKeyId != null ? ctx.pos.get(focusKeyId) : undefined;
  if (focusPos) {
    const focusIdx = ctx.core.matrixIndex(focusPos[0], focusPos[1]);
    const half: 1 | 2 = focusIdx < 63 ? 1 : 2; // a half is 3 rows x 21 columns = 63 values
    const base = half === 1 ? 0 : 63;
    const t = ctx.core.decodeTelemetry(await ctx.ask(ctx.core.telemetry(TELEMETRY.travelUm, half), signal));
    if (t.mode !== TELEMETRY.travelUm) throw new Error(`telemetry reply for mode ${t.mode}`);
    const out: KeyMap<number> = {};
    for (const [id, [row, col]] of ctx.pos) {
      const idx = ctx.core.matrixIndex(row, col);
      if (idx >= base && idx < base + t.values.length) out[id] = t.values[idx - base] / 1000;
    }
    return out;
  }
  const grid: number[] = [];
  for (const half of [1, 2] as const) {
    if (signal?.aborted) throw makeAbortError();
    const t = ctx.core.decodeTelemetry(await ctx.ask(ctx.core.telemetry(TELEMETRY.travelUm, half), signal));
    if (t.mode !== TELEMETRY.travelUm) throw new Error(`telemetry reply for mode ${t.mode}`);
    grid.push(...t.values);
  }
  const out: KeyMap<number> = {};
  for (const [id, [row, col]] of ctx.pos) out[id] = grid[ctx.core.matrixIndex(row, col)] / 1000;
  return out;
}

// ---- advanced keys -----------------------------------------------------------

export async function getAdvancedKeys(ctx: AulaContext, signal?: AbortSignal): Promise<AdvancedKey[]> {
  if (signal?.aborted) throw makeAbortError();
  const modes = await ctx.modes([...ctx.code.values()], signal);
  const used = [...modes].filter(([, m]) => ctx.core.advType(m)).map(([c]) => c);
  if (!used.length) return [];
  const extra = [FIELD.depth1, FIELD.depth1 + 1, FIELD.depth1 + 2, ...[0, 1, 2, 3, 4, 5, 6, 7].map((i) => FIELD.action1 + i), FIELD.holdTime];
  const f = await ctx.readFields(used, extra, signal);
  const idOf = ctx.idByCode;
  const out: AdvancedKey[] = [];
  const seen = new Set<number>();
  for (const c of used) {
    const v = f.get(c)!, t = ctx.core.advType(modes.get(c)!), key = idOf.get(c)!;
    const get = (field: number) => v.get(field) ?? 0;
    const codes = [0, 1, 2, 3].map((i) => get(FIELD.action1 + i));
    if (t === ADV.modTap) out.push({ type: "mod_tap", key, hold: codes[0], tap: codes[1], holdMs: get(FIELD.holdTime) * 10 });
    else if (t === ADV.toggle) out.push({ type: "toggle", key, code: codes[0], holdMs: get(FIELD.holdTime) * 10 });
    else if (t === ADV.release) out.push({ type: "release", key, code: codes[0] });
    else if (t === ADV.dks) out.push({ type: "dks", key, codes, masks: [0, 1, 2, 3].map((i) => get(FIELD.stageMask1 + i)), depth: get(FIELD.depth1) / 1000 });
    else if (t === ADV.multiPoint) out.push({ type: "multi_point", key, codes: codes.slice(0, 3), depths: [0, 1, 2].map((i) => get(FIELD.depth1 + i) / 1000) });
    else if (t === ADV.socd || t === ADV.depthDuel) {
      if (seen.has(c)) continue;
      let a = c, b = codes[0], mode = 0;
      if (t === ADV.socd) {
        if (signal?.aborted) throw makeAbortError();
        const r = ctx.core.decodeSocd(await ctx.ask(ctx.core.socd(0, c, 0, 0, 0), signal));
        if (r.a) { a = r.a; b = r.b; }
        mode = r.mode;
      }
      seen.add(a); seen.add(b);
      const other = idOf.get(b) ?? "";
      out.push(t === ADV.socd ? { type: "socd", key: idOf.get(a) ?? key, other, mode } : { type: "depth_duel", key: idOf.get(a) ?? key, other });
    } else out.push({ type: t === ADV.macro ? "macro" : "unknown", key });
  }
  return out;
}

/** Replaces whatever the key (and `other`, for pairs) had. */
export async function setAdvancedKey(ctx: AulaContext, item: AdvancedKey) {
  const k = ctx.codeOf(item.key);
  let req: Request;
  switch (item.type) {
    case "mod_tap":
      requireFinite(item.holdMs, "hold time");
      req = ctx.core.modTap(k, item.hold, item.tap, item.holdMs);
      break;
    case "toggle":
      requireFinite(item.holdMs, "hold time");
      req = ctx.core.toggle(k, item.code, item.holdMs);
      break;
    case "release":
      req = ctx.core.release(k, item.code);
      break;
    case "dks":
      requireFinite(item.depth, "DKS depth");
      req = ctx.core.dks(k, item.codes, item.masks, um(item.depth));
      break;
    case "multi_point":
      for (const d of item.depths) requireFinite(d, "multi-point depth");
      req = ctx.core.multiPoint(k, item.codes, item.depths.map(um));
      break;
    case "socd":
      req = ctx.core.socd(1, k, ctx.codeOf(item.other), item.mode, 10);
      break;
    case "depth_duel":
      req = ctx.core.depthDuel(k, ctx.codeOf(item.other));
      break;
    default:
      throw new Error(`can't create a ${item.type} key`);
  }
  await ctx.serialize(async () => {
    await clearAdvancedKeyUnlocked(ctx, item.key);
    if ("other" in item) await clearAdvancedKeyUnlocked(ctx, item.other);
    await ctx.ask(req);
  });
}

async function clearAdvancedKeyUnlocked(ctx: AulaContext, keyId: string) {
  const c = ctx.codeOf(keyId);
  const f = (await ctx.readFields([c], [FIELD.mode, FIELD.action1])).get(c)!;
  const mode = f.get(FIELD.mode) ?? 0, t = ctx.core.advType(mode);
  if (!t) return;
  const keys = [c];
  if (t === ADV.socd) {
    const r = ctx.core.decodeSocd(await ctx.ask(ctx.core.socd(0, c, 0, 0, 0)));
    keys.push(r.a === c ? r.b : r.a);
  } else if (t === ADV.depthDuel) keys.push(f.get(FIELD.action1) ?? 0);
  const all = [...new Set(keys.filter(Boolean))];
  const modes = await ctx.modes(all);
  await ctx.writeFields(all.map((key) => ({ key, field: FIELD.mode, value: ctx.core.withTouchMode(0, ctx.core.touchMode(modes.get(key)!)) })));
}

/** Back to a normal key, keeping its touch mode; a SOCD / depth-duel partner is cleared too. */
export async function clearAdvancedKey(ctx: AulaContext, keyId: string) {
  ctx.codeOf(keyId);
  await ctx.serialize(() => clearAdvancedKeyUnlocked(ctx, keyId));
}
