// Epomaker RY5088 profiles, Base/Fn keymaps, onboard macros (0x0B/0x8B), and device settings.

import { MAG_MODE, OS_MODE, POLLING_HZ, PROFILES, SUBOP } from "../../core/epomaker-core.ts";
import {
  decodeEpomakerMacro,
  decodeEpomakerSlotBytes,
  encodeEpomakerMacro,
  encodeEpomakerSlotBytes,
  MACRO_TOTAL_BYTES,
  MAX_MACRO_SLOTS,
} from "../../epomaker-macro.ts";
import type {
  DeviceSettings,
  KeyMap,
  MacroEvent,
  MacroInfo,
  MacroSlot,
  ProfileInfo,
} from "../../types.ts";
import { clamp, requireFinite } from "./constants.ts";
import type { EpomakerContext } from "./context.ts";

// ---- profiles --------------------------------------------------------------

export async function getProfiles(ctx: EpomakerContext, signal?: AbortSignal): Promise<ProfileInfo> {
  return ctx.serialize(async () => {
    const active = ctx.core.decodeProfile(await ctx.queryRaw(ctx.core.getProfile(), signal));
    return { active, names: Array.from({ length: PROFILES }, () => "") };
  }, signal);
}

export async function setActiveProfile(ctx: EpomakerContext, index: number) {
  requireFinite(index, "profile");
  if (!Number.isInteger(index) || index < 0 || index >= PROFILES) throw new Error(`profile must be 0-${PROFILES - 1}`);
  await ctx.serialize(async () => {
    await ctx.sendRaw(ctx.core.setProfile(index));
    await ctx.session.delay(ctx.vendorSleepMs > 0 ? Math.max(200, ctx.vendorSleepMs) : 0);
  });
}

// ---- remapping (Base 0x0A/0x8A + Fn 0x10/0x90) -----------------------------

export async function getKeymap(ctx: EpomakerContext, layer: number, maxLayers: number, signal?: AbortSignal): Promise<KeyMap<number>> {
  if (!Number.isInteger(layer) || layer < 0 || layer >= maxLayers) throw new Error(`layer must be 0-${maxLayers - 1}`);
  return ctx.serialize(async () => {
    let flat: Uint8Array;
    if (layer === 0) {
      const profile = ctx.core.decodeProfile(await ctx.queryRaw(ctx.core.getProfile(), signal));
      flat = await ctx.readMatrixPagesRaw(profile, 0, signal);
    } else {
      const opts = ctx.core.decodeKbOptions(await ctx.queryRaw(ctx.core.getKbOptions(), signal));
      const sysCode = opts.osMode === OS_MODE.mac ? OS_MODE.mac : OS_MODE.win;
      flat = await ctx.readFnPagesRaw(sysCode, layer - 1, signal);
    }
    const out: KeyMap<number> = {};
    for (const [id, s] of ctx.slot) {
      const off = s * 4;
      out[id] = decodeEpomakerSlotBytes(flat[off], flat[off + 1], flat[off + 2], flat[off + 3]);
    }
    return out;
  }, signal);
}

export async function setKeymap(ctx: EpomakerContext, layer: number, maxLayers: number, changes: KeyMap<number>) {
  if (!Number.isInteger(layer) || layer < 0 || layer >= maxLayers) throw new Error(`layer must be 0-${maxLayers - 1}`);
  const entries = Object.entries(changes);
  if (!entries.length) return;
  // Validate all key IDs & codes up front so an invalid entry never causes a partial HID write.
  const resolved = entries.map(([id, code]) => {
    requireFinite(code, `keycode for ${id}`);
    return [ctx.slotOf(id), Math.trunc(code)] as const;
  });

  await ctx.serialize(async () => {
    if (layer === 0) {
      const profile = ctx.core.decodeProfile(await ctx.queryRaw(ctx.core.getProfile()));
      const modeRaw = await ctx.readMagneticBulkRaw(SUBOP.keyMode);
      const staleAdvSlots: { slot: number; rt: boolean }[] = [];
      for (let i = 0; i < resolved.length; i++) {
        const [s, code] = resolved[i];
        const isLast = i === resolved.length - 1;
        const [b0, b1, b2, b3] = encodeEpomakerSlotBytes(code);
        await ctx.sendRaw(ctx.core.setKeyMatrix(profile, s, 0, isLast, b0, b1, b2, b3, 0));
        ctx.markComboBurst(profile, s, false);
        const curMode = modeRaw[s] ?? 0;
        const adv = ctx.core.modeAdv(curMode);
        if (adv === MAG_MODE.mt || adv === MAG_MODE.tglHold || adv === MAG_MODE.tglTap || adv === MAG_MODE.dks) {
          staleAdvSlots.push({ slot: s, rt: ctx.core.modeRt(curMode) });
        }
      }
      await ctx.session.delay(ctx.vendorSleepMs);
      // Clear stale MT/TGL/DKS keyMode on remapped keys so firmware doesn't misinterpret the new layer-0 bytes.
      if (staleAdvSlots.length) {
        for (let i = 0; i < staleAdvSlots.length; i++) {
          const { slot: s, rt } = staleAdvSlots[i];
          await ctx.sendRaw(ctx.core.setMagneticU8(SUBOP.keyMode, s, ctx.core.withRt(MAG_MODE.normal, rt), i === staleAdvSlots.length - 1));
        }
        await ctx.session.delay(ctx.flashCommitMs);
      }
    } else {
      const opts = ctx.core.decodeKbOptions(await ctx.queryRaw(ctx.core.getKbOptions()));
      const sysCode = opts.osMode === OS_MODE.mac ? OS_MODE.mac : OS_MODE.win;
      for (const [s, code] of resolved) {
        const [b0, b1, b2, b3] = encodeEpomakerSlotBytes(code);
        await ctx.sendRaw(ctx.core.setFnKeyRaw(sysCode, layer - 1, s, b0, b1, b2, b3));
      }
      await ctx.session.delay(ctx.vendorSleepMs);
    }
  });
}

