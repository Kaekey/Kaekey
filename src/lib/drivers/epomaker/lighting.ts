// Epomaker RY5088 lighting controller: live 0x0F sync frames, saved 0x07/0x87 key RGB,
// 5-slot 0x0C/0x8C per-key static colors, and 0x08/0x88 light bar / side-strip RGB.

import {
  COMMON_COLORS,
  KEY_LIGHT_MODE,
  SIDE_LIGHT_MODE,
  TOTAL_MATRIX_SLOTS,
  type EpomakerLightSetting,
} from "../../core/epomaker-core.ts";
import type {
  KeyMap,
  LightingInfo,
  LightingSettings,
  Rgb,
  SideLightingInfo,
  SideLightingSettings,
} from "../../types.ts";
import { makeAbortError } from "../base.ts";
import {
  CUSTOM_EFFECT_IDX,
  EPOMAKER_EFFECT_DIRECTIONS,
  EPOMAKER_EFFECT_ENTRIES,
  EPOMAKER_EFFECTS,
  EPOMAKER_SIDE_EFFECT_ENTRIES,
  EPOMAKER_SIDE_EFFECTS,
  EPOMAKER_SLEEP_OPTIONS,
  MODE_TO_EFFECT_IDX,
  SIDE_MODE_TO_IDX,
  SIDE_NEON_IDX,
  clamp,
  requireFinite,
  validOptionForEffect,
} from "./constants.ts";
import type { EpomakerContext } from "./context.ts";

export class EpomakerLightingController {
  private readonly ctx: EpomakerContext;

  private savedLighting: EpomakerLightSetting | null = null;
  private liveFrame = new Map<string, Rgb>();
  private lastEffectIdx = 0;
  private lastBrightness = 4;
  private lastSpeed = 2;
  private lastOption = 0;
  private lastUserPicSlot = 0;
  private lastDazzle = false;
  private lastSideEffectIdx = 3; // Wave
  private lastSideBrightness = 4;
  private lastSideSpeed = 2;
  private lastSideRainbow = true;
  private lastSideColor: Rgb = [255, 0, 0];
  private palette: Rgb[] = COMMON_COLORS.map(([r, g, b]) => [r, g, b]);
  private colorSlot = 0;

  constructor(ctx: EpomakerContext) {
    this.ctx = ctx;
  }

  get hasLiveTakeover(): boolean {
    return this.savedLighting !== null;
  }

  async releaseOnClose(signal: AbortSignal) {
    const saved = this.savedLighting;
    this.savedLighting = null;
    this.liveFrame.clear();
    if (saved) await this.ctx.transport.sendFeature(this.ctx.core.setKeyLight(saved), signal);
  }

  // ---- live RGB (0x0F SYNC_COLOR) ------------------------------------------

  async rgbLiveSet(colors: KeyMap<Rgb>) {
    await this.ctx.serialize(async () => {
      if (!this.savedLighting) {
        const current = this.ctx.core.decodeKeyLight(await this.ctx.queryRaw(this.ctx.core.getKeyLight()));
        const restoreTarget: EpomakerLightSetting = current.mode === KEY_LIGHT_MODE.screenColor
          ? {
              mode: EPOMAKER_EFFECT_ENTRIES[this.lastEffectIdx][0],
              brightness: Math.max(1, current.brightness || this.lastBrightness),
              speed: this.lastSpeed,
              rgb: [...this.palette[this.colorSlot]] as Rgb,
              dazzle: this.lastDazzle,
              option: this.lastOption,
            }
          : current;
        this.savedLighting = restoreTarget;
        try {
          await this.ctx.sendRaw(this.ctx.core.setKeyLight({
            mode: KEY_LIGHT_MODE.screenColor,
            brightness: Math.max(1, current.brightness || this.lastBrightness),
            speed: 0,
            rgb: [0, 0, 0],
            dazzle: false,
            option: 0,
          }));
          await this.ctx.session.delay(this.ctx.vendorSleepMs);
        } catch (e) {
          if (!this.ctx.session.signal.aborted) this.savedLighting = null;
          throw e;
        }
      }
      for (const [id, rgb] of Object.entries(colors)) {
        if (this.ctx.sync.has(id)) this.liveFrame.set(id, [rgb[0] & 0xff, rgb[1] & 0xff, rgb[2] & 0xff]);
      }
      const buf = new Uint8Array(TOTAL_MATRIX_SLOTS * 3);
      for (const [id, [r, g, b]] of this.liveFrame) {
        for (const idx of this.ctx.sync.get(id)!) {
          buf[idx * 3] = r; buf[idx * 3 + 1] = g; buf[idx * 3 + 2] = b;
        }
      }
      for (const pkt of this.ctx.core.syncColorPackets(buf)) {
        await this.ctx.sendRaw(pkt, this.ctx.livePacketDelayMs);
      }
    });
  }

