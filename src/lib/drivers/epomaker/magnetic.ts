// Epomaker RY5088 Hall-effect operations: actuation, deadzones, switch types,
// rapid trigger, live travel telemetry, and advanced keys (MT, TGL, DKS, SOCD, Combo Burst).

import { MAG_MODE, STROKE_SCALE, SUBOP, TOTAL_MATRIX_SLOTS } from "../../core/epomaker-core.ts";
import type { AdvancedKey, DeadzoneChange, KeyMap, KeySettings } from "../../types.ts";
import type { RapidTriggerChange } from "../base.ts";
import {
  EPOMAKER_SWITCH_TYPES,
  MAX_ACTUATION_MM,
  MAX_DEADZONE_MM,
  MAX_DKS_MM,
  MAX_RT_MM,
  MIN_ACTUATION_MM,
  MIN_DEADZONE_MM,
  MIN_DKS_MM,
  MIN_RT_MM,
  clamp,
  requireFinite,
  round2,
  sleep,
  u16le,
} from "./constants.ts";
import type { EpomakerContext } from "./context.ts";

// ---- per-key performance ---------------------------------------------------

export async function getKeySettings(ctx: EpomakerContext, signal?: AbortSignal): Promise<KeyMap<KeySettings>> {
  return ctx.serialize(async () => {
    const act = await ctx.readMagneticBulkRaw(SUBOP.actuation, signal);
    const rel = await ctx.readMagneticBulkRaw(SUBOP.release, signal);
    const mode = await ctx.readMagneticBulkRaw(SUBOP.keyMode, signal);
    const rtp = await ctx.readMagneticBulkRaw(SUBOP.rtPress, signal);
    const rtr = await ctx.readMagneticBulkRaw(SUBOP.rtRelease, signal);
    const top = await ctx.readMagneticBulkRaw(SUBOP.topDeadzone, signal);
    const bot = await ctx.readMagneticBulkRaw(SUBOP.bottomDeadzone, signal);
    const sw = await ctx.readMagneticBulkRaw(SUBOP.switchType, signal);
    const out: KeyMap<KeySettings> = {};
    for (const [id, s] of ctx.slot) {
      const actRaw = u16le(act, s * 2);
      const relRaw = u16le(rel, s * 2);
      const rt = ctx.core.modeRt(mode[s] ?? 0);
      const rtpRaw = u16le(rtp, s * 2);
      const rtrRaw = u16le(rtr, s * 2);
      const actMm = actRaw > 0 ? round2(actRaw / STROKE_SCALE) : 2.0;
      const relMm = relRaw > 0 ? round2(relRaw / STROKE_SCALE) : actMm;
      const topRaw = top[s] ?? 0;
      const botRaw = u16le(bot, s * 2);
      out[id] = {
        actuation: actMm,
        release: relMm,
        rt,
        rtPress: rt ? round2(rtpRaw / STROKE_SCALE) : (rtpRaw > 0 ? round2(rtpRaw / STROKE_SCALE) : 0.2),
        rtRelease: rt ? round2(rtrRaw / STROKE_SCALE) : (rtrRaw > 0 ? round2(rtrRaw / STROKE_SCALE) : 0.2),
        topDeadzone: round2(clamp(topRaw, 0, MAX_DEADZONE_MM * STROKE_SCALE) / STROKE_SCALE),
        bottomDeadzone: round2(clamp(botRaw, 0, MAX_DEADZONE_MM * STROKE_SCALE) / STROKE_SCALE),
        switchType: clamp(sw[s] ?? 0, 0, EPOMAKER_SWITCH_TYPES.length - 1),
      };
    }
    return out;
  }, signal);
}