// ---- onboard macros (0x0B / 0x8B paired-256) -------------------------------

export async function getMacros(ctx: EpomakerContext, signal?: AbortSignal): Promise<MacroInfo> {
  return ctx.serialize(async () => {
    const slots: MacroSlot[] = [];
    for (let s = 0; s < MAX_MACRO_SLOTS; s++) {
      const raw = new Uint8Array(MACRO_TOTAL_BYTES);
      for (let p = 0; p < 4; p++) {
        const reply = await ctx.queryRaw(ctx.core.getMacroPaired256(s, p), signal);
        raw.set(reply.subarray(0, 64), p * 64);
      }
      slots.push(decodeEpomakerMacro(s, raw));
    }
    return { count: MAX_MACRO_SLOTS, maxBytes: MACRO_TOTAL_BYTES, slots };
  }, signal);
}

export async function setMacro(ctx: EpomakerContext, slot: number, events: MacroEvent[], repeat = 1) {
  if (!Number.isInteger(slot) || slot < 0 || slot >= MAX_MACRO_SLOTS) throw new Error(`macro slot must be 0-${MAX_MACRO_SLOTS - 1}`);
  const { raw } = encodeEpomakerMacro(events, repeat);
  await ctx.serialize(async () => {
    for (const pkt of ctx.core.setMacroPackets(slot, raw)) {
      await ctx.sendRaw(pkt);
    }
    await ctx.session.delay(ctx.flashCommitMs);
  });
}

export async function clearMacro(ctx: EpomakerContext, slot: number) {
  if (!Number.isInteger(slot) || slot < 0 || slot >= MAX_MACRO_SLOTS) throw new Error(`macro slot must be 0-${MAX_MACRO_SLOTS - 1}`);
  await ctx.serialize(async () => {
    for (const pkt of ctx.core.setMacroPackets(slot, new Uint8Array(MACRO_TOTAL_BYTES))) {
      await ctx.sendRaw(pkt);
    }
    await ctx.session.delay(ctx.flashCommitMs);
  });
}

// ---- device settings -------------------------------------------------------

export async function getDeviceSettings(ctx: EpomakerContext, signal?: AbortSignal): Promise<DeviceSettings> {
  return ctx.serialize(async () => {
    const opts = ctx.core.decodeKbOptions(await ctx.queryRaw(ctx.core.getKbOptions(), signal));
    const rate = ctx.core.decodePollingRate(await ctx.queryRaw(ctx.core.getPollingRate(), signal));
    const debounce = ctx.core.decodeDebounce(await ctx.queryRaw(ctx.core.getDebounce(), signal));
    const slp = ctx.core.decodeSleepTime(await ctx.queryRaw(ctx.core.getSleepTime(), signal));
    const autoOs = ctx.core.decodeAutoOs(await ctx.queryRaw(ctx.core.getAutoOs(), signal));
    const sw = await ctx.readMagneticBulkRaw(SUBOP.switchType, signal);
    const firstSlot = ctx.slot.values().next().value ?? 0;
    const switchType = clamp(sw[firstSlot] ?? 0, 0, 5);
    return {
      pollingRate: rate ?? undefined,
      pollingRates: [...POLLING_HZ],
      osMode: opts.osMode === OS_MODE.mac ? "mac" : "win",
      ...(autoOs != null ? { autoOs } : {}),
      fnIndex: clamp(opts.fnIndex, 0, 2),
      debounce: clamp(debounce || 1, 1, 10),
      antiGhosting: opts.antiGhosting,
      rtStability: clamp(opts.rtStability, 0, 3),
      wasdSwap: opts.wasdSwap,
      switchType,
      sleepTimers: {
        btSleepMin: Math.round(slp.btSleepS / 60),
        rf24SleepMin: Math.round(slp.rf24SleepS / 60),
        btDeepSleepMin: Math.round(slp.btDeepSleepS / 60),
        rf24DeepSleepMin: Math.round(slp.rf24DeepSleepS / 60),
      },
    };
  }, signal);
}