  async rgbLiveRelease() {
    await this.ctx.serialize(async () => {
      if (!this.savedLighting) return;
      const saved = this.savedLighting;
      await this.ctx.sendRaw(this.ctx.core.setKeyLight(saved));
      await this.ctx.session.delay(this.ctx.vendorSleepMs);
      this.savedLighting = null;
      this.liveFrame.clear();
    });
  }

  // ---- saved main-key lighting (0x07 / 0x87) -------------------------------

  private encodeUiLighting(current: EpomakerLightSetting, sleepMinutes: number): LightingSettings {
    const [r, g, b] = current.rgb;
    const isOff = current.mode === KEY_LIGHT_MODE.off;
    const isRealEffect = !isOff
      && current.mode !== KEY_LIGHT_MODE.userPicture
      && current.mode !== KEY_LIGHT_MODE.screenColor;
    if (!current.dazzle && isRealEffect) {
      const idx = this.palette.findIndex(([pr, pg, pb]) => pr === r && pg === g && pb === b);
      if (idx >= 0) this.colorSlot = idx;
      else this.palette[this.colorSlot] = [r, g, b];
    }
    const effectIdx = MODE_TO_EFFECT_IDX.get(current.mode) ?? this.lastEffectIdx;
    if (MODE_TO_EFFECT_IDX.has(current.mode)) this.lastEffectIdx = effectIdx;
    if (!isOff && current.brightness > 0) this.lastBrightness = current.brightness;
    if (isRealEffect) {
      this.lastSpeed = current.speed;
      this.lastOption = current.option;
      this.lastDazzle = current.dazzle;
    }

    const dazzle = isOff ? this.lastDazzle : current.dazzle;
    if (current.mode === KEY_LIGHT_MODE.userPicture) {
      this.lastUserPicSlot = clamp(current.option, 0, 4);
    }
    const opt = effectIdx === CUSTOM_EFFECT_IDX
      ? this.lastUserPicSlot
      : validOptionForEffect(effectIdx, isOff ? this.lastOption : current.option);

    return {
      on: !isOff,
      effect: effectIdx,
      brightness: isOff ? this.lastBrightness : current.brightness,
      speed: isOff ? this.lastSpeed : current.speed,
      direction: opt === 1,
      option: opt,
      sleepMinutes,
      staticColor: dazzle ? 7 : this.colorSlot,
      effectColor: dazzle ? 0 : this.colorSlot + 1,
      colors: this.palette.map(([cr, cg, cb]) => [cr, cg, cb] as Rgb),
      superResponse: false,
    };
  }

  async getLighting(signal?: AbortSignal): Promise<LightingInfo> {
    return this.ctx.serialize(async () => {
      const current = this.savedLighting ?? this.ctx.core.decodeKeyLight(await this.ctx.queryRaw(this.ctx.core.getKeyLight(), signal));
      const slp = this.ctx.core.decodeSleepTime(await this.ctx.queryRaw(this.ctx.core.getSleepTime(), signal));
      const sleepMin = Math.round(slp.rf24SleepS / 60);
      const sleepOptions = EPOMAKER_SLEEP_OPTIONS.includes(sleepMin)
        ? [...EPOMAKER_SLEEP_OPTIONS]
        : [...EPOMAKER_SLEEP_OPTIONS, sleepMin].sort((a, b) => a - b);
      return {
        settings: this.encodeUiLighting(current, sleepMin),
        effects: EPOMAKER_EFFECTS,
        staticEffect: 0,
        customEffect: CUSTOM_EFFECT_IDX,
        customSlots: 5,
        maxBrightness: 4,
        maxSpeed: 4,
        sleepOptions,
        effectDirections: EPOMAKER_EFFECT_DIRECTIONS,
      };
    }, signal);
  }