export async function setActuation(ctx: EpomakerContext, keyIds: string[], mm: number) {
  if (!keyIds.length) return;
  requireFinite(mm, "actuation");
  const slots = keyIds.map((id) => ctx.slotOf(id));
  const raw = Math.round(clamp(mm, MIN_ACTUATION_MM, MAX_ACTUATION_MM) * STROKE_SCALE);
  await ctx.serialize(async () => {
    // The release point follows the actuation point only while it matches it (or is unset);
    // a custom release point set on the Deadzones card is kept.
    const act = await ctx.readMagneticBulkRaw(SUBOP.actuation);
    const rel = await ctx.readMagneticBulkRaw(SUBOP.release);
    for (let i = 0; i < slots.length; i++) {
      const s = slots[i];
      const isLast = i === slots.length - 1;
      const curRel = u16le(rel, s * 2);
      const follows = curRel === 0 || curRel === u16le(act, s * 2);
      await ctx.sendRaw(ctx.core.setMagneticU16(SUBOP.actuation, s, raw, isLast && !follows));
      if (follows) await ctx.sendRaw(ctx.core.setMagneticU16(SUBOP.release, s, raw, isLast));
    }
    await sleep(ctx.flashCommitMs);
  });
}

export async function setDeadzones(ctx: EpomakerContext, keyIds: string[], { top, bottom, release }: DeadzoneChange) {
  if (!keyIds.length) return;
  const ops: { subOp: number; u16: boolean; raw: number }[] = [];
  if (top != null) {
    requireFinite(top, "top deadzone");
    ops.push({ subOp: SUBOP.topDeadzone, u16: false, raw: Math.round(clamp(top, MIN_DEADZONE_MM, MAX_DEADZONE_MM) * STROKE_SCALE) });
  }
  if (bottom != null) {
    requireFinite(bottom, "bottom deadzone");
    ops.push({ subOp: SUBOP.bottomDeadzone, u16: true, raw: Math.round(clamp(bottom, MIN_DEADZONE_MM, MAX_DEADZONE_MM) * STROKE_SCALE) });
  }
  if (release != null) {
    requireFinite(release, "release point");
    ops.push({ subOp: SUBOP.release, u16: true, raw: Math.round(clamp(release, MIN_ACTUATION_MM, MAX_ACTUATION_MM) * STROKE_SCALE) });
  }
  if (!ops.length) return;
  const slots = keyIds.map((id) => ctx.slotOf(id));
  await ctx.serialize(async () => {
    for (let i = 0; i < slots.length; i++) {
      const s = slots[i];
      const isLastKey = i === slots.length - 1;
      for (let j = 0; j < ops.length; j++) {
        const op = ops[j];
        const save = isLastKey && j === ops.length - 1;
        const pkt = op.u16
          ? ctx.core.setMagneticU16(op.subOp, s, op.raw, save)
          : ctx.core.setMagneticU8(op.subOp, s, op.raw, save);
        await ctx.sendRaw(pkt);
      }
    }
    await sleep(ctx.flashCommitMs);
  });
}

