// Epomaker RY5088 Hall-effect keyboard driver (G84 HE JIS): actuation, rapid trigger,
// live travel, live and saved lighting, onboard profiles, remapping (base + Win/Mac Fn
// layers), advanced keys (Mod-Tap, Toggle, DKS, SOCD), polling rate and OS mode.
//
// Transport-agnostic: protocol bytes come from the WebAssembly core (EpomakerCore) and
// travel over any FeatureReportTransport (WebHID in the browser, mock/hidraw in tests).
// Keyboard definitions give each key a `slot` (0..127 RY5088 column-major matrix index,
// also used by saved 0x0C USERPIC per-key RGB) and an optional `sync` index or index list
// (0..125 row-major 6x21 LED grid index used by live 0x0F SYNC_COLOR frames).

import {
  COMMON_COLORS,
  EpomakerCore,
  KEY_LIGHT_MODE,
  MAG_MODE,
  OS_MODE,
  POLLING_HZ,
  PROFILES,
  SIDE_LIGHT_MODE,
  STROKE_SCALE,
  SUBOP,
  TOTAL_MATRIX_SLOTS,
  type EpomakerLightSetting,
} from "../core/epomaker-core.ts";
import {
  decodeEpomakerMacro,
  decodeEpomakerSlotBytes,
  encodeEpomakerMacro,
  encodeEpomakerSlotBytes,
  MACRO_TOTAL_BYTES,
  MAX_MACRO_SLOTS,
} from "../epomaker-macro.ts";
import type { FeatureReportTransport } from "../transport/types.ts";
import type {
  AdvancedKey,
  AdvancedKeyType,
  DeadzoneChange,
  DeviceSettings,
  EffectDirectionControl,
  KeyboardDefinition,
  KeyMap,
  KeySettings,
  LightingInfo,
  LightingSettings,
  MacroEvent,
  MacroInfo,
  MacroSlot,
  ProfileInfo,
  Rgb,
  SideLightingInfo,
  SideLightingSettings,
  SwitchOption,
} from "../types.ts";
import { Driver, type Feature, type RapidTriggerChange } from "./base.ts";

/** Hardcoded RY5088 firmware switch calibration LUT presets (SUBOP 252, IDs 0..5). */
export const EPOMAKER_SWITCH_TYPES: readonly SwitchOption[] = [
  { id: 0, name: "Outemu (高特 / Stock)", travel: "3.5–4.0 mm", flux: "~100–150 → 580–800+ Gs" },
  { id: 1, name: "Gateron Magnetic Jade (磁玉)", travel: "3.5 ± 0.2 mm", flux: "120±15 → 700–800±80 Gs" },
  { id: 2, name: "Gateron Magnetic Jade Pro (磁玉pro)", travel: "3.5 ± 0.1 mm", flux: "120±8 → 700±30 Gs" },
  { id: 3, name: "Gateron Magnetic Jade Gaming (磁玉gaming)", travel: "3.5 ± 0.1 mm", flux: "120±8 → 700±30 Gs" },
  { id: 4, name: "TTC Uranus (天王 / Tianwang)", travel: "3.5 ± 0.2 mm", flux: "90±15 → 480±70 Gs" },
  { id: 5, name: "TTC Magneto / KOM (万磁王 / WanCiWang)", travel: "3.4–3.5 mm", flux: "90–100±15 → 480–640±60 Gs" },
];

export const EPOMAKER_EFFECT_ENTRIES: readonly [number, string][] = [
  [KEY_LIGHT_MODE.alwaysOn, "Static"],
  [KEY_LIGHT_MODE.breath, "Breath"],
  [KEY_LIGHT_MODE.neon, "Neon"],
  [KEY_LIGHT_MODE.wave, "Wave"],
  [KEY_LIGHT_MODE.ripple, "Ripple"],
  [KEY_LIGHT_MODE.raindrop, "Raindrop"],
  [KEY_LIGHT_MODE.snake, "Snake"],
  [KEY_LIGHT_MODE.pressAction, "Press Action"],
  [KEY_LIGHT_MODE.converge, "Converge"],
  [KEY_LIGHT_MODE.sineWave, "Sine Wave"],
  [KEY_LIGHT_MODE.kaleidoscope, "Kaleidoscope"],
  [KEY_LIGHT_MODE.lineWave, "Line Wave"],
  [KEY_LIGHT_MODE.laser, "Laser"],
  [KEY_LIGHT_MODE.circleWave, "Circle Wave"],
  [KEY_LIGHT_MODE.dazzling, "Dazzling"],
  [KEY_LIGHT_MODE.rainDown, "Rain Down"],
  [KEY_LIGHT_MODE.meteor, "Meteor"],
  [KEY_LIGHT_MODE.pressActionOff, "Press Action Off"],
  [KEY_LIGHT_MODE.train, "Train"],
  [KEY_LIGHT_MODE.fireworks, "Fireworks"],
  [KEY_LIGHT_MODE.musicFollow2, "Music Follow (Bars)"],
  [KEY_LIGHT_MODE.musicFollow3, "Music Follow (Reactive)"],
  [KEY_LIGHT_MODE.userPicture, "Custom (per-key)"],
];

export const EPOMAKER_EFFECTS = EPOMAKER_EFFECT_ENTRIES.map(([, label]) => label);
export const EPOMAKER_SLEEP_OPTIONS = [0, 1, 2, 3, 5, 10, 15, 20, 30, 60];