  async setLighting(change: Partial<LightingSettings>) {
    if (change.effect != null) requireFinite(change.effect, "effect");
    if (change.brightness != null) requireFinite(change.brightness, "brightness");
    if (change.speed != null) requireFinite(change.speed, "speed");
    if (change.option != null) requireFinite(change.option, "option");
    if (change.sleepMinutes != null) requireFinite(change.sleepMinutes, "sleepMinutes");
    if (change.staticColor != null) requireFinite(change.staticColor, "staticColor");
    if (change.effectColor != null) requireFinite(change.effectColor, "effectColor");
    if (change.colors) {
      for (const [r, g, b] of change.colors) {
        requireFinite(r, "colour red");
        requireFinite(g, "colour green");
        requireFinite(b, "colour blue");
      }
    }

    await this.ctx.serialize(async () => {
      const current = this.savedLighting ?? this.ctx.core.decodeKeyLight(await this.ctx.queryRaw(this.ctx.core.getKeyLight()));
      const slp = this.ctx.core.decodeSleepTime(await this.ctx.queryRaw(this.ctx.core.getSleepTime()));
      const base = this.encodeUiLighting(current, Math.round(slp.rf24SleepS / 60));
      const s = { ...base, ...change };

      if (!Number.isInteger(s.effect) || s.effect < 0 || s.effect >= EPOMAKER_EFFECT_ENTRIES.length
          || !Number.isFinite(s.brightness) || s.brightness < 0 || s.brightness > 4
          || !Number.isFinite(s.speed) || s.speed < 0 || s.speed > 4) {
        throw new Error("effect, brightness or speed out of range");
      }

      if (change.colors) {
        for (let i = 0; i < Math.min(7, s.colors.length); i++) {
          const [r, g, b] = s.colors[i];
          this.palette[i] = [clamp(Math.round(r), 0, 255), clamp(Math.round(g), 0, 255), clamp(Math.round(b), 0, 255)];
        }
      }

      if (change.brightness != null && change.brightness > 0) this.lastBrightness = change.brightness;

      const rawOpt = change.option != null
        ? clamp(Math.round(change.option), 0, 15)
        : (change.direction != null ? (change.direction ? 1 : 0) : (s.option ?? 0));
      const targetMode = s.on ? EPOMAKER_EFFECT_ENTRIES[s.effect][0] : KEY_LIGHT_MODE.off;
      let effOption: number;
      if (targetMode === KEY_LIGHT_MODE.userPicture) {
        const picSlot = change.option != null ? clamp(Math.round(change.option), 0, 4) : this.lastUserPicSlot;
        this.lastUserPicSlot = picSlot;
        effOption = picSlot;
      } else {
        effOption = validOptionForEffect(s.effect, rawOpt);
      }

      let dazzle: boolean;
      if (EPOMAKER_EFFECT_ENTRIES[s.effect][0] === KEY_LIGHT_MODE.alwaysOn) {
        dazzle = s.staticColor === 7;
        if (!dazzle && s.staticColor >= 0 && s.staticColor < 7) this.colorSlot = s.staticColor;
      } else {
        dazzle = s.effectColor === 0;
        if (!dazzle && s.effectColor >= 1 && s.effectColor <= 7) this.colorSlot = s.effectColor - 1;
      }

      this.lastEffectIdx = s.effect;
      if (s.brightness > 0) this.lastBrightness = s.brightness;
      this.lastSpeed = s.speed;
      if (targetMode !== KEY_LIGHT_MODE.userPicture) this.lastOption = effOption;
      this.lastDazzle = dazzle;

      // RY5088 gen2 mode 0 (LightOff) freezes the frame unless brightness is also zeroed.
      const effBrightness = !s.on
        ? 0
        : (change.on === true && change.brightness == null && s.brightness === 0
          ? Math.max(1, this.lastBrightness)
          : s.brightness);

      const updated: EpomakerLightSetting = !s.on
        ? {
            mode: KEY_LIGHT_MODE.off,
            brightness: 0,
            speed: 0,
            rgb: [0, 0, 0],
            dazzle: false,
            option: 0,
          }
        : {
            mode: targetMode,
            brightness: effBrightness,
            speed: s.speed,
            rgb: [...this.palette[this.colorSlot]] as Rgb,
            dazzle,
            option: effOption,
          };

      if (this.savedLighting) {
        this.savedLighting = updated;
      } else {
        await this.ctx.sendRaw(this.ctx.core.setKeyLight(updated));
        await this.ctx.session.delay(this.ctx.vendorSleepMs);
      }

      if (change.sleepMinutes != null) {
        const secs = clamp(Math.round(change.sleepMinutes), 0, 18 * 60) * 60;
        if (secs !== slp.rf24SleepS) {
          // Only keep btSleepS in sync if it previously matched rf24SleepS; preserve custom BT sleep timers.
          const btSleepS = slp.btSleepS === slp.rf24SleepS ? secs : slp.btSleepS;
          await this.ctx.sendRaw(this.ctx.core.setSleepTime({ ...slp, rf24SleepS: secs, btSleepS }));
          await this.ctx.session.delay(this.ctx.vendorSleepMs);
        }
      }
    });
  }