export async function setSwitchType(ctx: EpomakerContext, keyIds: string[], switchId: number) {
  if (!keyIds.length) return;
  requireFinite(switchId, "switch type");
  const val = clamp(Math.round(switchId), 0, EPOMAKER_SWITCH_TYPES.length - 1);
  const targets = new Set(keyIds.map((id) => ctx.slotOf(id)));
  await ctx.serialize(async () => {
    // RY5088 firmware keeps active switch types in one board-global RAM buffer (loaded from a single
    // flash sector on boot/deep-sleep wake and read by 0xE5 sub_op=252, shared across all profiles),
    // while 0x65 sub_op=252 writes into a separate staging buffer that starts all-zeros after boot /
    // deep sleep and is never pre-loaded from flash. On commit (save=1), firmware flashes the ENTIRE
    // staging buffer and reloads the active table — so writing only a subset of keys wipes every other
    // key back to preset #0 (Outemu). Read the active table first and re-stage every non-zero (and
    // target) slot before committing; also re-stage zero slots until this session has completed a full
    // commit, in case staging holds uncommitted bytes from an aborted batch.
    const updates: [number, number][] = [];
    if (targets.size === ctx.slot.size) {
      for (const s of ctx.slot.values()) updates.push([s, val]);
    } else {
      const existing = await ctx.readMagneticBulkRaw(SUBOP.switchType);
      const resyncZeros = !ctx.switchStagingSynced;
      for (const s of ctx.slot.values()) {
        const next = targets.has(s) ? val : clamp(existing[s] ?? 0, 0, EPOMAKER_SWITCH_TYPES.length - 1);
        if (resyncZeros || targets.has(s) || next !== 0) updates.push([s, next]);
      }
    }

    // Stage zero slots before non-zero slots so the final commit packet (save=1) lands on a
    // non-zero slot whenever one exists.
    updates.sort((a, b) => (a[1] === 0 ? 0 : 1) - (b[1] === 0 ? 0 : 1));

    ctx.switchStagingSynced = false;
    for (let i = 0; i < updates.length; i++) {
      const [slot, nextVal] = updates[i];
      await ctx.sendRaw(ctx.core.setMagneticU8(SUBOP.switchType, slot, nextVal, i === updates.length - 1));
    }
    ctx.switchStagingSynced = true;
    // SUBOP 252 uses a two-stage firmware timer before erasing/flashing the switch-type sector
    // and reloading the active table, so allow extra settle time when flashCommitMs is enabled.
    await sleep(ctx.flashCommitMs > 0 ? Math.max(ctx.flashCommitMs, 350) : 0);
  });
}

export async function setRapidTrigger(ctx: EpomakerContext, keyIds: string[], { enabled, press, release }: RapidTriggerChange) {
  if (!keyIds.length) return;
  if (press != null) requireFinite(press, "rapid trigger press");
  if (release != null) requireFinite(release, "rapid trigger release");
  const slots = keyIds.map((id) => ctx.slotOf(id));
  await ctx.serialize(async () => {
    // Preserve each key's existing actuation, release travel, RT distances (when omitted)
    // and advanced-key mode bits (e.g. SOCD/DKS/MT/TGL).
    const act = await ctx.readMagneticBulkRaw(SUBOP.actuation);
    const rel = await ctx.readMagneticBulkRaw(SUBOP.release);
    const mode = await ctx.readMagneticBulkRaw(SUBOP.keyMode);
    const rtp = await ctx.readMagneticBulkRaw(SUBOP.rtPress);
    const rtr = await ctx.readMagneticBulkRaw(SUBOP.rtRelease);

    for (let i = 0; i < slots.length; i++) {
      const s = slots[i];
      const isLast = i === slots.length - 1;
      const advMode = ctx.core.modeAdv(mode[s] ?? 0);
      const curAct = u16le(act, s * 2);
      const effAct = curAct > 0 ? clamp(curAct, MIN_ACTUATION_MM * STROKE_SCALE, MAX_ACTUATION_MM * STROKE_SCALE) : 200;
      const curRel = u16le(rel, s * 2);
      const effRel = curRel > 0 ? clamp(curRel, MIN_ACTUATION_MM * STROKE_SCALE, MAX_ACTUATION_MM * STROKE_SCALE) : effAct;

      if (enabled) {
        const curPress = u16le(rtp, s * 2);
        const curRtRel = u16le(rtr, s * 2);
        const effPress = press != null
          ? Math.round(clamp(press, MIN_RT_MM, MAX_RT_MM) * STROKE_SCALE)
          : (curPress > 0 ? clamp(curPress, 1, MAX_RT_MM * STROKE_SCALE) : 20);
        const effRtRel = release != null
          ? Math.round(clamp(release, MIN_RT_MM, MAX_RT_MM) * STROKE_SCALE)
          : (curRtRel > 0 ? clamp(curRtRel, 1, MAX_RT_MM * STROKE_SCALE) : 20);

        await ctx.sendRaw(ctx.core.setMagneticU8(SUBOP.keyMode, s, ctx.core.withRt(advMode, true), false));
        await ctx.sendRaw(ctx.core.setMagneticU16(SUBOP.actuation, s, effAct, false));
        await ctx.sendRaw(ctx.core.setMagneticU16(SUBOP.rtPress, s, effPress, false));
        await ctx.sendRaw(ctx.core.setMagneticU16(SUBOP.rtRelease, s, effRtRel, isLast));
      } else {
        await ctx.sendRaw(ctx.core.setMagneticU8(SUBOP.keyMode, s, ctx.core.withRt(advMode, false), false));
        await ctx.sendRaw(ctx.core.setMagneticU16(SUBOP.actuation, s, effAct, false));
        await ctx.sendRaw(ctx.core.setMagneticU16(SUBOP.release, s, effRel, isLast));
      }
    }
    await sleep(ctx.flashCommitMs);
  });
}

