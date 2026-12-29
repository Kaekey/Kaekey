// AULA HE lighting controller: live 0x17 per-key colours (RAM only), saved 0x18 main lighting,
// and saved 0x2A per-key colours shown by the custom effect.

import { LIGHT, validateAulaPalette, type LightingStruct } from "../../core/aula-core.ts";
import type { KeyMap, LightingInfo, LightingSettings, Rgb } from "../../types.ts";
import { makeAbortError } from "../base.ts";
import {
  AULA_EFFECT_DIRECTIONS,
  AULA_EFFECTS,
  AULA_SLEEP_OPTIONS,
  BATCH,
  LIGHTING_RETRY_MS,
  MAX_BRIGHTNESS,
  MAX_SPEED,
  chunks,
} from "./constants.ts";
import type { AulaContext } from "./context.ts";

export function validateLightingChange(
  change: Partial<LightingSettings>,
  fail: (field: keyof LightingSettings, message: string) => never = (field, message) => {
    throw new Error(`${field}: ${message}`);
  },
) {
  for (const field of ["on", "direction", "superResponse"] as const) {
    if (change[field] !== undefined && typeof change[field] !== "boolean") fail(field, "expected a boolean");
  }
  for (const [field, max] of [
    ["effect", AULA_EFFECTS.length - 1], ["brightness", MAX_BRIGHTNESS], ["speed", MAX_SPEED],
    ["option", 1], ["staticColor", LIGHT.paletteSize], ["effectColor", LIGHT.paletteSize],
  ] as const) {
    const value = change[field];
    if (value !== undefined && (!Number.isInteger(value) || value < 0 || value > max)) {
      fail(field, `expected an integer from 0 to ${max}`);
    }
  }
  if (change.sleepMinutes !== undefined && !AULA_SLEEP_OPTIONS.includes(change.sleepMinutes)) {
    fail("sleepMinutes", "unsupported sleep timer");
  }
  if (change.colors !== undefined) {
    try { validateAulaPalette(change.colors); }
    catch (e) { fail("colors", (e as Error).message); }
  }
}

export class AulaLightingController {
  private readonly ctx: AulaContext;
  /** Lighting payload to put back when live colours stop (null = no live takeover). */
  private savedLighting: Uint8Array | null = null;

  constructor(ctx: AulaContext) {
    this.ctx = ctx;
  }

  /** Only the final write is safe here. Old reports can still arrive after cancellation. */
  async releaseOnClose() {
    const saved = this.savedLighting;
    this.savedLighting = null;
    if (saved) await this.ctx.transport.send(this.ctx.core.prgbWrite(saved).report);
  }

  // ---- live colours ------------------------------------------------------------

  async rgbLiveSet(colors: KeyMap<Rgb>) {
    const { ctx } = this;
    if (!this.savedLighting) {
      // The keyboard's effects repaint live colours; switch to custom mode until release.
      const current = ctx.core.decodePrgb(await ctx.ask(ctx.core.prgbRead()));
      // Close can interrupt the verification read after takeover is already active.
      this.savedLighting = current;
      try {
        await this.writeLighting(ctx.core.prgbTakeover(current));
      } catch (e) {
        if (!ctx.session.signal.aborted) this.savedLighting = null;
        throw e;
      }
    }
    const entries = Object.entries(colors).flatMap(([id, [r, g, b]]) => {
      const p = ctx.pos.get(id);
      return p ? [[ctx.core.matrixIndex(p[0], p[1]), r, g, b] as [number, number, number, number]] : [];
    });
    for (const batch of chunks(entries, BATCH)) await ctx.exchange(ctx.core.rgbLiveSet(batch), { optional: true });
  }

  async rgbLiveRelease() {
    if (!this.savedLighting) return;
    await this.writeLighting(this.savedLighting);
    this.savedLighting = null;
  }

  // ---- saved lighting ----------------------------------------------------------

  async getLighting(signal?: AbortSignal): Promise<LightingInfo> {
    if (signal?.aborted) throw makeAbortError();
    const { ctx } = this;
    const reply = await ctx.ask(ctx.core.prgbRead(), signal);
    // While live colours are shown, report (and edit) the settings that come back afterwards.
    const settings = this.savedLighting
      ? this.toSettings(ctx.core.decodeLighting(this.fakePrgbReply(this.savedLighting)))
      : this.toSettings(ctx.core.decodeLighting(reply));
    return { settings, effects: AULA_EFFECTS, customEffect: LIGHT.customEffect, staticEffect: 0, maxBrightness: MAX_BRIGHTNESS,
      maxSpeed: MAX_SPEED, sleepOptions: AULA_SLEEP_OPTIONS, effectDirections: AULA_EFFECT_DIRECTIONS };
  }