/** Hardware-supported direction/variant options per saved effect index. */
export const EPOMAKER_EFFECT_DIRECTIONS: Record<number, EffectDirectionControl> = {
  // Wave (mode 4): 0=right (0 deg), 1=left (180 deg), 2=down (90 deg), 3=up (270 deg)
  3: {
    kind: "angle",
    angles: [
      { value: 0, angle: 0, label: "Left → Right" },
      { value: 2, angle: 90, label: "Top → Bottom" },
      { value: 1, angle: 180, label: "Right → Left" },
      { value: 3, angle: 270, label: "Bottom → Top" },
    ],
  },
  // Snake (mode 7)
  6: { kind: "variant", options: [{ value: 0, label: "Z-pattern" }, { value: 1, label: "Spiral" }] },
  // Kaleidoscope (mode 11)
  10: { kind: "variant", options: [{ value: 0, label: "Outward" }, { value: 1, label: "Inward" }] },
  // Line Wave (mode 12)
  11: {
    kind: "angle",
    angles: [
      { value: 0, angle: 0, label: "Left → Right" },
      { value: 1, angle: 180, label: "Right → Left" },
    ],
  },
  // Circle Wave (mode 15)
  13: { kind: "variant", options: [{ value: 0, label: "Counter-clockwise" }, { value: 1, label: "Clockwise" }] },
  // Music Follow 2 (mode 22): 0=upright, 1=separate, 2=intersect
  20: {
    kind: "variant",
    options: [
      { value: 0, label: "Upright" },
      { value: 1, label: "Separate" },
      { value: 2, label: "Intersect" },
    ],
  },
};

export const EPOMAKER_SIDE_EFFECT_ENTRIES: readonly [number, string][] = [
  [SIDE_LIGHT_MODE.alwaysOn, "Static"],
  [SIDE_LIGHT_MODE.breath, "Breath"],
  [SIDE_LIGHT_MODE.neon, "Neon"],
  [SIDE_LIGHT_MODE.wave, "Wave"],
  [SIDE_LIGHT_MODE.snake, "Snake"],
];
export const EPOMAKER_SIDE_EFFECTS = EPOMAKER_SIDE_EFFECT_ENTRIES.map(([, label]) => label);
const SIDE_MODE_TO_IDX = new Map<number, number>(EPOMAKER_SIDE_EFFECT_ENTRIES.map(([m], i) => [m, i]));
const SIDE_NEON_IDX = 2;

export const EPOMAKER_ADVANCED_KEY_TYPES: ReadonlySet<AdvancedKeyType> = new Set<AdvancedKeyType>([
  "mod_tap",
  "toggle",
  "dks",
  "socd",
  "combo_burst",
]);

const MODE_TO_EFFECT_IDX = new Map<number, number>(EPOMAKER_EFFECT_ENTRIES.map(([m], i) => [m, i]));
const CUSTOM_EFFECT_IDX = EPOMAKER_EFFECT_ENTRIES.length - 1;
const MIN_ACTUATION_MM = 0.1;
const MAX_ACTUATION_MM = 3.3;
const MIN_RT_MM = 0.01;
const MAX_RT_MM = 2.0;
const MIN_DEADZONE_MM = 0.0;
const MAX_DEADZONE_MM = 1.0;
const MIN_DKS_MM = 0.5;
const MAX_DKS_MM = 2.5;

const sleep = (ms: number) => (ms > 0 ? new Promise<void>((r) => setTimeout(r, ms)) : Promise.resolve());
const round2 = (v: number) => Math.round(v * 100) / 100;
const clamp = (v: number, lo: number, hi: number) => Math.max(lo, Math.min(hi, v));
const u16le = (buf: Uint8Array, off: number) => (off + 1 < buf.length ? buf[off] | (buf[off + 1] << 8) : 0);
const isLikelyModMask = (m: number) => (m >= 1 && m <= 0x0f) || m === 0x10 || m === 0x20 || m === 0x40 || m === 0x80;

function validOptionForEffect(effectIdx: number, opt: number): number {
  const ctrl = EPOMAKER_EFFECT_DIRECTIONS[effectIdx];
  if (!ctrl) return 0;
  const vals = ctrl.kind === "angle" ? ctrl.angles.map((a) => a.value) : ctrl.options.map((o) => o.value);
  return vals.includes(opt) ? opt : vals[0];
}

export interface EpomakerTiming {
  sendDelayMs?: number;
  readDelayMs?: number;
  vendorSleepMs?: number;
  flashCommitMs?: number;
  livePacketDelayMs?: number;
  connectionLabel?: string;
}

export class EpomakerDriver extends Driver {
  static readonly id = "epomaker";
  static readonly label = "Epomaker";
  readonly capabilities: ReadonlySet<Feature>;
  readonly layers = 4;
  readonly keycodeSet = "epomaker";
  readonly canRenameProfiles = false;
  readonly advancedKeyTypes = EPOMAKER_ADVANCED_KEY_TYPES;
  readonly switchTypes = EPOMAKER_SWITCH_TYPES;

  private readonly core: EpomakerCore;
  private readonly transport: FeatureReportTransport;
  private readonly slot = new Map<string, number>();
  private readonly sync = new Map<string, number[]>();
  private readonly idBySlot = new Map<number, string>();
  private readonly defaultCode = new Map<number, number>();
  private readonly sendDelayMs: number;
  private readonly readDelayMs: number;
  private readonly vendorSleepMs: number;
  private readonly flashCommitMs: number;
  private readonly livePacketDelayMs: number;
  private readonly connectionLabel?: string;

  private queue: Promise<unknown> = Promise.resolve();
  private facts: Record<string, string> = {};
  private savedLighting: EpomakerLightSetting | null = null;
  private liveFrame = new Map<string, Rgb>();
  private comboBurstSlots = new Set<number>();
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