// ---- live travel telemetry -------------------------------------------------

export async function telemetry(
  ctx: EpomakerContext,
  signal?: AbortSignal,
  focusKeyId?: string,
): Promise<KeyMap<number>> {
  return ctx.serialize(async () => {
    const focusSlot = focusKeyId != null ? ctx.slot.get(focusKeyId) : undefined;
    let pages: readonly number[];
    if (focusSlot != null) {
      pages = [focusSlot >> 5];
    } else if (ctx.lastTelemetryPage != null && ctx.liveTravelPages.includes(ctx.lastTelemetryPage)) {
      // Read other pages first so the MCU's USB reply buffer ends primed on the active key's page.
      pages = [
        ...ctx.liveTravelPages.filter((p) => p !== ctx.lastTelemetryPage),
        ctx.lastTelemetryPage,
      ];
    } else {
      pages = ctx.liveTravelPages;
    }
    const out: KeyMap<number> = {};
    for (const p of pages) {
      const reply = await ctx.queryTelemetryRaw(ctx.core.getMagneticBulk(SUBOP.liveTravel, p), p, signal);
      if (!reply) continue;
      const decoded = ctx.core.decodeLiveTravelPageSafe(reply, p);
      if (!decoded) continue;
      const baseSlot = p << 5;
      const keys = ctx.keysByTravelPage.get(p);
      if (!keys) continue;
      for (const [id, s] of keys) {
        out[id] = round2(u16le(decoded, (s - baseSlot) * 2) / STROKE_SCALE);
      }
    }
    return out;
  }, signal);
}

// ---- advanced keys ---------------------------------------------------------