  // ---- light bar & side strips (0x08 / 0x88) -------------------------------

  private encodeSideLighting(cur: EpomakerLightSetting): SideLightingSettings {
    const isOff = cur.mode === SIDE_LIGHT_MODE.off;
    const effectIdx = SIDE_MODE_TO_IDX.get(cur.mode) ?? this.lastSideEffectIdx;
    if (SIDE_MODE_TO_IDX.has(cur.mode)) this.lastSideEffectIdx = effectIdx;
    if (cur.brightness > 0) this.lastSideBrightness = cur.brightness;
    if (!isOff || cur.brightness > 0) {
      this.lastSideSpeed = cur.speed;
      if (cur.mode !== SIDE_LIGHT_MODE.neon) this.lastSideRainbow = cur.dazzle;
      if (!cur.dazzle && (cur.rgb[0] || cur.rgb[1] || cur.rgb[2])) {
        this.lastSideColor = [cur.rgb[0], cur.rgb[1], cur.rgb[2]];
      }
    }
    return {
      on: !isOff,
      effect: effectIdx,
      brightness: cur.brightness > 0 ? cur.brightness : this.lastSideBrightness,
      speed: isOff && cur.brightness === 0 ? this.lastSideSpeed : cur.speed,
      rainbow: cur.mode === SIDE_LIGHT_MODE.neon ? true : (isOff && cur.brightness === 0 ? this.lastSideRainbow : cur.dazzle),
      color: isOff && cur.brightness === 0 ? [...this.lastSideColor] as Rgb : [cur.rgb[0], cur.rgb[1], cur.rgb[2]],
    };
  }

  async getSideLighting(signal?: AbortSignal): Promise<SideLightingInfo> {
    return this.ctx.serialize(async () => {
      const cur = this.ctx.core.decodeSideLight(await this.ctx.queryRaw(this.ctx.core.getSideLight(), signal));
      return {
        settings: this.encodeSideLighting(cur),
        effects: EPOMAKER_SIDE_EFFECTS,
        staticEffect: 0,
        alwaysRainbow: [SIDE_NEON_IDX],
        minBrightness: 1,
        maxBrightness: 4,
        maxSpeed: 3,
      };
    }, signal);
  }