  constructor(
    definition: KeyboardDefinition,
    transport: FeatureReportTransport,
    core: EpomakerCore,
    timing: EpomakerTiming = {},
  ) {
    super(definition);
    this.transport = transport;
    this.core = core;
    this.sendDelayMs = timing.sendDelayMs ?? 10;
    this.readDelayMs = timing.readDelayMs ?? 10;
    this.vendorSleepMs = timing.vendorSleepMs ?? 100;
    this.flashCommitMs = timing.flashCommitMs ?? 250;
    this.livePacketDelayMs = timing.livePacketDelayMs ?? 2;
    this.connectionLabel = timing.connectionLabel;

    const caps: Feature[] = [
      "actuation",
      "rapid_trigger",
      "continuous_rt",
      "deadzones",
      "telemetry",
      "rgb_live",
      "rgb_effects",
      "profiles",
      "remap",
      "advanced_keys",
      "macros",
      "polling_rate",
      "os_mode",
    ];
    if (definition.driverOptions?.sideLight !== false) caps.push("rgb_side");
    this.capabilities = new Set(caps);

    for (const k of definition.layout.flat()) {
      if (typeof k.slot !== "number" || k.slot < 0 || k.slot >= TOTAL_MATRIX_SLOTS) {
        throw new Error(`key "${k.id}" has no valid numeric "slot" (0..127) in ${definition.id}`);
      }
      this.slot.set(k.id, k.slot);
      this.idBySlot.set(k.slot, k.id);
      if (typeof k.code === "number") this.defaultCode.set(k.slot, k.code & 0xff);

      const rawSync = k.sync;
      const syncIndices = rawSync == null
        ? [k.slot]
        : (Array.isArray(rawSync) ? rawSync : [rawSync]);
      if (!syncIndices.length || syncIndices.some((v) => typeof v !== "number" || v < 0 || v >= TOTAL_MATRIX_SLOTS)) {
        throw new Error(`key "${k.id}" has invalid "sync" index in ${definition.id}`);
      }
      this.sync.set(k.id, syncIndices as number[]);
    }
  }

  // ---- serialized feature-report I/O ---------------------------------------

  private serialize<T>(fn: () => Promise<T>): Promise<T> {
    const p = this.queue.then(fn, fn);
    this.queue = p.catch(() => undefined);
    return p;
  }

  private async sendRaw(packet: Uint8Array, delayMs = this.sendDelayMs) {
    if (delayMs > 0) await sleep(delayMs);
    await this.transport.sendFeature(packet);
  }

  private async queryRaw(packet: Uint8Array): Promise<Uint8Array> {
    await this.sendRaw(packet);
    if (this.readDelayMs > 0) await sleep(this.readDelayMs);
    return this.transport.receiveFeature();
  }

  private async readMagneticBulkRaw(subOp: number): Promise<Uint8Array> {
    const pages = this.core.bulkPages(subOp);
    const out = new Uint8Array(pages * 64);
    for (let p = 0; p < pages; p++) {
      const reply = await this.queryRaw(this.core.getMagneticBulk(subOp, p));
      out.set(reply.subarray(0, 64), p * 64);
    }
    return out;
  }

  private slotOf(id: string): number {
    const s = this.slot.get(id);
    if (s == null) throw new Error(`unknown key "${id}"`);
    return s;
  }

  // ---- lifecycle -----------------------------------------------------------

  async open() {
    await this.serialize(async () => {
      const ident = this.core.decodeUsbVersion(await this.queryRaw(this.core.getUsbVersion()));
      const feat = this.core.decodeFeatureList(await this.queryRaw(this.core.getFeatureList()));
      const rfVer = this.core.decodeRfVersion(await this.queryRaw(this.core.getRfVersion()));
      const battery = this.core.decodeBattery(await this.queryRaw(this.core.getBattery()));

      const facts: Record<string, string> = {
        Model: this.definition.name,
        "Device ID": String(ident.deviceId),
        Firmware: `0x${ident.usbVersion.toString(16).toUpperCase().padStart(4, "0")}`,
        Precision: feat.precisionMm,
        Travel: `${this.definition.travel.min}–${this.definition.travel.max} mm`,
      };
      if (this.connectionLabel) facts.Connection = this.connectionLabel;
      if (rfVer != null) facts["RF Firmware"] = `0x${rfVer.toString(16).toUpperCase().padStart(4, "0")}`;
      if (battery != null) facts.Battery = `${battery}%`;
      this.facts = facts;
    });
  }

  async close() {
    try {
      if (this.savedLighting) await this.rgbLiveRelease();
    } finally {
      await this.transport.close();
    }
  }

  info() { return this.facts; }

  // ---- per-key performance -------------------------------------------------