export async function getAdvancedKeys(ctx: EpomakerContext, signal?: AbortSignal): Promise<AdvancedKey[]> {
  return ctx.serialize(async () => {
    const profile = ctx.core.decodeProfile(await ctx.queryRaw(ctx.core.getProfile(), signal));
    const layers: Uint8Array[] = [];
    for (let l = 0; l < 4; l++) layers.push(await ctx.readMatrixPagesRaw(profile, l, signal));
    const modeRaw = await ctx.readMagneticBulkRaw(SUBOP.keyMode, signal);
    const dksTravel = await ctx.readMagneticBulkRaw(SUBOP.dksStartTravel, signal);
    const dksStates = await ctx.readMagneticBulkRaw(SUBOP.dksBulkModes, signal);
    const mtTime = await ctx.readMagneticBulkRaw(SUBOP.mtHoldTime, signal);
    const socdRaw = await ctx.readMagneticBulkRaw(SUBOP.socdPartner, signal);

    const layerHid = (l: number, s: number) => {
      const off = s * 4;
      return layers[l][off + 1] !== 0 ? layers[l][off + 1] : layers[l][off + 2];
    };

    const out: AdvancedKey[] = [];
    const seenSocd = new Set<string>();

    for (const [s, keyId] of ctx.idBySlot) {
      const adv = ctx.core.modeAdv(modeRaw[s] ?? 0);
      if (adv === MAG_MODE.normal) {
        const off = s * 4;
        const b0 = layers[0][off], b1 = layers[0][off + 1], b2 = layers[0][off + 2], b3 = layers[0][off + 3];
        if (ctx.holdsComboBurst(profile, s, b0, b1, b2, b3)) {
          out.push({
            type: "combo_burst",
            key: keyId,
            codes: b3 !== 0 ? [b1, b2, b3] : [b1, b2],
          });
        }
      } else if (adv === MAG_MODE.mt) {
        out.push({
          type: "mod_tap",
          key: keyId,
          hold: layerHid(0, s),
          tap: layerHid(1, s),
          holdMs: (mtTime[s] ?? 20) * 10,
        });
      } else if (adv === MAG_MODE.tglHold || adv === MAG_MODE.tglTap) {
        out.push({
          type: "toggle",
          key: keyId,
          code: layerHid(0, s),
          holdMs: adv === MAG_MODE.tglHold ? 200 : 0,
        });
      } else if (adv === MAG_MODE.dks) {
        const rawT = u16le(dksTravel, s * 2);
        const codes = [0, 1, 2, 3].map((l) => layerHid(l, s));
        const masks = [0, 1, 2, 3].map((l) => dksStates[l * TOTAL_MATRIX_SLOTS + s] ?? 0);
        out.push({
          type: "dks",
          key: keyId,
          codes,
          masks,
          depth: round2((rawT > 0 ? rawT : 100) / STROKE_SCALE),
        });
      } else if (adv === MAG_MODE.snap) {
        const partner = socdRaw[s] ?? 0;
        const partnerId = ctx.idBySlot.get(partner);
        if (partnerId && partner !== s) {
          const pairKey = s < partner ? `${s}:${partner}` : `${partner}:${s}`;
          if (!seenSocd.has(pairKey)) {
            seenSocd.add(pairKey);
            out.push({ type: "socd", key: keyId, other: partnerId, mode: 0 });
          }
        }
      }
    }
    return out;
  }, signal);
}

async function clearAdvancedKeyRaw(ctx: EpomakerContext, keyId: string) {
  const s = ctx.slotOf(keyId);
  const profile = ctx.core.decodeProfile(await ctx.queryRaw(ctx.core.getProfile()));
  const wasComboBurst = ctx.isComboBurst(profile, s);
  const modeRaw = await ctx.readMagneticBulkRaw(SUBOP.keyMode);
  const socdRaw = await ctx.readMagneticBulkRaw(SUBOP.socdPartner);
  const curMode = modeRaw[s] ?? 0;
  const adv = ctx.core.modeAdv(curMode);
  const rt = ctx.core.modeRt(curMode);

  if (adv === MAG_MODE.snap) {
    const partner = socdRaw[s] ?? 0;
    if (partner !== s && ctx.idBySlot.has(partner)) {
      const partnerRt = ctx.core.modeRt(modeRaw[partner] ?? 0);
      await ctx.sendRaw(ctx.core.setMagneticU8(SUBOP.keyMode, s, ctx.core.withRt(MAG_MODE.normal, rt), false));
      await ctx.sendRaw(ctx.core.setMagneticU8(SUBOP.keyMode, partner, ctx.core.withRt(MAG_MODE.normal, partnerRt), true));
      ctx.markComboBurst(profile, s, false);
      await sleep(ctx.flashCommitMs);
      return;
    }
  }

  if (adv !== MAG_MODE.normal) {
    const defHid = ctx.defaultCode.get(s) ?? 0;
    for (let l = 0; l < 4; l++) {
      await ctx.sendRaw(ctx.core.setKeyMatrix(profile, s, l, l === 3, 0, 0, l === 0 ? defHid : 0, 0, 0));
    }
    await sleep(ctx.flashCommitMs);
    await ctx.sendRaw(ctx.core.setMagneticU8(SUBOP.keyMode, s, ctx.core.withRt(MAG_MODE.normal, rt), true));
    ctx.markComboBurst(profile, s, false);
    await sleep(ctx.flashCommitMs);
    return;
  }

  // Layer 0 holds a Combo Burst: restore the default key. A 2-key [0, mask, key, 0] that wasn't
  // recorded as a combo is a modifier remap and is left alone.
  const l0 = await ctx.readMatrixPagesRaw(profile, 0);
  const off = s * 4;
  if (l0[off] === 0 && l0[off + 1] !== 0 && l0[off + 2] !== 0 && (l0[off + 3] !== 0 || wasComboBurst)) {
    const defHid = ctx.defaultCode.get(s) ?? 0;
    for (let l = 0; l < 4; l++) {
      await ctx.sendRaw(ctx.core.setKeyMatrix(profile, s, l, l === 3, 0, 0, l === 0 ? defHid : 0, 0, 0));
    }
    await sleep(ctx.flashCommitMs);
    await ctx.sendRaw(ctx.core.setMagneticU8(SUBOP.keyMode, s, ctx.core.withRt(MAG_MODE.normal, rt), true));
    ctx.markComboBurst(profile, s, false);
    await sleep(ctx.flashCommitMs);
  } else if (wasComboBurst) {
    ctx.markComboBurst(profile, s, false);
  }
}