export async function setDeviceSettings(ctx: EpomakerContext, change: DeviceSettings) {
  // Validate all fields up front before writing anything to flash.
  if (change.fnIndex != null) requireFinite(change.fnIndex, "fnIndex");
  if (change.rtStability != null) requireFinite(change.rtStability, "rtStability");
  if (change.debounce != null) requireFinite(change.debounce, "debounce");
  if (change.switchType != null) requireFinite(change.switchType, "switchType");
  if (change.sleepTimers != null) {
    const t = change.sleepTimers;
    if (t.btSleepMin != null) requireFinite(t.btSleepMin, "btSleepMin");
    if (t.rf24SleepMin != null) requireFinite(t.rf24SleepMin, "rf24SleepMin");
    if (t.btDeepSleepMin != null) requireFinite(t.btDeepSleepMin, "btDeepSleepMin");
    if (t.rf24DeepSleepMin != null) requireFinite(t.rf24DeepSleepMin, "rf24DeepSleepMin");
  }
  let pollingCode: number | null = null;
  if (change.pollingRate != null) {
    requireFinite(change.pollingRate, "pollingRate");
    pollingCode = POLLING_HZ.indexOf(change.pollingRate as (typeof POLLING_HZ)[number]);
    if (pollingCode < 0) throw new Error(`polling rate must be one of ${POLLING_HZ.join(", ")} Hz`);
  }

  let reconnects = false;
  await ctx.serialize(async () => {
    if (change.osMode != null || change.fnIndex != null || change.antiGhosting != null || change.rtStability != null || change.wasdSwap != null) {
      const cur = ctx.core.decodeKbOptions(await ctx.queryRaw(ctx.core.getKbOptions()));
      const next = {
        ...cur,
        osMode: change.osMode ? (change.osMode === "mac" ? OS_MODE.mac : OS_MODE.win) : cur.osMode,
        fnIndex: change.fnIndex != null ? clamp(Math.round(change.fnIndex), 0, 2) : cur.fnIndex,
        antiGhosting: change.antiGhosting != null ? change.antiGhosting : cur.antiGhosting,
        rtStability: change.rtStability != null ? clamp(Math.round(change.rtStability), 0, 3) : cur.rtStability,
        wasdSwap: change.wasdSwap != null ? change.wasdSwap : cur.wasdSwap,
      };
      await ctx.sendRaw(ctx.core.setKbOptions(next));
      await ctx.session.delay(ctx.vendorSleepMs);
    }
    if (change.autoOs != null) {
      await ctx.sendRaw(ctx.core.setAutoOs(change.autoOs));
      await ctx.session.delay(ctx.vendorSleepMs);
    }
    if (change.debounce != null) {
      await ctx.sendRaw(ctx.core.setDebounce(clamp(Math.round(change.debounce), 1, 10)));
      await ctx.session.delay(ctx.vendorSleepMs);
    }
    if (change.sleepTimers != null) {
      const cur = ctx.core.decodeSleepTime(await ctx.queryRaw(ctx.core.getSleepTime()));
      const t = change.sleepTimers;
      const toSec = (min: number | undefined, fallback: number) =>
        min == null ? fallback : clamp(Math.round(min), 0, 18 * 60) * 60;
      await ctx.sendRaw(ctx.core.setSleepTime({
        btSleepS: toSec(t.btSleepMin, cur.btSleepS),
        rf24SleepS: toSec(t.rf24SleepMin, cur.rf24SleepS),
        btDeepSleepS: toSec(t.btDeepSleepMin, cur.btDeepSleepS),
        rf24DeepSleepS: toSec(t.rf24DeepSleepMin, cur.rf24DeepSleepS),
      }));
      await ctx.session.delay(ctx.vendorSleepMs);
    }
    if (change.switchType != null) {
      const val = clamp(Math.round(change.switchType), 0, 5);
      const slots = [...ctx.slot.values()];
      ctx.switchStagingSynced = false;
      for (let i = 0; i < slots.length; i++) {
        await ctx.sendRaw(ctx.core.setMagneticU8(SUBOP.switchType, slots[i], val, i === slots.length - 1));
      }
      ctx.switchStagingSynced = true;
      await ctx.session.delay(ctx.flashCommitMs > 0 ? Math.max(ctx.flashCommitMs, 350) : 0);
    }
    if (pollingCode != null) {
      await ctx.sendRaw(ctx.core.setPollingRate(pollingCode));
      await ctx.session.delay(ctx.vendorSleepMs);
      reconnects = true;
    }
  });
  if (reconnects) return { reconnects: true };
}