  async getKeySettings(): Promise<KeyMap<KeySettings>> {
    return this.serialize(async () => {
      const act = await this.readMagneticBulkRaw(SUBOP.actuation);
      const rel = await this.readMagneticBulkRaw(SUBOP.release);
      const mode = await this.readMagneticBulkRaw(SUBOP.keyMode);
      const rtp = await this.readMagneticBulkRaw(SUBOP.rtPress);
      const rtr = await this.readMagneticBulkRaw(SUBOP.rtRelease);
      const top = await this.readMagneticBulkRaw(SUBOP.topDeadzone);
      const bot = await this.readMagneticBulkRaw(SUBOP.bottomDeadzone);
      const sw = await this.readMagneticBulkRaw(SUBOP.switchType);
      const out: KeyMap<KeySettings> = {};
      for (const [id, s] of this.slot) {
        const actRaw = u16le(act, s * 2);
        const relRaw = u16le(rel, s * 2);
        const rt = this.core.modeRt(mode[s] ?? 0);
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
    });
  }

  async setActuation(keyIds: string[], mm: number) {
    if (!keyIds.length) return;
    const slots = keyIds.map((id) => this.slotOf(id));
    const raw = Math.round(clamp(mm, MIN_ACTUATION_MM, MAX_ACTUATION_MM) * STROKE_SCALE);
    await this.serialize(async () => {
      for (let i = 0; i < slots.length; i++) {
        const isLast = i === slots.length - 1;
        await this.sendRaw(this.core.setMagneticU16(SUBOP.actuation, slots[i], raw, false));
        await this.sendRaw(this.core.setMagneticU16(SUBOP.release, slots[i], raw, isLast));
      }
      await sleep(this.flashCommitMs);
    });
  }

  async setDeadzones(keyIds: string[], { top, bottom, release }: DeadzoneChange) {
    if (!keyIds.length) return;
    const ops: { subOp: number; u16: boolean; raw: number }[] = [];
    if (top != null) {
      ops.push({ subOp: SUBOP.topDeadzone, u16: false, raw: Math.round(clamp(top, MIN_DEADZONE_MM, MAX_DEADZONE_MM) * STROKE_SCALE) });
    }
    if (bottom != null) {
      ops.push({ subOp: SUBOP.bottomDeadzone, u16: true, raw: Math.round(clamp(bottom, MIN_DEADZONE_MM, MAX_DEADZONE_MM) * STROKE_SCALE) });
    }
    if (release != null) {
      ops.push({ subOp: SUBOP.release, u16: true, raw: Math.round(clamp(release, MIN_ACTUATION_MM, MAX_ACTUATION_MM) * STROKE_SCALE) });
    }
    if (!ops.length) return;
    const slots = keyIds.map((id) => this.slotOf(id));
    await this.serialize(async () => {
      for (let i = 0; i < slots.length; i++) {
        const s = slots[i];
        const isLastKey = i === slots.length - 1;
        for (let j = 0; j < ops.length; j++) {
          const op = ops[j];
          const save = isLastKey && j === ops.length - 1;
          const pkt = op.u16
            ? this.core.setMagneticU16(op.subOp, s, op.raw, save)
            : this.core.setMagneticU8(op.subOp, s, op.raw, save);
          await this.sendRaw(pkt);
        }
      }
      await sleep(this.flashCommitMs);
    });
  }

  async setSwitchType(keyIds: string[], switchId: number) {
    if (!keyIds.length) return;
    const val = clamp(Math.round(switchId), 0, EPOMAKER_SWITCH_TYPES.length - 1);
    const slots = keyIds.map((id) => this.slotOf(id));
    await this.serialize(async () => {
      for (let i = 0; i < slots.length; i++) {
        await this.sendRaw(this.core.setMagneticU8(SUBOP.switchType, slots[i], val, i === slots.length - 1));
      }
      await sleep(this.flashCommitMs);
    });
  }

  async setRapidTrigger(keyIds: string[], { enabled, press, release }: RapidTriggerChange) {
    if (!keyIds.length) return;
    const slots = keyIds.map((id) => this.slotOf(id));
    await this.serialize(async () => {
      // Preserve each key's existing actuation, release travel, RT distances (when omitted)
      // and advanced-key mode bits (e.g. SOCD/DKS/MT/TGL).
      const act = await this.readMagneticBulkRaw(SUBOP.actuation);
      const rel = await this.readMagneticBulkRaw(SUBOP.release);
      const mode = await this.readMagneticBulkRaw(SUBOP.keyMode);
      const rtp = await this.readMagneticBulkRaw(SUBOP.rtPress);
      const rtr = await this.readMagneticBulkRaw(SUBOP.rtRelease);

      for (let i = 0; i < slots.length; i++) {
        const s = slots[i];
        const isLast = i === slots.length - 1;
        const advMode = this.core.modeAdv(mode[s] ?? 0);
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

          await this.sendRaw(this.core.setMagneticU8(SUBOP.keyMode, s, this.core.withRt(advMode, true), false));
          await this.sendRaw(this.core.setMagneticU16(SUBOP.actuation, s, effAct, false));
          await this.sendRaw(this.core.setMagneticU16(SUBOP.rtPress, s, effPress, false));
          await this.sendRaw(this.core.setMagneticU16(SUBOP.rtRelease, s, effRtRel, isLast));
        } else {
          await this.sendRaw(this.core.setMagneticU8(SUBOP.keyMode, s, this.core.withRt(advMode, false), false));
          await this.sendRaw(this.core.setMagneticU16(SUBOP.actuation, s, effAct, false));
          await this.sendRaw(this.core.setMagneticU16(SUBOP.release, s, effRel, isLast));
        }
      }
      await sleep(this.flashCommitMs);
    });
  }

  // ---- live data -----------------------------------------------------------

  async telemetry(): Promise<KeyMap<number>> {
    return this.serialize(async () => {
      const flat = new Uint8Array(4 * 64);
      for (let p = 0; p < 4; p++) {
        const reply = await this.queryRaw(this.core.getMagneticBulk(SUBOP.liveTravel, p));
        flat.set(this.core.decodeLiveTravelPage(reply, p), p * 64);
      }
      const out: KeyMap<number> = {};
      for (const [id, s] of this.slot) out[id] = round2(u16le(flat, s * 2) / STROKE_SCALE);
      return out;
    });
  }

  // ---- live RGB ------------------------------------------------------------

  async rgbLiveSet(colors: KeyMap<Rgb>) {
    await this.serialize(async () => {
      if (!this.savedLighting) {
        const current = this.core.decodeKeyLight(await this.queryRaw(this.core.getKeyLight()));
        await this.sendRaw(this.core.setKeyLight({
          mode: KEY_LIGHT_MODE.screenColor,
          brightness: Math.max(1, current.brightness || this.lastBrightness),
          speed: 0,
          rgb: [0, 0, 0],
          dazzle: false,
          option: 0,
        }));
        await sleep(this.vendorSleepMs);
        this.savedLighting = current;
      }
      for (const [id, rgb] of Object.entries(colors)) {
        if (this.sync.has(id)) this.liveFrame.set(id, [rgb[0] & 0xff, rgb[1] & 0xff, rgb[2] & 0xff]);
      }
      const buf = new Uint8Array(TOTAL_MATRIX_SLOTS * 3);
      for (const [id, [r, g, b]] of this.liveFrame) {
        for (const idx of this.sync.get(id)!) {
          buf[idx * 3] = r; buf[idx * 3 + 1] = g; buf[idx * 3 + 2] = b;
        }
      }
      for (const pkt of this.core.syncColorPackets(buf)) {
        await this.sendRaw(pkt, this.livePacketDelayMs);
      }
    });
  }

  async rgbLiveRelease() {
    await this.serialize(async () => {
      if (!this.savedLighting) return;
      const saved = this.savedLighting;
      await this.sendRaw(this.core.setKeyLight(saved));
      await sleep(this.vendorSleepMs);
      this.savedLighting = null;
      this.liveFrame.clear();
    });
  }

  // ---- saved lighting ------------------------------------------------------