  async setLighting(change: Partial<LightingSettings>) {
    validateLightingChange(change);
    const { ctx } = this;
    const current = this.savedLighting ?? ctx.core.decodePrgb(await ctx.ask(ctx.core.prgbRead()));
    const base = this.toSettings(ctx.core.decodeLighting(this.fakePrgbReply(current)));
    const s = { ...base, ...change };
    // The core packs all seven slots, including those outside a partial palette edit.
    if (change.colors) s.colors = change.colors.concat(base.colors.slice(change.colors.length));
    const direction = change.option != null ? change.option !== 0 : s.direction;
    const payload = ctx.core.lightingMerge(current, {
      bitmap: (s.on ? LIGHT.on : 0) | (direction ? LIGHT.direction : 0) | (s.superResponse ? LIGHT.superResponse : 0),
      brightness: s.brightness, effect: s.effect, speed: s.speed, sleep: s.sleepMinutes, staticColor: s.staticColor,
      effectColor: s.effectColor, colors: s.colors,
    });
    if (this.savedLighting) this.savedLighting = payload; // applied when live colours stop
    else await this.writeLighting(payload);
  }

  // ---- saved per-key colours ---------------------------------------------------

  async getKeyColors(signal?: AbortSignal): Promise<KeyMap<Rgb>> {
    if (signal?.aborted) throw makeAbortError();
    const { ctx } = this;
    const byCode = new Map<number, Rgb>();
    for (const batch of chunks([...ctx.code.values()], BATCH)) {
      if (signal?.aborted) throw makeAbortError();
      const reply = await ctx.ask(ctx.core.keyColors(0, batch.map((c) => [c, 0, 0, 0])), signal);
      for (const [k, r, g, b] of ctx.core.decodeKeyColors(reply)) byCode.set(k, [r, g, b]);
    }
    const out: KeyMap<Rgb> = {};
    for (const [id, c] of ctx.code) out[id] = byCode.get(c) ?? [0, 0, 0];
    return out;
  }

  async setKeyColors(colors: KeyMap<Rgb>) {
    const { ctx } = this;
    const entries = Object.entries(colors).map(([id, [r, g, b]]) => [ctx.codeOf(id), r, g, b] as [number, number, number, number]);
    for (const batch of chunks(entries, BATCH)) await ctx.ask(ctx.core.keyColors(1, batch));
  }

  // ---- helpers -----------------------------------------------------------------

  /** Write lighting settings and confirm by reading them back. The keyboard has been
   *  seen to drop a lighting write now and then, so retry before giving up. */
  private async writeLighting(payload: Uint8Array, tries = 3) {
    const { ctx } = this;
    const same = (a: Uint8Array, b: Uint8Array) => a.length === b.length && a.every((v, i) => i === 0 || v === b[i]);
    for (let i = 0; i < tries; i++) {
      await ctx.exchange(ctx.core.prgbWrite(payload), { optional: true });
      if (same(ctx.core.decodePrgb(await ctx.ask(ctx.core.prgbRead())), payload)) return;
      await ctx.session.delay(LIGHTING_RETRY_MS);
    }
    throw new Error("the keyboard didn't accept the lighting settings");
  }

  private toSettings(l: LightingStruct): LightingSettings {
    const direction = !!(l.bitmap & LIGHT.direction);
    return {
      on: !!(l.bitmap & LIGHT.on), direction, option: direction ? 1 : 0, superResponse: !!(l.bitmap & LIGHT.superResponse),
      effect: l.effect, brightness: l.brightness, speed: l.speed, sleepMinutes: l.sleep, staticColor: l.staticColor,
      effectColor: l.effectColor, colors: l.colors,
    };
  }

  /** A lighting reply carrying `payload`, so saved payloads go through the same decoder. */
  private fakePrgbReply(payload: Uint8Array) {
    const r = new Uint8Array(64);
    r.set([0x5c, payload.length, 0x98, 0]);
    r.set(payload, 4);
    return r;
  }
}
