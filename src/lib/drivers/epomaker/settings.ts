// Epomaker RY5088 profiles, Base/Fn keymaps, onboard macros (0x0B/0x8B), and device settings.

import { OS_MODE, POLLING_HZ, PROFILES, SUBOP } from "../../core/epomaker-core.ts";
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
import { clamp, sleep } from "./constants.ts";
import type { EpomakerContext } from "./context.ts";

// ---- profiles --------------------------------------------------------------

export async function getProfiles(ctx: EpomakerContext, signal?: AbortSignal): Promise<ProfileInfo> {
  return ctx.serialize(async () => {
    const active = ctx.core.decodeProfile(await ctx.queryRaw(ctx.core.getProfile(), signal));
    return { active, names: Array.from({ length: PROFILES }, () => "") };
  }, signal);
}

export async function setActiveProfile(ctx: EpomakerContext, index: number) {
  if (!(index >= 0 && index < PROFILES)) throw new Error(`profile must be 0-${PROFILES - 1}`);
  await ctx.serialize(async () => {
    await ctx.sendRaw(ctx.core.setProfile(index));
    await sleep(ctx.vendorSleepMs > 0 ? Math.max(200, ctx.vendorSleepMs) : 0);
  });
}

// ---- remapping (Base 0x0A/0x8A + Fn 0x10/0x90) -----------------------------

export async function getKeymap(ctx: EpomakerContext, layer: number, maxLayers: number, signal?: AbortSignal): Promise<KeyMap<number>> {
  if (!(layer >= 0 && layer < maxLayers)) throw new Error(`layer must be 0-${maxLayers - 1}`);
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
  if (!(layer >= 0 && layer < maxLayers)) throw new Error(`layer must be 0-${maxLayers - 1}`);
  const entries = Object.entries(changes);
  if (!entries.length) return;
  await ctx.serialize(async () => {
    if (layer === 0) {
      const profile = ctx.core.decodeProfile(await ctx.queryRaw(ctx.core.getProfile()));
      for (let i = 0; i < entries.length; i++) {
        const [id, code] = entries[i];
        const s = ctx.slotOf(id);
        ctx.markComboBurst(profile, s, false);
        const isLast = i === entries.length - 1;
        const [b0, b1, b2, b3] = encodeEpomakerSlotBytes(code);
        await ctx.sendRaw(ctx.core.setKeyMatrix(profile, s, 0, isLast, b0, b1, b2, b3, 0));
      }
      await sleep(ctx.vendorSleepMs);
    } else {
      const opts = ctx.core.decodeKbOptions(await ctx.queryRaw(ctx.core.getKbOptions()));
      const sysCode = opts.osMode === OS_MODE.mac ? OS_MODE.mac : OS_MODE.win;
      for (const [id, code] of entries) {
        const [b0, b1, b2, b3] = encodeEpomakerSlotBytes(code);
        await ctx.sendRaw(ctx.core.setFnKeyRaw(sysCode, layer - 1, ctx.slotOf(id), b0, b1, b2, b3));
      }
      await sleep(ctx.vendorSleepMs);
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
  if (!(slot >= 0 && slot < MAX_MACRO_SLOTS)) throw new Error(`macro slot must be 0-${MAX_MACRO_SLOTS - 1}`);
  const { raw } = encodeEpomakerMacro(events, repeat);
  await ctx.serialize(async () => {
    for (const pkt of ctx.core.setMacroPackets(slot, raw)) {
      await ctx.sendRaw(pkt);
    }
    await sleep(ctx.flashCommitMs);
  });
}

export async function clearMacro(ctx: EpomakerContext, slot: number) {
  if (!(slot >= 0 && slot < MAX_MACRO_SLOTS)) throw new Error(`macro slot must be 0-${MAX_MACRO_SLOTS - 1}`);
  await ctx.serialize(async () => {
    for (const pkt of ctx.core.setMacroPackets(slot, new Uint8Array(MACRO_TOTAL_BYTES))) {
      await ctx.sendRaw(pkt);
    }
    await sleep(ctx.flashCommitMs);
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
      await sleep(ctx.vendorSleepMs);
    }
    if (change.autoOs != null) {
      await ctx.sendRaw(ctx.core.setAutoOs(change.autoOs));
      await sleep(ctx.vendorSleepMs);
    }
    if (change.debounce != null) {
      await ctx.sendRaw(ctx.core.setDebounce(clamp(Math.round(change.debounce), 1, 10)));
      await sleep(ctx.vendorSleepMs);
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
      await sleep(ctx.vendorSleepMs);
    }
    if (change.switchType != null) {
      const val = clamp(Math.round(change.switchType), 0, 5);
      const slots = [...ctx.slot.values()];
      for (let i = 0; i < slots.length; i++) {
        await ctx.sendRaw(ctx.core.setMagneticU8(SUBOP.switchType, slots[i], val, i === slots.length - 1));
      }
      await sleep(ctx.flashCommitMs);
    }
    if (change.pollingRate != null) {
      const code = POLLING_HZ.indexOf(change.pollingRate as (typeof POLLING_HZ)[number]);
      if (code < 0) throw new Error(`polling rate must be one of ${POLLING_HZ.join(", ")} Hz`);
      await ctx.sendRaw(ctx.core.setPollingRate(code));
      await sleep(ctx.vendorSleepMs);
      reconnects = true;
    }
  });
  if (reconnects) return { reconnects: true };
}