  private encodeViberLighting(current: EpomakerLightSetting, sleepMinutes: number): LightingSettings {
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

  async getLighting(): Promise<LightingInfo> {
    return this.serialize(async () => {
      const current = this.savedLighting ?? this.core.decodeKeyLight(await this.queryRaw(this.core.getKeyLight()));
      const slp = this.core.decodeSleepTime(await this.queryRaw(this.core.getSleepTime()));
      const sleepMin = Math.round(slp.rf24SleepS / 60);
      const sleepOptions = EPOMAKER_SLEEP_OPTIONS.includes(sleepMin)
        ? [...EPOMAKER_SLEEP_OPTIONS]
        : [...EPOMAKER_SLEEP_OPTIONS, sleepMin].sort((a, b) => a - b);
      return {
        settings: this.encodeViberLighting(current, sleepMin),
        effects: EPOMAKER_EFFECTS,
        staticEffect: 0,
        customEffect: CUSTOM_EFFECT_IDX,
        customSlots: 5,
        maxBrightness: 4,
        maxSpeed: 4,
        sleepOptions,
        effectDirections: EPOMAKER_EFFECT_DIRECTIONS,
      };
    });
  }

  async setLighting(change: Partial<LightingSettings>) {
    await this.serialize(async () => {
      const current = this.savedLighting ?? this.core.decodeKeyLight(await this.queryRaw(this.core.getKeyLight()));
      const slp = this.core.decodeSleepTime(await this.queryRaw(this.core.getSleepTime()));
      const base = this.encodeViberLighting(current, Math.round(slp.rf24SleepS / 60));
      const s = { ...base, ...change };

      if (s.effect < 0 || s.effect >= EPOMAKER_EFFECT_ENTRIES.length
          || s.brightness < 0 || s.brightness > 4
          || s.speed < 0 || s.speed > 4) {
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
        await this.sendRaw(this.core.setKeyLight(updated));
        await sleep(this.vendorSleepMs);
      }

      if (change.sleepMinutes != null) {
        const secs = Math.max(0, Math.round(change.sleepMinutes)) * 60;
        await this.sendRaw(this.core.setSleepTime({ ...slp, rf24SleepS: secs, btSleepS: secs }));
        await sleep(this.vendorSleepMs);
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

  async getSideLighting(): Promise<SideLightingInfo> {
    return this.serialize(async () => {
      const cur = this.core.decodeSideLight(await this.queryRaw(this.core.getSideLight()));
      return {
        settings: this.encodeSideLighting(cur),
        effects: EPOMAKER_SIDE_EFFECTS,
        staticEffect: 0,
        alwaysRainbow: [SIDE_NEON_IDX],
        minBrightness: 1,
        maxBrightness: 4,
        maxSpeed: 3,
      };
    });
  }

  async setSideLighting(change: Partial<SideLightingSettings>) {
    await this.serialize(async () => {
      const cur = this.core.decodeSideLight(await this.queryRaw(this.core.getSideLight()));
      const base = this.encodeSideLighting(cur);
      const s = { ...base, ...change };

      if (s.effect < 0 || s.effect >= EPOMAKER_SIDE_EFFECT_ENTRIES.length
          || s.brightness < 0 || s.brightness > 4
          || s.speed < 0 || s.speed > 3) {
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

      await this.sendRaw(this.core.setSideLight(updated));
      await sleep(this.vendorSleepMs);
    });
  }

  private async readUserPicRaw(slot = 0): Promise<Uint8Array> {
    const flat = new Uint8Array(6 * 64);
    for (let p = 0; p < 6; p++) {
      const reply = await this.queryRaw(this.core.getUserPicture(slot, p));
      flat.set(reply.subarray(0, 64), p * 64);
    }
    return flat;
  }

  async getKeyColors(slot?: number): Promise<KeyMap<Rgb>> {
    const targetSlot = clamp(Math.round(slot ?? this.lastUserPicSlot), 0, 4);
    return this.serialize(async () => {
      const flat = await this.readUserPicRaw(targetSlot);
      const out: KeyMap<Rgb> = {};
      for (const [id, s] of this.slot) {
        const off = s * 3;
        out[id] = [flat[off] ?? 0, flat[off + 1] ?? 0, flat[off + 2] ?? 0];
      }
      return out;
    });
  }

  async setKeyColors(colors: KeyMap<Rgb>, slot?: number) {
    const targetSlot = clamp(Math.round(slot ?? this.lastUserPicSlot), 0, 4);
    await this.serialize(async () => {
      const existing = await this.readUserPicRaw(targetSlot);
      const buf = new Uint8Array(TOTAL_MATRIX_SLOTS * 3);
      buf.set(existing.subarray(0, buf.length));
      for (const [id, [r, g, b]] of Object.entries(colors)) {
        const s = this.slot.get(id);
        if (s != null) {
          buf[s * 3] = clamp(Math.round(r), 0, 255);
          buf[s * 3 + 1] = clamp(Math.round(g), 0, 255);
          buf[s * 3 + 2] = clamp(Math.round(b), 0, 255);
        }
      }
      for (const pkt of this.core.setUserPicturePackets(buf, targetSlot)) {
        await this.sendRaw(pkt);
      }
      await sleep(this.vendorSleepMs);
    });
  }

  // ---- profiles ------------------------------------------------------------

  async getProfiles(): Promise<ProfileInfo> {
    return this.serialize(async () => {
      const active = this.core.decodeProfile(await this.queryRaw(this.core.getProfile()));
      return { active, names: Array.from({ length: PROFILES }, () => "") };
    });
  }

  async setActiveProfile(index: number) {
    if (!(index >= 0 && index < PROFILES)) throw new Error(`profile must be 0-${PROFILES - 1}`);
    await this.serialize(async () => {
      await this.sendRaw(this.core.setProfile(index));
      await sleep(this.vendorSleepMs > 0 ? Math.max(200, this.vendorSleepMs) : 0);
    });
  }

  async renameProfile(_index: number, _name: string) {
    throw new Error("Epomaker G84 HE does not store onboard profile names");
  }

  // ---- remapping -----------------------------------------------------------

  private async readMatrixPagesRaw(profile: number, layer: number): Promise<Uint8Array> {
    const flat = new Uint8Array(8 * 64);
    for (let p = 0; p < 8; p++) {
      const reply = await this.queryRaw(this.core.getKeyMatrix(profile, layer, p));
      flat.set(reply.subarray(0, 64), p * 64);
    }
    return flat;
  }

  private async readFnPagesRaw(sysCode: number, fnLayer: number): Promise<Uint8Array> {
    const flat = new Uint8Array(8 * 64);
    for (let p = 0; p < 8; p++) {
      const reply = await this.queryRaw(this.core.getFnMatrix(sysCode, fnLayer, p));
      flat.set(reply.subarray(0, 64), p * 64);
    }
    return flat;
  }

  async getKeymap(layer: number): Promise<KeyMap<number>> {
    if (!(layer >= 0 && layer < this.layers)) throw new Error(`layer must be 0-${this.layers - 1}`);
    return this.serialize(async () => {
      let flat: Uint8Array;
      if (layer === 0) {
        const profile = this.core.decodeProfile(await this.queryRaw(this.core.getProfile()));
        flat = await this.readMatrixPagesRaw(profile, 0);
      } else {
        const opts = this.core.decodeKbOptions(await this.queryRaw(this.core.getKbOptions()));
        const sysCode = opts.osMode === OS_MODE.mac ? OS_MODE.mac : OS_MODE.win;
        flat = await this.readFnPagesRaw(sysCode, layer - 1);
      }
      const out: KeyMap<number> = {};
      for (const [id, s] of this.slot) {
        const off = s * 4;
        out[id] = decodeEpomakerSlotBytes(flat[off], flat[off + 1], flat[off + 2], flat[off + 3]);
      }
      return out;
    });
  }

  async setKeymap(layer: number, changes: KeyMap<number>) {
    if (!(layer >= 0 && layer < this.layers)) throw new Error(`layer must be 0-${this.layers - 1}`);
    const entries = Object.entries(changes);
    if (!entries.length) return;
    await this.serialize(async () => {
      if (layer === 0) {
        const profile = this.core.decodeProfile(await this.queryRaw(this.core.getProfile()));
        for (let i = 0; i < entries.length; i++) {
          const [id, code] = entries[i];
          const s = this.slotOf(id);
          this.comboBurstSlots.delete(s);
          const isLast = i === entries.length - 1;
          const [b0, b1, b2, b3] = encodeEpomakerSlotBytes(code);
          await this.sendRaw(this.core.setKeyMatrix(profile, s, 0, isLast, b0, b1, b2, b3, 0));
        }
        await sleep(this.vendorSleepMs);
      } else {
        const opts = this.core.decodeKbOptions(await this.queryRaw(this.core.getKbOptions()));
        const sysCode = opts.osMode === OS_MODE.mac ? OS_MODE.mac : OS_MODE.win;
        for (const [id, code] of entries) {
          const [b0, b1, b2, b3] = encodeEpomakerSlotBytes(code);
          await this.sendRaw(this.core.setFnKeyRaw(sysCode, layer - 1, this.slotOf(id), b0, b1, b2, b3));
        }
        await sleep(this.vendorSleepMs);
      }
    });
  }

  // ---- advanced keys -------------------------------------------------------

  async getAdvancedKeys(): Promise<AdvancedKey[]> {
    return this.serialize(async () => {
      const profile = this.core.decodeProfile(await this.queryRaw(this.core.getProfile()));
      const layers: Uint8Array[] = [];
      for (let l = 0; l < 4; l++) layers.push(await this.readMatrixPagesRaw(profile, l));
      const modeRaw = await this.readMagneticBulkRaw(SUBOP.keyMode);
      const dksTravel = await this.readMagneticBulkRaw(SUBOP.dksStartTravel);
      const dksStates = await this.readMagneticBulkRaw(SUBOP.dksBulkModes);
      const mtTime = await this.readMagneticBulkRaw(SUBOP.mtHoldTime);
      const socdRaw = await this.readMagneticBulkRaw(SUBOP.socdPartner);

      const layerHid = (l: number, s: number) => {
        const off = s * 4;
        return layers[l][off + 1] !== 0 ? layers[l][off + 1] : layers[l][off + 2];
      };

      const out: AdvancedKey[] = [];
      const seenSocd = new Set<string>();

      for (const [s, keyId] of this.idBySlot) {
        const adv = this.core.modeAdv(modeRaw[s] ?? 0);
        if (adv === MAG_MODE.normal) {
          const off = s * 4;
          const b0 = layers[0][off], b1 = layers[0][off + 1], b2 = layers[0][off + 2], b3 = layers[0][off + 3];
          if (b0 === 0 && b1 !== 0 && b2 !== 0 && (b3 !== 0 || this.comboBurstSlots.has(s) || !isLikelyModMask(b1))) {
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
          const partnerId = this.idBySlot.get(partner);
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
    });
  }

  private async clearAdvancedKeyRaw(keyId: string) {
    const s = this.slotOf(keyId);
    const wasComboBurst = this.comboBurstSlots.delete(s);
    const modeRaw = await this.readMagneticBulkRaw(SUBOP.keyMode);
    const socdRaw = await this.readMagneticBulkRaw(SUBOP.socdPartner);
    const curMode = modeRaw[s] ?? 0;
    const adv = this.core.modeAdv(curMode);
    const rt = this.core.modeRt(curMode);

    if (adv === MAG_MODE.snap) {
      const partner = socdRaw[s] ?? 0;
      if (partner !== s && this.idBySlot.has(partner)) {
        const partnerRt = this.core.modeRt(modeRaw[partner] ?? 0);
        await this.sendRaw(this.core.setMagneticU8(SUBOP.keyMode, s, this.core.withRt(MAG_MODE.normal, rt), false));
        await this.sendRaw(this.core.setMagneticU8(SUBOP.keyMode, partner, this.core.withRt(MAG_MODE.normal, partnerRt), true));
        await sleep(this.flashCommitMs);
        return;
      }
    }

    if (adv !== MAG_MODE.normal) {
      const profile = this.core.decodeProfile(await this.queryRaw(this.core.getProfile()));
      const defHid = this.defaultCode.get(s) ?? 0;
      for (let l = 0; l < 4; l++) {
        await this.sendRaw(this.core.setKeyMatrix(profile, s, l, l === 3, 0, 0, l === 0 ? defHid : 0, 0, 0));
      }
      await sleep(this.flashCommitMs);
      await this.sendRaw(this.core.setMagneticU8(SUBOP.keyMode, s, this.core.withRt(MAG_MODE.normal, rt), true));
      await sleep(this.flashCommitMs);
      return;
    }

    // Check if layer 0 holds a Combo Burst (RYCB) and restore default if so.
    const profile = this.core.decodeProfile(await this.queryRaw(this.core.getProfile()));
    const l0 = await this.readMatrixPagesRaw(profile, 0);
    const off = s * 4;
    if (l0[off] === 0 && l0[off + 1] !== 0 && l0[off + 2] !== 0
        && (l0[off + 3] !== 0 || wasComboBurst || !isLikelyModMask(l0[off + 1]))) {
      const defHid = this.defaultCode.get(s) ?? 0;
      for (let l = 0; l < 4; l++) {
        await this.sendRaw(this.core.setKeyMatrix(profile, s, l, l === 3, 0, 0, l === 0 ? defHid : 0, 0, 0));
      }
      await sleep(this.flashCommitMs);
      await this.sendRaw(this.core.setMagneticU8(SUBOP.keyMode, s, this.core.withRt(MAG_MODE.normal, rt), true));
      await sleep(this.flashCommitMs);
    }
  }

  async clearAdvancedKey(keyId: string) {
    await this.serialize(() => this.clearAdvancedKeyRaw(keyId));
  }

  async setAdvancedKey(item: AdvancedKey) {
    const slot = this.slotOf(item.key);
    const otherSlot = "other" in item ? this.slotOf(item.other) : null;
    if (otherSlot != null && otherSlot === slot) throw new Error("SOCD pair requires two distinct keys");

    await this.serialize(async () => {
      await this.clearAdvancedKeyRaw(item.key);
      if ("other" in item) await this.clearAdvancedKeyRaw(item.other);

      const modeRaw = await this.readMagneticBulkRaw(SUBOP.keyMode);
      const rt = this.core.modeRt(modeRaw[slot] ?? 0);
      const profile = this.core.decodeProfile(await this.queryRaw(this.core.getProfile()));

      switch (item.type) {
        case "mod_tap": {
          const holdHid = item.hold & 0xff;
          const tapHid = item.tap & 0xff;
          if (!holdHid || !tapHid) throw new Error("Mod-tap requires non-zero tap and hold keys");
          const holdUnits = clamp(Math.round(clamp(item.holdMs, 10, 2550) / 10), 1, 255);
          await this.sendRaw(this.core.setKeyMatrix(profile, slot, 0, false, 0, holdHid, 0, 0, 0));
          await this.sendRaw(this.core.setKeyMatrix(profile, slot, 1, true, 0, tapHid, 0, 0, 0));
          await sleep(this.flashCommitMs);
          await this.sendRaw(this.core.setMagneticU8(SUBOP.mtHoldTime, slot, holdUnits, false));
          await this.sendRaw(this.core.setMagneticU8(SUBOP.keyMode, slot, this.core.withRt(MAG_MODE.mt, rt), true));
          await sleep(this.flashCommitMs);
          break;
        }
        case "toggle": {
          const hid = item.code & 0xff;
          if (!hid) throw new Error("Toggle requires a non-zero key");
          const modeVal = item.holdMs > 0 ? MAG_MODE.tglHold : MAG_MODE.tglTap;
          await this.sendRaw(this.core.setKeyMatrix(profile, slot, 0, true, 0, hid, 0, 0, 0));
          await sleep(this.flashCommitMs);
          await this.sendRaw(this.core.setMagneticU8(SUBOP.keyMode, slot, this.core.withRt(modeVal, rt), true));
          await sleep(this.flashCommitMs);
          break;
        }
        case "dks": {
          const depthRaw = Math.round(clamp(item.depth, MIN_DKS_MM, MAX_DKS_MM) * STROKE_SCALE);
          const stateBytes = [0, 1, 2, 3].map((i) => (item.masks[i] ?? 0) & 0xff);
          for (let l = 0; l < 4; l++) {
            const hid = (item.codes[l] ?? 0) & 0xff;
            await this.sendRaw(this.core.setKeyMatrix(profile, slot, l, l === 3, 0, hid, 0, 0, 0));
          }
          await sleep(this.flashCommitMs);
          await this.sendRaw(this.core.setMagneticU8(SUBOP.keyMode, slot, this.core.withRt(MAG_MODE.dks, rt), false));
          await this.sendRaw(this.core.setMagneticU16(SUBOP.dksStartTravel, slot, depthRaw, false));
          await this.sendRaw(this.core.setMagneticBytes(SUBOP.dksTriggerModes, slot, stateBytes, true));
          await sleep(this.flashCommitMs);
          break;
        }
        case "socd": {
          const b = otherSlot!;
          const rtB = this.core.modeRt(modeRaw[b] ?? 0);
          await this.sendRaw(this.core.setMagneticU8(SUBOP.keyMode, slot, this.core.withRt(MAG_MODE.snap, rt), false));
          await this.sendRaw(this.core.setMagneticU8(SUBOP.keyMode, b, this.core.withRt(MAG_MODE.snap, rtB), false));
          await this.sendRaw(this.core.setMagneticU8(SUBOP.socdPartner, slot, b, false));
          await this.sendRaw(this.core.setMagneticU8(SUBOP.socdPartner, b, slot, true));
          await sleep(this.flashCommitMs);
          break;
        }
        case "combo_burst": {
          const codes = item.codes.map((c) => c & 0xff).filter((c) => c > 0).slice(0, 3);
          if (codes.length < 2) throw new Error("Combo burst requires 2 or 3 non-zero keys");
          await this.sendRaw(this.core.setKeyMatrix(profile, slot, 0, true, 0, codes[0], codes[1], codes[2] ?? 0, 4));
          this.comboBurstSlots.add(slot);
          await sleep(this.flashCommitMs);
          break;
        }
        default:
          throw new Error(`advanced key type "${item.type}" is not supported on Epomaker G84 HE`);
      }
    });
  }

  // ---- onboard macros (0x0B / 0x8B paired-256) -----------------------------

  async getMacros(): Promise<MacroInfo> {
    return this.serialize(async () => {
      const slots: MacroSlot[] = [];
      for (let s = 0; s < MAX_MACRO_SLOTS; s++) {
        const raw = new Uint8Array(MACRO_TOTAL_BYTES);
        for (let p = 0; p < 4; p++) {
          const reply = await this.queryRaw(this.core.getMacroPaired256(s, p));
          raw.set(reply.subarray(0, 64), p * 64);
        }
        slots.push(decodeEpomakerMacro(s, raw));
      }
      return { count: MAX_MACRO_SLOTS, maxBytes: MACRO_TOTAL_BYTES, slots };
    });
  }

  async setMacro(slot: number, events: MacroEvent[], repeat = 1) {
    if (!(slot >= 0 && slot < MAX_MACRO_SLOTS)) throw new Error(`macro slot must be 0-${MAX_MACRO_SLOTS - 1}`);
    const { raw } = encodeEpomakerMacro(events, repeat);
    await this.serialize(async () => {
      for (const pkt of this.core.setMacroPackets(slot, raw)) {
        await this.sendRaw(pkt);
      }
      await sleep(this.flashCommitMs);
    });
  }

  async clearMacro(slot: number) {
    if (!(slot >= 0 && slot < MAX_MACRO_SLOTS)) throw new Error(`macro slot must be 0-${MAX_MACRO_SLOTS - 1}`);
    await this.serialize(async () => {
      for (const pkt of this.core.setMacroPackets(slot, new Uint8Array(MACRO_TOTAL_BYTES))) {
        await this.sendRaw(pkt);
      }
      await sleep(this.flashCommitMs);
    });
  }

  // ---- device settings -----------------------------------------------------

  async getDeviceSettings(): Promise<DeviceSettings> {
    return this.serialize(async () => {
      const opts = this.core.decodeKbOptions(await this.queryRaw(this.core.getKbOptions()));
      const rate = this.core.decodePollingRate(await this.queryRaw(this.core.getPollingRate()));
      const debounce = this.core.decodeDebounce(await this.queryRaw(this.core.getDebounce()));
      const slp = this.core.decodeSleepTime(await this.queryRaw(this.core.getSleepTime()));
      const autoOs = this.core.decodeAutoOs(await this.queryRaw(this.core.getAutoOs()));
      const sw = await this.readMagneticBulkRaw(SUBOP.switchType);
      const firstSlot = this.slot.values().next().value ?? 0;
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
    });
  }

  async setDeviceSettings(change: DeviceSettings) {
    let reconnects = false;
    await this.serialize(async () => {
      if (change.osMode != null || change.fnIndex != null || change.antiGhosting != null || change.rtStability != null || change.wasdSwap != null) {
        const cur = this.core.decodeKbOptions(await this.queryRaw(this.core.getKbOptions()));
        const next = {
          ...cur,
          osMode: change.osMode ? (change.osMode === "mac" ? OS_MODE.mac : OS_MODE.win) : cur.osMode,
          fnIndex: change.fnIndex != null ? clamp(Math.round(change.fnIndex), 0, 2) : cur.fnIndex,
          antiGhosting: change.antiGhosting != null ? change.antiGhosting : cur.antiGhosting,
          rtStability: change.rtStability != null ? clamp(Math.round(change.rtStability), 0, 3) : cur.rtStability,
          wasdSwap: change.wasdSwap != null ? change.wasdSwap : cur.wasdSwap,
        };
        await this.sendRaw(this.core.setKbOptions(next));
        await sleep(this.vendorSleepMs);
      }
      if (change.autoOs != null) {
        await this.sendRaw(this.core.setAutoOs(change.autoOs));
        await sleep(this.vendorSleepMs);
      }
      if (change.debounce != null) {
        await this.sendRaw(this.core.setDebounce(clamp(Math.round(change.debounce), 1, 10)));
        await sleep(this.vendorSleepMs);
      }
      if (change.sleepTimers != null) {
        const cur = this.core.decodeSleepTime(await this.queryRaw(this.core.getSleepTime()));
        const t = change.sleepTimers;
        const toSec = (min: number | undefined, fallback: number) =>
          min == null ? fallback : clamp(Math.round(min), 0, 18 * 60) * 60;
        await this.sendRaw(this.core.setSleepTime({
          btSleepS: toSec(t.btSleepMin, cur.btSleepS),
          rf24SleepS: toSec(t.rf24SleepMin, cur.rf24SleepS),
          btDeepSleepS: toSec(t.btDeepSleepMin, cur.btDeepSleepS),
          rf24DeepSleepS: toSec(t.rf24DeepSleepMin, cur.rf24DeepSleepS),
        }));
        await sleep(this.vendorSleepMs);
      }
      if (change.switchType != null) {
        const val = clamp(Math.round(change.switchType), 0, 5);
        const slots = [...this.slot.values()];
        for (let i = 0; i < slots.length; i++) {
          await this.sendRaw(this.core.setMagneticU8(SUBOP.switchType, slots[i], val, i === slots.length - 1));
        }
        await sleep(this.flashCommitMs);
      }
      if (change.pollingRate != null) {
        const code = POLLING_HZ.indexOf(change.pollingRate as (typeof POLLING_HZ)[number]);
        if (code < 0) throw new Error(`polling rate must be one of ${POLLING_HZ.join(", ")} Hz`);
        await this.sendRaw(this.core.setPollingRate(code));
        await sleep(this.vendorSleepMs);
        reconnects = true;
      }
    });
    if (reconnects) return { reconnects: true };
  }
}