  async setSideLighting(change: Partial<SideLightingSettings>) {
    if (change.effect != null) requireFinite(change.effect, "side light effect");
    if (change.brightness != null) requireFinite(change.brightness, "side light brightness");
    if (change.speed != null) requireFinite(change.speed, "side light speed");
    if (change.color != null) {
      requireFinite(change.color[0], "side light red");
      requireFinite(change.color[1], "side light green");
      requireFinite(change.color[2], "side light blue");
    }

    await this.ctx.serialize(async () => {
      const cur = this.ctx.core.decodeSideLight(await this.ctx.queryRaw(this.ctx.core.getSideLight()));
      const base = this.encodeSideLighting(cur);
      const s = { ...base, ...change };

      if (!Number.isInteger(s.effect) || s.effect < 0 || s.effect >= EPOMAKER_SIDE_EFFECT_ENTRIES.length
          || !Number.isFinite(s.brightness) || s.brightness < 0 || s.brightness > 4
          || !Number.isFinite(s.speed) || s.speed < 0 || s.speed > 3) {
        throw new Error("side light effect, brightness or speed out of range");
      }

      const color: Rgb = [
        clamp(Math.round(s.color[0]), 0, 255),
        clamp(Math.round(s.color[1]), 0, 255),
        clamp(Math.round(s.color[2]), 0, 255),
      ];
      // Epomaker Hub keeps brightness in 1..4 (even on mode=0 Off) and preserves speed/flags/rgb;
      // sending brightness=0 on 0x08 latches the central light bar off until Fn+Del is pressed.
      const effBrightness = clamp(s.brightness > 0 ? s.brightness : this.lastSideBrightness, 1, 4);
      this.lastSideEffectIdx = s.effect;
      this.lastSideBrightness = effBrightness;
      this.lastSideSpeed = s.speed;
      if (s.effect !== SIDE_NEON_IDX) this.lastSideRainbow = s.rainbow;
      this.lastSideColor = color;

      const targetMode = s.on ? EPOMAKER_SIDE_EFFECT_ENTRIES[s.effect][0] : SIDE_LIGHT_MODE.off;
      const updated: EpomakerLightSetting = {
        mode: targetMode,
        brightness: effBrightness,
        speed: s.speed,
        rgb: color,
        dazzle: targetMode === SIDE_LIGHT_MODE.neon ? true : s.rainbow,
        option: 0,
      };

      await this.ctx.sendRaw(this.ctx.core.setSideLight(updated));
      await this.ctx.session.delay(this.ctx.vendorSleepMs);
    });
  }

  // ---- per-key static RGB slots (0x0C / 0x8C) ------------------------------

  private async readUserPicRaw(slot = 0, signal?: AbortSignal): Promise<Uint8Array> {
    const flat = new Uint8Array(6 * 64);
    for (let p = 0; p < 6; p++) {
      const reply = await this.ctx.queryRaw(this.ctx.core.getUserPicture(slot, p), signal);
      flat.set(reply.subarray(0, 64), p * 64);
    }
    return flat;
  }

  async getKeyColors(slot?: number, signal?: AbortSignal): Promise<KeyMap<Rgb>> {
    if (signal?.aborted) throw makeAbortError();
    if (slot != null) requireFinite(slot, "RGB slot");
    const targetSlot = clamp(Math.round(slot ?? this.lastUserPicSlot), 0, 4);
    return this.ctx.serialize(async () => {
      const flat = await this.readUserPicRaw(targetSlot, signal);
      const out: KeyMap<Rgb> = {};
      for (const [id, s] of this.ctx.slot) {
        const off = s * 3;
        out[id] = [flat[off] ?? 0, flat[off + 1] ?? 0, flat[off + 2] ?? 0];
      }
      return out;
    }, signal);
  }

  async setKeyColors(colors: KeyMap<Rgb>, slot?: number) {
    if (slot != null) requireFinite(slot, "RGB slot");
    for (const [id, rgb] of Object.entries(colors)) {
      if (!this.ctx.slot.has(id)) continue;
      requireFinite(rgb[0], `${id} red`);
      requireFinite(rgb[1], `${id} green`);
      requireFinite(rgb[2], `${id} blue`);
    }
    const targetSlot = clamp(Math.round(slot ?? this.lastUserPicSlot), 0, 4);
    await this.ctx.serialize(async () => {
      const existing = await this.readUserPicRaw(targetSlot);
      const buf = new Uint8Array(TOTAL_MATRIX_SLOTS * 3);
      buf.set(existing.subarray(0, buf.length));
      for (const [id, [r, g, b]] of Object.entries(colors)) {
        const s = this.ctx.slot.get(id);
        if (s != null) {
          buf[s * 3] = clamp(Math.round(r), 0, 255);
          buf[s * 3 + 1] = clamp(Math.round(g), 0, 255);
          buf[s * 3 + 2] = clamp(Math.round(b), 0, 255);
        }
      }
      for (const pkt of this.ctx.core.setUserPicturePackets(buf, targetSlot)) {
        await this.ctx.sendRaw(pkt);
      }
      await this.ctx.session.delay(this.ctx.vendorSleepMs);
    });
  }
}