export async function clearAdvancedKey(ctx: EpomakerContext, keyId: string) {
  await ctx.serialize(() => clearAdvancedKeyRaw(ctx, keyId));
}

/** Advanced keys store a single 8-bit HID usage per action (letters, numbers, F-keys, modifiers...).
 *  Media, mouse, Fn, macro and modifier-combo codes are wider; truncating them would bind another key. */
function plainKey(code: number, what: string, allowEmpty = false): number {
  if (allowEmpty && !code) return 0;
  if (Number.isInteger(code) && code > 0 && code <= 0xff) return code;
  if (!code) throw new Error(`${what} needs a key`);
  throw new Error(`${what}: only plain keys work in advanced keys on this keyboard (not media, mouse, Fn, macro or modifier-combo keys)`);
}

/** Check an advanced-key request completely before anything on the keyboard is cleared. */
function validateAdvancedKey(item: AdvancedKey) {
  switch (item.type) {
    case "mod_tap":
      plainKey(item.hold, "Mod-tap hold");
      plainKey(item.tap, "Mod-tap tap");
      requireFinite(item.holdMs, "Mod-tap hold time");
      return;
    case "toggle":
      plainKey(item.code, "Toggle");
      requireFinite(item.holdMs, "Toggle hold time");
      return;
    case "dks": {
      const codes = [0, 1, 2, 3].map((i) => plainKey(item.codes[i] ?? 0, `Dynamic keystroke action ${i + 1}`, true));
      if (!codes.some(Boolean)) throw new Error("Dynamic keystroke needs at least one action");
      requireFinite(item.depth, "Dynamic keystroke depth");
      return;
    }
    case "socd": return;
    case "combo_burst": {
      const codes = item.codes.filter((c) => c !== 0);
      if (codes.length < 2 || codes.length > 3) throw new Error("Combo burst needs 2 or 3 keys");
      codes.forEach((c, i) => plainKey(c, `Combo burst key ${i + 1}`));
      return;
    }
    default:
      throw new Error(`advanced key type "${item.type}" is not supported on Epomaker G84 HE`);
  }
}

export async function setAdvancedKey(ctx: EpomakerContext, item: AdvancedKey) {
  const slot = ctx.slotOf(item.key);
  const otherSlot = "other" in item ? ctx.slotOf(item.other) : null;
  if (otherSlot != null && otherSlot === slot) throw new Error("SOCD pair requires two distinct keys");
  validateAdvancedKey(item);

  await ctx.serialize(async () => {
    await clearAdvancedKeyRaw(ctx, item.key);
    if ("other" in item) await clearAdvancedKeyRaw(ctx, item.other);

    const modeRaw = await ctx.readMagneticBulkRaw(SUBOP.keyMode);
    const rt = ctx.core.modeRt(modeRaw[slot] ?? 0);
    const profile = ctx.core.decodeProfile(await ctx.queryRaw(ctx.core.getProfile()));

    switch (item.type) {
      case "mod_tap": {
        const holdHid = item.hold;
        const tapHid = item.tap;
        const holdUnits = clamp(Math.round(clamp(item.holdMs, 10, 2550) / 10), 1, 255);
        await ctx.sendRaw(ctx.core.setKeyMatrix(profile, slot, 0, false, 0, holdHid, 0, 0, 0));
        await ctx.sendRaw(ctx.core.setKeyMatrix(profile, slot, 1, true, 0, tapHid, 0, 0, 0));
        await sleep(ctx.flashCommitMs);
        await ctx.sendRaw(ctx.core.setMagneticU8(SUBOP.mtHoldTime, slot, holdUnits, false));
        await ctx.sendRaw(ctx.core.setMagneticU8(SUBOP.keyMode, slot, ctx.core.withRt(MAG_MODE.mt, rt), true));
        await sleep(ctx.flashCommitMs);
        break;
      }
      case "toggle": {
        const hid = item.code;
        const modeVal = item.holdMs > 0 ? MAG_MODE.tglHold : MAG_MODE.tglTap;
        await ctx.sendRaw(ctx.core.setKeyMatrix(profile, slot, 0, true, 0, hid, 0, 0, 0));
        await sleep(ctx.flashCommitMs);
        await ctx.sendRaw(ctx.core.setMagneticU8(SUBOP.keyMode, slot, ctx.core.withRt(modeVal, rt), true));
        await sleep(ctx.flashCommitMs);
        break;
      }
      case "dks": {
        const depthRaw = Math.round(clamp(item.depth, MIN_DKS_MM, MAX_DKS_MM) * STROKE_SCALE);
        const stateBytes = [0, 1, 2, 3].map((i) => (item.masks[i] ?? 0) & 0xff);
        for (let l = 0; l < 4; l++) {
          const hid = item.codes[l] ?? 0;
          await ctx.sendRaw(ctx.core.setKeyMatrix(profile, slot, l, l === 3, 0, hid, 0, 0, 0));
        }
        await sleep(ctx.flashCommitMs);
        await ctx.sendRaw(ctx.core.setMagneticU8(SUBOP.keyMode, slot, ctx.core.withRt(MAG_MODE.dks, rt), false));
        await ctx.sendRaw(ctx.core.setMagneticU16(SUBOP.dksStartTravel, slot, depthRaw, false));
        await ctx.sendRaw(ctx.core.setMagneticBytes(SUBOP.dksTriggerModes, slot, stateBytes, true));
        await sleep(ctx.flashCommitMs);
        break;
      }
      case "socd": {
        const b = otherSlot!;
        const rtB = ctx.core.modeRt(modeRaw[b] ?? 0);
        await ctx.sendRaw(ctx.core.setMagneticU8(SUBOP.keyMode, slot, ctx.core.withRt(MAG_MODE.snap, rt), false));
        await ctx.sendRaw(ctx.core.setMagneticU8(SUBOP.keyMode, b, ctx.core.withRt(MAG_MODE.snap, rtB), false));
        await ctx.sendRaw(ctx.core.setMagneticU8(SUBOP.socdPartner, slot, b, false));
        await ctx.sendRaw(ctx.core.setMagneticU8(SUBOP.socdPartner, b, slot, true));
        await sleep(ctx.flashCommitMs);
        break;
      }
      case "combo_burst": {
        const codes = item.codes.filter((c) => c !== 0);
        await ctx.sendRaw(ctx.core.setKeyMatrix(profile, slot, 0, true, 0, codes[0], codes[1], codes[2] ?? 0, 4));
        ctx.markComboBurst(profile, slot, true);
        await sleep(ctx.flashCommitMs);
        break;
      }
      default:
        throw new Error(`advanced key type "${item.type}" is not supported on Epomaker G84 HE`);
    }
  });
}
