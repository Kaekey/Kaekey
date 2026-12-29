// End-to-end driver test: real EpomakerDriver + EpomakerCore (wasm) + G84 HE JIS
// keyboard definition against a stateful in-memory mock FeatureReportTransport.
//   npm run test:driver:epomaker

import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { computeAppearance, DEFAULT_APPEARANCE, isDefaultAppearance, normalizeHex } from "../src/lib/appearance.ts";
import { BackupValidationError, cloneProfile, exportBackup, importBackup, validateBackup } from "../src/lib/backup.ts";
import { EpomakerCore, KEY_LIGHT_MODE, MAG_MODE, OS_MODE, SIDE_LIGHT_MODE, SUBOP } from "../src/lib/core/epomaker-core.ts";
import { EPOMAKER_SWITCH_TYPES, EpomakerDriver } from "../src/lib/drivers/epomaker.ts";
import { LocalServerDriver } from "../src/lib/drivers/local-server.ts";
import {
  decodeEpomakerMacro,
  encodeEpomakerMacro,
  encodeMacroBind,
  exportSingleMacro,
  formatEpomakerKeycode,
  resolveDomCodeKeycode,
  textToMacroEvents,
  validateSingleMacro,
} from "../src/lib/epomaker-macro.ts";
import { buildZoneTemplate, keyGroupsFor, matchingSettingKeys } from "../src/lib/key-groups.ts";
import {
  DIFFUSER_RECT,
  advancedForKey,
  advancedShortBadge,
  diffuserRectFor,
  formatAdvancedKey,
  formatDeadzone,
  formatRapidTrigger,
  isRgbLit,
  normalizeSwitchView,
  remapCodeForKey,
  resolveSwitchDisplay,
  rgbCss,
} from "../src/lib/key-meta.ts";
import {
  classifyLightingEffect,
  isAnimatedLightingPreview,
  previewSpeedHz,
  renderLightingPreview,
} from "../src/lib/lighting-preview.ts";
import { renderAudioVisualizer, sampleScreenToKeys } from "../src/lib/live-fx.ts";
import { rgbToHex } from "../src/lib/util.ts";
import { buildQuickPresetPlan, QUICK_PRESETS } from "../src/lib/quick-presets.ts";
import { aulaSwitchOptions } from "../src/lib/drivers/aula/switches.ts";
import {
  BUILTIN_SWITCH_CATALOG,
  THIRD_PARTY_SWITCHES,
  buildSwitchCatalog,
  estimatePcbDepthFromPeak,
  filterSwitches,
  fluxScaleForPcb,
  fluxTierOf,
  forceTierOf,
  groupSwitches,
  initialForceGf,
  matchFirmwarePreset,
  presetAccentColor,
  resolveNativePresets,
  sortSwitches,
  travelTierOf,
} from "../src/lib/switch-catalog.ts";
import { EpomakerDongleTransport } from "../src/lib/transport/epomaker-dongle.ts";
import type { FeatureReportTransport } from "../src/lib/transport/types.ts";
import type { AdvancedKey, KeyboardDefinition } from "../src/lib/types.ts";
import { keyCenters, renderAngledWave } from "../src/lib/wave.ts";

const here = dirname(fileURLToPath(import.meta.url));
const def: KeyboardDefinition = JSON.parse(readFileSync(join(here, "../public/keyboards/epomaker-g84-he-jis.json"), "utf8"));
const core = await EpomakerCore.load(readFileSync(join(here, "../public/wasm/epomaker_core.wasm")));

/** Stateful mock G84 HE JIS device mirroring RY5088 firmware memory layout. */
class MockG84Transport implements FeatureReportTransport {
  sent: Uint8Array[] = [];
  closed = false;
  profile = 0;
  pollingCode = 0; // 8000 Hz
  debounce = 3;
  osMode = OS_MODE.win;
  autoOs = false;
  fnIndex = 0;
  antiGhosting = true;
  rtStability = 2;
  wasdSwap = false;
  sleep = [120, 120, 1800, 1800];
  keyLight = new Uint8Array([0x87, KEY_LIGHT_MODE.alwaysOn, 2, 4, 7, 255, 0, 0]);
  sideLight = new Uint8Array([0x88, SIDE_LIGHT_MODE.wave, 2, 4, 8, 255, 0, 0]);

  actuation = new Uint8Array(256);
  release = new Uint8Array(256);
  rtPress = new Uint8Array(256);
  rtRelease = new Uint8Array(256);
  topDeadzone = new Uint8Array(128).fill(10); // 0.10 mm
  bottomDeadzone = new Uint8Array(256);
  switchType = new Uint8Array(128).fill(0);
  /** RY5088 firmware writes 0x65 sub_op=252 into a separate staging buffer (0x20006755) that is
   *  zeroed on boot/deep sleep and flashed wholesale into active RAM (0x20004b45) on commit (save=1). */
  switchTypeStaging = new Uint8Array(128).fill(0);
  dksTravel = new Uint8Array(256);
  mtTime = new Uint8Array(128).fill(20);
  keyMode = new Uint8Array(128);
  socdPartner = new Uint8Array(128);
  dksStates = new Uint8Array(512);
  liveTravel = new Uint8Array(256);
  userPics = Array.from({ length: 5 }, () => new Uint8Array(6 * 64));
  syncColor = new Uint8Array(7 * 56);
  layers = Array.from({ length: 4 }, () => new Uint8Array(8 * 64));
  fnLayers = [
    Array.from({ length: 4 }, () => new Uint8Array(8 * 64)),
    Array.from({ length: 4 }, () => new Uint8Array(8 * 64)),
  ];
  macros = Array.from({ length: 15 }, () => new Uint8Array(256));

  private lastReply = new Uint8Array(64);

  constructor() {
    for (let s = 0; s < 128; s++) {
      this.actuation[s * 2] = 110; // 1.10 mm
      this.release[s * 2] = 110;
      this.rtPress[s * 2] = 20;    // 0.20 mm
      this.rtRelease[s * 2] = 20;
      this.bottomDeadzone[s * 2] = 15; // 0.15 mm
      this.keyMode[s] = 0x80;      // NORMAL + RT on
    }
    // Populate default HID codes on layer 0
    for (const k of def.layout.flat()) {
      const s = k.slot as number;
      const c = typeof k.code === "number" ? k.code : 0;
      this.layers[0][s * 4 + 2] = c & 0xff;
    }
    // Simulate W (slot 14) pressed to 1.45 mm
    this.liveTravel[14 * 2] = 145;
  }

  async sendFeature(report: Uint8Array) {
    this.sent.push(report.slice());
    const cmd = report[0];
    const reply = new Uint8Array(64);
    reply[0] = cmd;

    if (cmd === 0x8f) {
      reply.set([0x8f, 0x77, 0x0e, 0x00, 0x00, 0, 0, 0x04, 0x04, 0, 0, 1]);
    } else if (cmd === 0xe6) {
      reply.set([0xe6, 0xaa, 0, 0]);
    } else if (cmd === 0x80) {
      reply.set([0x80, 0x01, 0x02]);
    } else if (cmd === 0x82) {
      reply.set([0x82, 92]);
    } else if (cmd === 0x83) {
      reply[2] = this.pollingCode;
    } else if (cmd === 0x03) {
      this.pollingCode = report[2];
    } else if (cmd === 0x84) {
      reply[1] = this.profile;
    } else if (cmd === 0x04) {
      this.profile = report[1];
    } else if (cmd === 0x86) {
      reply[1] = this.debounce;
    } else if (cmd === 0x06) {
      this.debounce = report[1];
    } else if (cmd === 0x89) {
      reply.set([0x89, this.osMode, this.fnIndex, this.antiGhosting ? 1 : 0, this.rtStability, this.wasdSwap ? 1 : 0]);
    } else if (cmd === 0x09) {
      this.osMode = report[1]; this.fnIndex = report[2];
      this.antiGhosting = report[3] !== 0; this.rtStability = report[4]; this.wasdSwap = report[5] === 1;
    } else if (cmd === 0x97) {
      reply[1] = this.autoOs ? 1 : 0;
    } else if (cmd === 0x17) {
      this.autoOs = report[1] === 1;
    } else if (cmd === 0x87) {
      reply.set(this.keyLight);
    } else if (cmd === 0x07) {
      this.keyLight = report.slice(0, 8);
      this.keyLight[0] = 0x87;
    } else if (cmd === 0x88) {
      reply.set(this.sideLight);
    } else if (cmd === 0x08) {
      this.sideLight = report.slice(0, 8);
      this.sideLight[0] = 0x88;
    } else if (cmd === 0x91) {
      for (let i = 0; i < 4; i++) {
        reply[8 + i * 2] = this.sleep[i] & 0xff;
        reply[9 + i * 2] = (this.sleep[i] >> 8) & 0xff;
      }
    } else if (cmd === 0x11) {
      for (let i = 0; i < 4; i++) this.sleep[i] = report[8 + i * 2] | (report[9 + i * 2] << 8);
    } else if (cmd === 0x8c) {
      const slot = report[1], page = report[3];
      reply.set(this.userPics[slot].subarray(page * 64, (page + 1) * 64));
    } else if (cmd === 0x0c) {
      const slot = report[1], pkt = report[3], len = report[4];
      this.userPics[slot].set(report.subarray(8, 8 + len), pkt * 56);
    } else if (cmd === 0x0f) {
      const pkt = report[2];
      const len = report[3];
      this.syncColor.set(report.subarray(8, 8 + len), pkt * 56);
    } else if (cmd === 0x8a) {
      const page = report[3], layer = report[4];
      reply.set(this.layers[layer].subarray(page * 64, (page + 1) * 64));
    } else if (cmd === 0x0a) {
      const slot = report[2], layer = report[6];
      this.layers[layer].set(report.subarray(8, 12), slot * 4);
    } else if (cmd === 0x90) {
      const sys = report[1], fnLayer = report[2], page = report[4];
      reply.set(this.fnLayers[sys][fnLayer].subarray(page * 64, (page + 1) * 64));
    } else if (cmd === 0x10) {
      const sys = report[1], fnLayer = report[2], slot = report[3];
      this.fnLayers[sys][fnLayer].set(report.subarray(8, 12), slot * 4);
    } else if (cmd === 0x8b) {
      // Paired-256 macro read: b1 = slot >> 1, b2 = (slot & 1) * 4 + pktIdx
      const pair = report[1], idx = report[2];
      const slot = pair * 2 + (idx >= 4 ? 1 : 0);
      const page = idx & 3;
      if (slot < this.macros.length) {
        reply.set(this.macros[slot].subarray(page * 64, (page + 1) * 64));
      }
    } else if (cmd === 0x0b) {
      const slot = report[1], page = report[2], len = report[3];
      if (slot < this.macros.length) {
        this.macros[slot].set(report.subarray(8, 8 + len), page * 56);
      }
    } else if (cmd === 0xe5) {
      const subOp = report[1], page = report[3];
      const src = {
        [SUBOP.actuation]: this.actuation,
        [SUBOP.release]: this.release,
        [SUBOP.rtPress]: this.rtPress,
        [SUBOP.rtRelease]: this.rtRelease,
        [SUBOP.bottomDeadzone]: this.bottomDeadzone,
        [SUBOP.topDeadzone]: this.topDeadzone,
        [SUBOP.switchType]: this.switchType,
        [SUBOP.dksStartTravel]: this.dksTravel,
        [SUBOP.mtHoldTime]: this.mtTime,
        [SUBOP.keyMode]: this.keyMode,
        [SUBOP.socdPartner]: this.socdPartner,
        [SUBOP.dksBulkModes]: this.dksStates,
        [SUBOP.liveTravel]: this.liveTravel,
      }[subOp];
      if (src) reply.set(src.subarray(page * 64, (page + 1) * 64));
    } else if (cmd === 0x65) {
      const subOp = report[1], slot = report[3];
      if (subOp === SUBOP.actuation) this.actuation.set(report.subarray(8, 10), slot * 2);
      else if (subOp === SUBOP.release) this.release.set(report.subarray(8, 10), slot * 2);
      else if (subOp === SUBOP.rtPress) this.rtPress.set(report.subarray(8, 10), slot * 2);
      else if (subOp === SUBOP.rtRelease) this.rtRelease.set(report.subarray(8, 10), slot * 2);
      else if (subOp === SUBOP.bottomDeadzone) this.bottomDeadzone.set(report.subarray(8, 10), slot * 2);
      else if (subOp === SUBOP.topDeadzone) this.topDeadzone[slot] = report[8];
      else if (subOp === SUBOP.switchType) {
        this.switchTypeStaging[slot] = report[8];
        if (report[4] === 1) this.switchType.set(this.switchTypeStaging);
      }
      else if (subOp === SUBOP.dksStartTravel) this.dksTravel.set(report.subarray(8, 10), slot * 2);
      else if (subOp === SUBOP.mtHoldTime) this.mtTime[slot] = report[8];
      else if (subOp === SUBOP.keyMode) this.keyMode[slot] = report[8];
      else if (subOp === SUBOP.socdPartner) this.socdPartner[slot] = report[8];
      else if (subOp === SUBOP.dksTriggerModes) {
        for (let l = 0; l < 4; l++) this.dksStates[l * 128 + slot] = report[8 + l];
      }
    }
    this.lastReply = reply;
  }

  /** Simulate RY5088 MCU deep-sleep wake / cold boot: flash reloads active switchType,
   *  while the separate 0x65 sub_op=252 write staging buffer starts zeroed. */
  simulateDeepSleep() {
    this.switchTypeStaging.fill(0);
  }

  async receiveFeature() { return this.lastReply.slice(); }
  async close() { this.closed = true; }
}

/** Mock 2.4 GHz RY5088 dongle relay wrapping a MockG84Transport. */
class MockDongleWire implements FeatureReportTransport {
  private readonly kb: MockG84Transport;
  online = true;
  battery = 88;
  charging = false;
  log: number[] = [];
  private expectKbPayload = false;
  private replyReady = false;
  private releaseNext = false;
  private pendingReply = new Uint8Array(64);
  private statusReply = new Uint8Array(64);

  constructor(kb: MockG84Transport) { this.kb = kb; }
  async open() {}
  async close() { await this.kb.close(); }

  async sendFeature(report: Uint8Array) {
    const cmd = report[0];
    this.log.push(cmd);
    if (this.expectKbPayload) {
      this.expectKbPayload = false;
      await this.kb.sendFeature(report);
      this.pendingReply = await this.kb.receiveFeature();
      this.replyReady = true;
      return;
    }
    // Enforce RY5088 Bit7 checksum (255 - sum(0..6)) on all dongle control commands.
    let sum = 0;
    for (let i = 0; i < 7; i++) sum += report[i];
    const expectedCsum = (255 - (sum & 0xff)) & 0xff;
    if (report[7] !== expectedCsum) {
      throw new Error(`invalid dongle Bit7 checksum for 0x${cmd.toString(16)}: got 0x${report[7].toString(16)}, want 0x${expectedCsum.toString(16)}`);
    }
    if (cmd === 0xf7) {
      const r = new Uint8Array(64);
      r[0] = this.replyReady ? 1 : 0;
      r[1] = this.battery;
      r[2] = this.charging ? 1 : 0;
      r[3] = this.online ? 0 : 1;
      r[5] = 1; // ready to accept command
      this.statusReply = r;
      this.releaseNext = false;
    } else if (cmd === 0xf6) {
      if (report[1] !== 10) throw new Error(`unexpected dongle target ${report[1]}`);
      this.expectKbPayload = true;
    } else if (cmd === 0xfc) {
      this.releaseNext = true;
      this.replyReady = false;
    }
  }

  async receiveFeature() {
    if (this.releaseNext) {
      this.releaseNext = false;
      return this.pendingReply.slice();
    }
    return this.statusReply.slice();
  }
}

let pass = 0;
const fails: string[] = [];
function eq(name: string, got: unknown, want: unknown) {
  const g = JSON.stringify(got), w = JSON.stringify(want);
  if (g === w) pass++;
  else fails.push(`${name}\n    got  ${g}\n    want ${w}`);
}
async function throws(name: string, fn: () => Promise<unknown>) {
  try { await fn(); fails.push(`${name}\n    expected an error, got none`); } catch { pass++; }
}

// In-memory KeyValueStorage injected into EpomakerDriver so Combo Burst markers survive reload
// without touching browser globals (globalThis.localStorage).
const memStore = new Map<string, string>();
const memStorage = {
  getItem: (k: string) => memStore.get(k) ?? null,
  setItem: (k: string, v: string) => { memStore.set(k, String(v)); },
  removeItem: (k: string) => { memStore.delete(k); },
};

const tr = new MockG84Transport();
const drv = new EpomakerDriver(def, tr, core, {
  sendDelayMs: 0, readDelayMs: 0, vendorSleepMs: 0, flashCommitMs: 0, livePacketDelayMs: 0, storage: memStorage,
});

await drv.open();
eq("key count", drv.keyIds.length, 88);
eq("info Device ID", drv.info()["Device ID"], "3703");
eq("info Firmware", drv.info().Firmware, "0x0404");
eq("info Battery", drv.info().Battery, "92%");
eq("advertises deadzones, continuous_rt, macros", [
  drv.has("deadzones"), drv.has("continuous_rt"), drv.has("macros"),
], [true, true, true]);

// Target-specific backup validation must precede actuation writes and clearing existing bindings.
{
  const invalid: AdvancedKey[] = [
    { type: "socd", key: "a", other: "a", mode: 0 },
    { type: "combo_burst", key: "q", codes: [4] },
    { type: "combo_burst", key: "q", codes: [4, 5, 6, 7] },
    { type: "dks", key: "q", codes: [0, 0, 0, 0], masks: [0, 0, 0, 0], depth: 1.5 },
    { type: "dks", key: "q", codes: [4, 5, 6, 7, 8], masks: [1, 1, 1, 1, 1], depth: 1.5 },
    { type: "dks", key: "q", codes: [4], masks: [256], depth: 1.5 },
  ];
  for (const item of invalid) {
    const transport = new MockG84Transport();
    const target = new EpomakerDriver(def, transport, core, {
      sendDelayMs: 0, readDelayMs: 0, vendorSleepMs: 0, flashCommitMs: 0, livePacketDelayMs: 0,
    });
    await target.open();
    await target.setAdvancedKey({ type: "toggle", key: "esc", code: 4, holdMs: 0 });
    const before = [await target.getKeySettings(), await target.getAdvancedKeys()];
    const start = transport.sent.length;
    const bad = validateBackup({
      format: "kaekey-backup", version: 1, keyboardId: def.id, driver: def.driver,
      keys: { esc: { actuation: 1.9 } }, advancedKeys: [item],
    });
    const error = await importBackup(target, bad).catch(e => e);
    const label = JSON.stringify(item);
    eq("invalid binding fails in preparation " + label,
      error instanceof BackupValidationError && error.path?.startsWith("advancedKeys[0]"), true);
    eq("no write packets " + label, transport.sent.slice(start).filter(r => r[0] < 0x80).length, 0);
    eq("settings and toggle preserved " + label, [await target.getKeySettings(), await target.getAdvancedKeys()], before);
    const beforeDirect = transport.sent.length;
    await throws("direct setter rejects " + label, () => target.setAdvancedKey(item));
    eq("no direct I/O " + label, transport.sent.length, beforeDirect);
    await target.close();
  }
}

// Performance: actuation, deadzones, release travel, per-key switch type & rapid trigger
const ks0 = await drv.getKeySettings();
eq("all 88 key settings", Object.keys(ks0).length, 88);
eq("W initial settings", ks0.w, {
  actuation: 1.1, release: 1.1, rt: true, rtPress: 0.2, rtRelease: 0.2, topDeadzone: 0.1, bottomDeadzone: 0.15, switchType: 0,
});

await drv.setActuation(["w", "kana"], 0.65);
const ks1 = await drv.getKeySettings();
eq("W actuation updated", ks1.w.actuation, 0.65);
eq("Kana actuation updated", ks1.kana.actuation, 0.65);

await drv.setDeadzones(["w"], { top: 0.25, bottom: 0.35, release: 0.9 });
const ksDz = await drv.getKeySettings();
eq("W deadzones & independent release updated", {
  actuation: ksDz.w.actuation,
  release: ksDz.w.release,
  topDeadzone: ksDz.w.topDeadzone,
  bottomDeadzone: ksDz.w.bottomDeadzone,
}, { actuation: 0.65, release: 0.9, topDeadzone: 0.25, bottomDeadzone: 0.35 });

await drv.setSwitchType(["w", "space"], 5);
const ksSw = await drv.getKeySettings();
eq("per-key switchType sets only w & space to 5, leaving a=0", [
  ksSw.w.switchType, ksSw.space.switchType, ksSw.a.switchType,
], [5, 5, 0]);

await drv.setRapidTrigger(["w"], { enabled: true, press: 0.1, release: 0.15 });
const ks2 = await drv.getKeySettings();
eq("W RT updated", ks2.w, {
  actuation: 0.65, release: 0.9, rt: true, rtPress: 0.1, rtRelease: 0.15, topDeadzone: 0.25, bottomDeadzone: 0.35, switchType: 5,
});

await drv.setRapidTrigger(["w"], { enabled: false });
eq("W RT disabled", (await drv.getKeySettings()).w.rt, false);

// Telemetry (skips empty page 3 on G84 HE, and queries only 1 page when focused on a key)
const beforeTel = tr.sent.length;
const tel = await drv.telemetry();
const fullTelPkts = tr.sent.slice(beforeTel);
eq("telemetry full-board skips empty page 3 (3 pages, not 4)", fullTelPkts.map((p) => p[3]), [0, 1, 2]);
eq("telemetry key count", Object.keys(tel).length, 88);
eq("telemetry W travel", tel.w, 1.45);
eq("telemetry A rest", tel.a, 0);

const beforeFocusTel = tr.sent.length;
const focusTel = await drv.telemetry(undefined, "w");
const focusTelPkts = tr.sent.slice(beforeFocusTel);
eq("focused telemetry queries only the watched key's single page", [
  focusTelPkts.length,
  focusTelPkts[0]?.[3],
  focusTel.w,
  focusTel.a,
], [1, 0, 1.45, 0]);

// Full-board scan after a focused page-0 read orders page 0 last so the MCU buffer stays primed on page 0.
const beforeOrderedTel = tr.sent.length;
await drv.telemetry();
const orderedTelPkts = tr.sent.slice(beforeOrderedTel);
eq("full-board telemetry after focused page 0 reads [1, 2, 0]", orderedTelPkts.map((p) => p[3]), [1, 2, 0]);

// Echoed or corrupt live-travel replies are skipped instead of fabricating 0.00 mm drops.
const origSendTel = tr.sendFeature.bind(tr);
tr.sendFeature = async (pkt: Uint8Array) => {
  if (pkt[0] === 0xe5 && pkt[1] === SUBOP.liveTravel && pkt[3] === 0) {
    tr.sent.push(pkt.slice());
    (tr as unknown as { lastReply: Uint8Array }).lastReply = pkt.slice();
    return;
  }
  return origSendTel(pkt);
};
const echoedTel = await drv.telemetry(undefined, "w");
tr.sendFeature = origSendTel;
eq("echoed live-travel page is skipped rather than emitting 0.00 mm", Object.keys(echoedTel).length, 0);

// Saved lighting & per-key colours
const light0 = await drv.getLighting();
eq("lighting effects count", light0.effects.length, 23);
eq("lighting customEffect", light0.customEffect, 22);
eq("lighting Music Follow (Bars) exposes Upright/Separate/Intersect", light0.effectDirections?.[20], {
  kind: "variant",
  options: [
    { value: 0, label: "Upright" },
    { value: 1, label: "Separate" },
    { value: 2, label: "Intersect" },
  ],
});
eq("lighting sleepMinutes", light0.settings.sleepMinutes, 2);
eq("Wave exposes 4-way angle dial", light0.effectDirections?.[3], {
  kind: "angle",
  angles: [
    { value: 0, angle: 0, label: "Left → Right" },
    { value: 2, angle: 90, label: "Top → Bottom" },
    { value: 1, angle: 180, label: "Right → Left" },
    { value: 3, angle: 270, label: "Bottom → Top" },
  ],
});

await drv.setLighting({ effect: 3, brightness: 3, speed: 4, direction: true, effectColor: 0, sleepMinutes: 10 });
const light1 = await drv.getLighting();
eq("lighting updated", {
  effect: light1.settings.effect,
  brightness: light1.settings.brightness,
  speed: light1.settings.speed,
  direction: light1.settings.direction,
  option: light1.settings.option,
  effectColor: light1.settings.effectColor,
  sleepMinutes: light1.settings.sleepMinutes,
}, { effect: 3, brightness: 3, speed: 4, direction: true, option: 1, effectColor: 0, sleepMinutes: 10 });

// 4-way Wave direction (90 deg = Top->Bottom -> option 2; 270 deg = Bottom->Top -> option 3)
await drv.setLighting({ option: 2 });
eq("Wave 90 deg writes option=2 in flags high nibble", (tr.keyLight[4] >> 4) & 0x0f, 2);
eq("Wave 90 deg reads back option=2", (await drv.getLighting()).settings.option, 2);
await drv.setLighting({ option: 3 });
eq("Wave 270 deg writes option=3 in flags high nibble", (tr.keyLight[4] >> 4) & 0x0f, 3);

// Turning lighting OFF must zero brightness on wire, and turning back ON restores effect/brightness/speed/option/rainbow
await drv.setLighting({ on: false });
eq("lighting off sends mode=0, brightness=0, speed=0 on wire", [tr.keyLight[1], tr.keyLight[3], 4 - tr.keyLight[2]], [0, 0, 0]);
const lightOff = await drv.getLighting();
eq("lighting off preserves UI brightness/effect/option", {
  on: lightOff.settings.on,
  effect: lightOff.settings.effect,
  brightness: lightOff.settings.brightness,
  speed: lightOff.settings.speed,
  option: lightOff.settings.option,
  effectColor: lightOff.settings.effectColor,
}, { on: false, effect: 3, brightness: 3, speed: 4, option: 3, effectColor: 0 });
await drv.setLighting({ on: true });
eq("lighting back on restores mode=Wave, brightness=3, option=3", [
  tr.keyLight[1], tr.keyLight[3], (tr.keyLight[4] >> 4) & 0x0f, tr.keyLight[4] & 0x0f,
], [KEY_LIGHT_MODE.wave, 3, 3, 8]);

// Side light bar & side strips (0x08 / 0x88)
eq("driver advertises rgb_side capability", drv.has("rgb_side"), true);
const side0 = await drv.getSideLighting();
eq("side light initial read", side0.settings, {
  on: true, effect: 3, brightness: 4, speed: 2, rainbow: true, color: [255, 0, 0],
});
await drv.setSideLighting({ effect: 0, color: [0, 180, 255], rainbow: false, brightness: 3 });
eq("side light static color on wire", [tr.sideLight[1], tr.sideLight[3], tr.sideLight[4], tr.sideLight[5], tr.sideLight[6], tr.sideLight[7]], [
  SIDE_LIGHT_MODE.alwaysOn, 3, 7, 0, 180, 255,
]);
await drv.setSideLighting({ on: false });
eq("side light off sends mode=0 while keeping brightness=3/speed=2/color (matching Epomaker Hub)", [
  tr.sideLight[1], tr.sideLight[2], tr.sideLight[3], tr.sideLight[4], tr.sideLight[5], tr.sideLight[6], tr.sideLight[7],
], [SIDE_LIGHT_MODE.off, 2, 3, 7, 0, 180, 255]);
await drv.setSideLighting({ on: true });
eq("side light back on restores Static color & brightness", (await drv.getSideLighting()).settings, {
  on: true, effect: 0, brightness: 3, speed: 2, rainbow: false, color: [0, 180, 255],
});
await drv.setSideLighting({ effect: 2, rainbow: false }); // Neon always forces rainbow
eq("side light Neon forces rainbow flag (8)", tr.sideLight[4] & 0x0f, 8);

// 360-degree live angled wave + Screen Sync + Audio Visualizer generators
const pts = keyCenters(def.layout);
eq("wave keyCenters covers all 88 keys", pts.length, 88);
const waveFrame45 = renderAngledWave(pts, { angleDeg: 45, phase: 0.25, rainbow: true, color: [255, 0, 0], brightness: 0.5 });
eq("wave 45 deg renders all 88 keys", Object.keys(waveFrame45).length, 88);
eq("wave respects brightness cap <= 128", Object.values(waveFrame45).every(([r, g, b]) => r <= 128 && g <= 128 && b <= 128), true);
const waveSingle = renderAngledWave(pts, { angleDeg: 90, phase: 0, rainbow: false, color: [0, 200, 100], brightness: 1 });
eq("wave single-colour 90 deg keeps R=0 and scales G/B", waveSingle.esc[0] === 0 && waveSingle.esc[1] > waveSingle.space[1] * 0 + 0, true);

// Screen Color Sync: left half pure red, right half pure blue
const rgba = new Uint8ClampedArray(16 * 8 * 4);
for (let y = 0; y < 8; y++) {
  for (let x = 0; x < 16; x++) {
    const off = (y * 16 + x) * 4;
    if (x < 8) { rgba[off] = 240; rgba[off + 1] = 20; rgba[off + 2] = 20; rgba[off + 3] = 255; }
    else { rgba[off] = 20; rgba[off + 1] = 20; rgba[off + 2] = 240; rgba[off + 3] = 255; }
  }
}
const screenFrame = sampleScreenToKeys(pts, rgba, 16, 8, { brightness: 1, saturation: 1 });
eq("screen sync maps left key (esc) red and right key (pgdn) blue", [
  screenFrame.esc[0] > 200 && screenFrame.esc[2] < 50,
  screenFrame.pgdn[2] > 200 && screenFrame.pgdn[0] < 50,
], [true, true]);

// Audio visualizer: bars, pulse, wave
const bins = new Uint8Array(128).fill(0);
bins.fill(200, 0, 12); // strong bass
const visBars = renderAudioVisualizer(pts, bins, {
  mode: "bars", brightness: 1, rainbow: false, color: [0, 200, 255], sensitivity: 1.2, phase: 0,
});
const visSeparate = renderAudioVisualizer(pts, bins, {
  mode: "separate", brightness: 1, rainbow: false, color: [0, 200, 255], sensitivity: 1.2, phase: 0,
});
const visIntersect = renderAudioVisualizer(pts, bins, {
  mode: "intersect", brightness: 1, rainbow: true, color: [0, 200, 255], sensitivity: 1.2, phase: 0,
});
const visPulse = renderAudioVisualizer(pts, bins, {
  mode: "pulse", brightness: 0.8, rainbow: true, color: [0, 200, 255], sensitivity: 1.2, phase: 0.2,
});
const visWave = renderAudioVisualizer(pts, bins, {
  mode: "wave", brightness: 1, rainbow: false, color: [255, 100, 0], sensitivity: 1.2, phase: 0.1,
});
eq("audio vis bars lights bass side brighter than silent treble side", visBars.lctrl[2] > visBars.right[2], true);
eq("audio vis separate/intersect/pulse/wave render all 88 keys", [
  Object.keys(visSeparate).length,
  Object.keys(visIntersect).length,
  Object.keys(visPulse).length,
  Object.keys(visWave).length,
], [88, 88, 88, 88]);

// Firmware Music-Follow modes (22 Bars w/ Intersect & 20 Reactive w/ fixed color)
await drv.setLighting({ effect: 20, option: 2, effectColor: 0, on: true });
eq("Music Follow (Bars) Intersect rainbow writes mode=22, flags=0x20", [tr.keyLight[1], tr.keyLight[4]], [KEY_LIGHT_MODE.musicFollow2, 0x20]);
await drv.setLighting({ effect: 21, effectColor: 1, colors: [[12, 34, 56], [0, 255, 0], [0, 0, 255], [255, 255, 0], [0, 255, 255], [255, 0, 255], [255, 255, 255]], on: true });
eq("Music Follow (Reactive) fixed RGB writes mode=20, flags=0x04, rgb=[12,34,56]", [
  tr.keyLight[1], tr.keyLight[4], tr.keyLight[5], tr.keyLight[6], tr.keyLight[7],
], [KEY_LIGHT_MODE.musicFollow3, 0x04, 12, 34, 56]);
eq("Music Follow (Reactive) reads back effect=21 & custom RGB", {
  effect: (await drv.getLighting()).settings.effect,
  rgb0: (await drv.getLighting()).settings.colors[0],
}, { effect: 21, rgb0: [12, 34, 56] });

// Multi-slot per-key static RGB (0x0C / 0x8C, slots 0..4) + Mode 13 option slot picker
eq("lighting reports 5 custom UserPicture slots", light0.customSlots, 5);
await drv.setKeyColors({ w: [10, 20, 30] }, 0);
await drv.setKeyColors({ kana: [40, 50, 60] }, 0);
await drv.setKeyColors({ esc: [200, 100, 50] }, 3);
const kc0 = await drv.getKeyColors(0);
const kc3 = await drv.getKeyColors(3);
eq("per-key static slot 0 preserves untouched keys", [kc0.w, kc0.kana, kc0.esc], [[10, 20, 30], [40, 50, 60], [0, 0, 0]]);
eq("per-key static slot 3 is isolated from slot 0", [kc3.esc, kc3.w], [[200, 100, 50], [0, 0, 0]]);
eq("0x0C userPics writes column-major slots (slot 0: w=14, kana=65; slot 3: esc=0)", [
  Array.from(tr.userPics[0].subarray(14 * 3, 14 * 3 + 3)),
  Array.from(tr.userPics[0].subarray(65 * 3, 65 * 3 + 3)),
  Array.from(tr.userPics[3].subarray(0, 3)),
], [[10, 20, 30], [40, 50, 60], [200, 100, 50]]);
await drv.setLighting({ effect: 22, option: 3, on: true });
eq("Mode 13 Custom selects UserPicture slot 3 in flags high nibble", [tr.keyLight[1], (tr.keyLight[4] >> 4) & 0x0f], [KEY_LIGHT_MODE.userPicture, 3]);
eq("Mode 13 reads back option=3", (await drv.getLighting()).settings.option, 3);
await drv.setLighting({ effect: 3, option: 3, on: true }); // back to Wave for live-release test

// Live RGB takeover, incremental painting (6x21 row-major sync map) & restore
const beforeLive = tr.sent.length;
await drv.rgbLiveSet({ w: [0, 255, 0], enter: [1, 2, 3], f9: [4, 5, 6] });
await drv.rgbLiveSet({ a: [255, 0, 0], lgui: [7, 8, 9], space: [10, 11, 12], right: [13, 14, 15] });
const liveSlice = tr.sent.slice(beforeLive);
eq("live enters SCREEN_COLOR", [liveSlice[1][0], liveSlice[1][1]], [0x07, KEY_LIGHT_MODE.screenColor]);
eq("live streams SYNC_COLOR", liveSlice[2][0], 0x0f);
const syncRgb = (idx: number) => Array.from(tr.syncColor.subarray(idx * 3, idx * 3 + 3));
eq("live 0x0F maps w->45, a->65 (not column-major slot 14/9)", [
  syncRgb(45), syncRgb(65), syncRgb(14), syncRgb(9),
], [[0, 255, 0], [255, 0, 0], [0, 0, 0], [0, 0, 0]]);
eq("live 0x0F maps previously dark keys (f9->10, enter->56, lgui->106&107, space->112, right->121)", [
  syncRgb(10), syncRgb(56), syncRgb(106), syncRgb(107), syncRgb(112), syncRgb(121),
], [[4, 5, 6], [1, 2, 3], [7, 8, 9], [7, 8, 9], [10, 11, 12], [13, 14, 15]]);
await drv.rgbLiveRelease();
eq("live release restores saved effect", [tr.sent.at(-1)![0], tr.sent.at(-1)![1]], [0x07, KEY_LIGHT_MODE.wave]);

// Profiles
eq("profiles initial", await drv.getProfiles(), { active: 0, names: ["", "", "", ""] });
await drv.setActiveProfile(2);
eq("profile switched", (await drv.getProfiles()).active, 2);

// Keymap: plain remap, modifier combo remaps, Base-layer macro binding, AND Media/Mouse/Special on Base & Fn layers
await drv.setKeymap(0, {
  caps: 41,
  f1: (0x01 << 8) | 0x06,       // Ctrl+C
  f4: encodeMacroBind(2, 1),     // Macro M3 Toggle
  f7: 0x0300e9,                  // Media Volume Up
  f8: 0x030192,                  // Media Calculator (2-byte consumer usage 0x0192)
  f9: 0x010001,                  // Mouse Left
  f10: 0x0a0100,                 // Special Fn
});
const km0 = await drv.getKeymap(0);
eq("remap base caps -> esc", km0.caps, 41);
eq("remap base f1 -> Ctrl+C", km0.f1, 0x0106);
eq("remap base f4 -> Macro M3 Toggle", km0.f4, encodeMacroBind(2, 1));
eq("remap base Media/Mouse/Special round-trip", [km0.f7, km0.f8, km0.f9, km0.f10], [0x0300e9, 0x030192, 0x010001, 0x0a0100]);
const f8Slot = def.layout.flat().find((k) => k.id === "f8")!.slot as number;
eq("Calculator consumer wire bytes [0x03, 0x00, 0x92, 0x01]", Array.from(tr.layers[0].subarray(f8Slot * 4, f8Slot * 4 + 4)), [0x03, 0x00, 0x92, 0x01]);
eq("formatEpomakerKeycode Ctrl+C", formatEpomakerKeycode(0x0106, () => "C"), "Ctrl + C");
eq("formatEpomakerKeycode Macro M3 Toggle", formatEpomakerKeycode(encodeMacroBind(2, 1), () => ""), "M3 (Toggle)");
eq("formatEpomakerKeycode Mouse Left macro code 0xF0", formatEpomakerKeycode(0xf0, () => ""), "Mouse Left");

await drv.setKeymap(1, { w: 82, f1: (0x04 << 8) | 0x3d, f11: 0x0300ea, f12: 0x010002 }); // Fn1: Up, Alt+F4, Vol-, Mouse Right
const km1 = await drv.getKeymap(1);
eq("remap Fn1 w/f1/f11(Vol-)/f12(Mouse Right)", [km1.w, km1.f1, km1.f11, km1.f12], [82, 0x043d, 0x0300ea, 0x010002]);

// Advanced keys (MT, TGL tap & hold, DKS, SOCD, Combo Burst 2-key & 3-key) + clear
await drv.setAdvancedKey({ type: "mod_tap", key: "caps", tap: 41, hold: 224, holdMs: 250 });
await drv.setAdvancedKey({ type: "toggle", key: "f2", code: 225, holdMs: 0 });
await drv.setAdvancedKey({ type: "toggle", key: "f3", code: 224, holdMs: 200 });
await drv.setAdvancedKey({ type: "dks", key: "w", codes: [26, 225, 0, 0], masks: [0x0b, 0x04, 0, 0], depth: 1.25 });
await drv.setAdvancedKey({ type: "socd", key: "a", other: "d", mode: 0 });
const beforeCb = tr.sent.length;
await drv.setAdvancedKey({ type: "combo_burst", key: "f5", codes: [0x04, 0x05, 0x06] });
await drv.setAdvancedKey({ type: "combo_burst", key: "f6", codes: [0x1a, 0x2c] });
const cbPkt = tr.sent.slice(beforeCb).find((p) => p[0] === 0x0a && p[4] === 4);
eq("combo_burst writes 0x0A with dataLen=4 and [0, h1, h2, h3]", cbPkt ? [cbPkt[4], cbPkt[8], cbPkt[9], cbPkt[10], cbPkt[11]] : null, [4, 0, 4, 5, 6]);

const adv = await drv.getAdvancedKeys();
eq("advanced keys count (excludes Ctrl+C, Macro, Media/Mouse/Special)", adv.length, 7);
eq("adv mod_tap", adv.find((x) => x.key === "caps"), { type: "mod_tap", key: "caps", hold: 224, tap: 41, holdMs: 250 });
eq("adv toggle tap", adv.find((x) => x.key === "f2"), { type: "toggle", key: "f2", code: 225, holdMs: 0 });
eq("adv toggle hold", adv.find((x) => x.key === "f3"), { type: "toggle", key: "f3", code: 224, holdMs: 200 });
eq("adv dks", adv.find((x) => x.key === "w"), { type: "dks", key: "w", codes: [26, 225, 0, 0], masks: [0x0b, 0x04, 0, 0], depth: 1.25 });
eq("adv socd", adv.find((x) => x.type === "socd"), { type: "socd", key: "a", other: "d", mode: 0 });
eq("adv combo_burst 3-key", adv.find((x) => x.key === "f5"), { type: "combo_burst", key: "f5", codes: [4, 5, 6] });
eq("adv combo_burst 2-key", adv.find((x) => x.key === "f6"), { type: "combo_burst", key: "f6", codes: [0x1a, 0x2c] });

// Clear Combo Burst restores default keycode
await drv.clearAdvancedKey("f5");
eq("combo_burst cleared", (await drv.getAdvancedKeys()).some((x) => x.key === "f5"), false);

// Clear SOCD clears both partners and keeps RT bit!
await drv.clearAdvancedKey("d");
eq("socd cleared", (await drv.getAdvancedKeys()).some((x) => x.type === "socd"), false);
eq("A kept RT bit after SOCD clear", core.modeRt(tr.keyMode[9]), true);
eq("D kept RT bit after SOCD clear", core.modeRt(tr.keyMode[21]), true);

// Clear DKS restores default W keycode and keeps mode normal
await drv.clearAdvancedKey("w");
eq("DKS cleared", (await drv.getAdvancedKeys()).some((x) => x.key === "w"), false);
eq("W restored default code on layer 0", tr.layers[0][14 * 4 + 2], 26);

// ---- Review fixes (PR #1), on a separate mock so the state above is untouched ----------------
{
  const fast = { sendDelayMs: 0, readDelayMs: 0, vendorSleepMs: 0, flashCommitMs: 0, livePacketDelayMs: 0, storage: memStorage };
  const trR = new MockG84Transport();
  const drvR = new EpomakerDriver(def, trR, core, fast);
  await drvR.open();

  // Actuation keeps a custom release point; a matching one follows.
  await drvR.setActuation(["q"], 1.5);
  eq("release follows actuation when it matched", (await drvR.getKeySettings()).q.release, 1.5);
  await drvR.setDeadzones(["q"], { release: 1.0 });
  await drvR.setActuation(["q"], 0.5);
  const q = (await drvR.getKeySettings()).q;
  eq("custom release kept when actuation changes", [q.actuation, q.release], [0.5, 1.0]);

  // Invalid advanced-key requests are rejected before the key's current binding is touched.
  await drvR.setAdvancedKey({ type: "mod_tap", key: "e", tap: 8, hold: 224, holdMs: 200 });
  await throws("toggle with Volume Up rejected", () => drvR.setAdvancedKey({ type: "toggle", key: "e", code: 0x0300e9, holdMs: 0 }));
  await throws("mod-tap with Fn hold rejected", () => drvR.setAdvancedKey({ type: "mod_tap", key: "e", tap: 8, hold: 0x0a0100, holdMs: 200 }));
  await throws("combo burst with Ctrl-combo rejected", () => drvR.setAdvancedKey({ type: "combo_burst", key: "e", codes: [0x0106, 0x06] }));
  await throws("mouse key in DKS rejected", () => drvR.setAdvancedKey({ type: "dks", key: "e", codes: [0x010001, 0, 0, 0], masks: [1, 0, 0, 0], depth: 1 }));
  eq("existing mod-tap survives rejected requests",
    (await drvR.getAdvancedKeys()).find((a) => a.key === "e"), { type: "mod_tap", key: "e", hold: 224, tap: 8, holdMs: 200 });

  // Combo Burst vs modifier remap: identical [0, a, b, 0] bytes.
  await drvR.setKeymap(0, { r: 0x411b }); // Ctrl + RAlt + X
  await drvR.setAdvancedKey({ type: "combo_burst", key: "t", codes: [0x04, 0x05] }); // A + B
  const advR = await drvR.getAdvancedKeys();
  eq("Ctrl+RAlt+X remap is not a combo burst", advR.some((a) => a.key === "r"), false);
  eq("A+B combo burst detected", advR.find((a) => a.key === "t"), { type: "combo_burst", key: "t", codes: [4, 5] });
  const drvReload = new EpomakerDriver(def, trR, core, fast); // same keyboard, fresh page
  await drvReload.open();
  eq("A+B combo burst still detected after a reload",
    (await drvReload.getAdvancedKeys()).find((a) => a.key === "t"), { type: "combo_burst", key: "t", codes: [4, 5] });
  await drvReload.clearAdvancedKey("r");
  eq("clearing a key with a modifier remap keeps the remap", (await drvReload.getKeymap(0)).r, 0x411b);
  memStore.clear();
  const drvNoMemory = new EpomakerDriver(def, trR, core, fast); // marker lost (other browser)
  await drvNoMemory.open();
  eq("unknown 2-key bytes read as a remap, not a combo", (await drvNoMemory.getAdvancedKeys()).some((a) => a.key === "t"), false);

  // Backup import: clearing advanced keys must not undo the restored keymap.
  await drvR.clearAdvancedKey("e");
  await drvR.setKeymap(0, { caps: 224 }); // Caps -> Left Ctrl, no advanced key
  const bk = validateBackup(JSON.parse(JSON.stringify(await exportBackup(drvR))));
  await drvR.setAdvancedKey({ type: "mod_tap", key: "caps", tap: 41, hold: 224, holdMs: 250 });
  await importBackup(drvR, bk);
  eq("backup import keeps restored Caps -> Ctrl", (await drvR.getKeymap(0)).caps, 224);
  eq("backup import removed the mod-tap", (await drvR.getAdvancedKeys()).some((a) => a.key === "caps"), false);

  // A backup from another driver doesn't write its raw keycodes.
  await drvR.setKeymap(0, { caps: 57 });
  const impOther = await importBackup(drvR, { ...bk, driver: "aula" });
  eq("cross-driver import skips keymaps", (await drvR.getKeymap(0)).caps, 57);
  eq("cross-driver import warns", impOther.warnings.some((w) => w.includes('"aula" driver')), true);
  await drvR.close();
}

// Onboard macros: codec edge cases + mouse buttons (0xF0..0xF4) + textToMacroEvents + 0x0B/0x8B round-trip
const testEvents = [
  { code: 0x04, down: true, delayMs: 0 },     // 4 bytes (extended because delay == 0)
  { code: 0x04, down: false, delayMs: 25 },   // 2 bytes (short)
  { code: 0xf0, down: true, delayMs: 300 },   // 4 bytes (Mouse Left down, extended > 127)
  { code: 0xf0, down: false, delayMs: 127 },  // 2 bytes (Mouse Left up, short max)
];
const encoded = encodeEpomakerMacro(testEvents, 3);
eq("macro encoded byte count (2 hdr + 4+2+4+2 + 2 term = 16)", encoded.bytesUsed, 16);
const decoded = decodeEpomakerMacro(2, encoded.raw);
eq("macro codec round-trip (incl. mouse button 0xF0)", decoded, { slot: 2, repeat: 3, events: testEvents, bytesUsed: 16 });
const hiEvents = textToMacroEvents("Hi!", 15);
eq("textToMacroEvents('Hi!') produces Shift+H, i, Shift+1 (10 events)", hiEvents.length, 10);
eq("textToMacroEvents('Hi!') round-trips through macro codec", decodeEpomakerMacro(0, encodeEpomakerMacro(hiEvents, 1).raw).events, hiEvents);

// Single-macro JSON export & validation
const singleFile = JSON.parse(JSON.stringify(exportSingleMacro(testEvents, 3, "Combo")));
eq("exportSingleMacro format & name", [singleFile.format, singleFile.version, singleFile.name], ["kaekey-macro", 1, "Combo"]);
eq("validateSingleMacro round-trip", validateSingleMacro(singleFile), { repeat: 3, events: testEvents, name: "Combo" });
eq("validateSingleMacro accepts pre-rename viber-macro files", validateSingleMacro({ ...singleFile, format: "viber-macro" }), { repeat: 3, events: testEvents, name: "Combo" });
let badMacroCaught = false;
try { validateSingleMacro({ format: "wrong", version: 1, events: [] }); } catch { badMacroCaught = true; }
eq("validateSingleMacro rejects unknown format", badMacroCaught, true);

let overflowCaught = false;
try {
  encodeEpomakerMacro(Array.from({ length: 130 }, () => ({ code: 4, down: true, delayMs: 10 })), 1);
} catch {
  overflowCaught = true;
}
eq("macro codec rejects >256 bytes", overflowCaught, true);

await drv.setMacro(2, testEvents, 3);
await drv.setMacro(14, [{ code: 0x28, down: true, delayMs: 15 }, { code: 0x28, down: false, delayMs: 15 }], 1);
const macrosAfter = await drv.getMacros();
eq("macros slot count", macrosAfter.count, 15);
eq("macro M3 readback", macrosAfter.slots[2], { slot: 2, repeat: 3, events: testEvents, bytesUsed: 16 });
eq("macro M15 readback", macrosAfter.slots[14].events.length, 2);
await drv.clearMacro(14);
eq("macro M15 cleared", (await drv.getMacros()).slots[14].events.length, 0);

// Device settings, Auto-OS (0x17/0x97), fnIndex (0x09/0x89), & separate BT/2.4G wireless sleep timers (0x11/0x91)
const dev0 = await drv.getDeviceSettings();
eq("device settings initial", dev0, {
  pollingRate: 8000,
  pollingRates: [8000, 4000, 2000, 1000, 500, 250, 125],
  osMode: "win",
  autoOs: false,
  fnIndex: 0,
  debounce: 3,
  antiGhosting: true,
  rtStability: 2,
  wasdSwap: false,
  switchType: 0,
  sleepTimers: { btSleepMin: 10, rf24SleepMin: 10, btDeepSleepMin: 30, rf24DeepSleepMin: 30 },
});
await drv.setDeviceSettings({
  osMode: "mac",
  autoOs: true,
  fnIndex: 2,
  debounce: 5,
  antiGhosting: false,
  rtStability: 3,
  wasdSwap: true,
  switchType: 2,
  sleepTimers: { btSleepMin: 3, rf24SleepMin: 15, btDeepSleepMin: 45, rf24DeepSleepMin: 60 },
});
const dev1 = await drv.getDeviceSettings();
eq("device tuning, autoOs, fnIndex & sleepTimers updated", {
  osMode: dev1.osMode,
  autoOs: dev1.autoOs,
  fnIndex: dev1.fnIndex,
  debounce: dev1.debounce,
  antiGhosting: dev1.antiGhosting,
  rtStability: dev1.rtStability,
  wasdSwap: dev1.wasdSwap,
  switchType: dev1.switchType,
  sleepTimers: dev1.sleepTimers,
}, {
  osMode: "mac",
  autoOs: true,
  fnIndex: 2,
  debounce: 5,
  antiGhosting: false,
  rtStability: 3,
  wasdSwap: true,
  switchType: 2,
  sleepTimers: { btSleepMin: 3, rf24SleepMin: 15, btDeepSleepMin: 45, rf24DeepSleepMin: 60 },
});
const pollRes = await drv.setDeviceSettings({ pollingRate: 4000 });
eq("polling rate signals reconnects", pollRes, { reconnects: true });
eq("polling rate updated", (await drv.getDeviceSettings()).pollingRate, 4000);

// JSON backup export & full import into a fresh MockG84Transport (including 5 RGB slots, Auto-OS, fnIndex, sleep timers & per-key switches)
await drv.setSwitchType(["w"], 4);
const backup = validateBackup(JSON.parse(JSON.stringify(await exportBackup(drv))));
eq("backup format & keyboardId", [backup.format, backup.version, backup.keyboardId], ["kaekey-backup", 1, def.id]);
eq("validateBackup accepts pre-rename viber-backup files", validateBackup({ ...backup, format: "viber-backup" }).format, "kaekey-backup");
eq("backup exported 5 per-key RGB slots", backup.keyColorSlots?.length, 5);
const tr2 = new MockG84Transport();
const drv2 = new EpomakerDriver(def, tr2, core, {
  sendDelayMs: 0, readDelayMs: 0, vendorSleepMs: 0, flashCommitMs: 0, livePacketDelayMs: 0,
});
await drv2.open();
const imp = await importBackup(drv2, backup);
eq("backup import no warnings & flags polling reconnect", [imp.warnings.length, imp.reconnects], [0, true]);
const ks2Imp = await drv2.getKeySettings();
eq("backup restored W actuation, deadzones, release & per-key switch", {
  actuation: ks2Imp.w.actuation,
  release: ks2Imp.w.release,
  topDeadzone: ks2Imp.w.topDeadzone,
  bottomDeadzone: ks2Imp.w.bottomDeadzone,
  wSwitch: ks2Imp.w.switchType,
  aSwitch: ks2Imp.a.switchType,
}, { actuation: 0.65, release: 0.9, topDeadzone: 0.25, bottomDeadzone: 0.35, wSwitch: 4, aSwitch: 2 });
eq("backup restored Ctrl+C, Macro, Media & Mouse on base keymap", {
  f1: (await drv2.getKeymap(0)).f1,
  f4: (await drv2.getKeymap(0)).f4,
  f7: (await drv2.getKeymap(0)).f7,
  f9: (await drv2.getKeymap(0)).f9,
}, { f1: 0x0106, f4: encodeMacroBind(2, 1), f7: 0x0300e9, f9: 0x010001 });
eq("backup restored per-key RGB slot 0 and slot 3", [
  (await drv2.getKeyColors(0)).w,
  (await drv2.getKeyColors(3)).esc,
], [[10, 20, 30], [200, 100, 50]]);
eq("backup restored macro M3", (await drv2.getMacros()).slots[2].events, testEvents);
const dev2 = await drv2.getDeviceSettings();
eq("backup restored tuning, autoOs, fnIndex, sleepTimers & pollingRate", {
  autoOs: dev2.autoOs,
  fnIndex: dev2.fnIndex,
  debounce: dev2.debounce,
  rtStability: dev2.rtStability,
  wasdSwap: dev2.wasdSwap,
  switchType: dev2.switchType,
  sleepTimers: dev2.sleepTimers,
  pollingRate: dev2.pollingRate,
}, {
  autoOs: true,
  fnIndex: 2,
  debounce: 5,
  rtStability: 3,
  wasdSwap: true,
  switchType: 2,
  sleepTimers: { btSleepMin: 3, rf24SleepMin: 15, btDeepSleepMin: 45, rf24DeepSleepMin: 60 },
  pollingRate: 4000,
});
await drv2.close();

// 2.4 GHz wireless dongle relay transport (0xF7 -> 0xF6 -> cmd -> 0xF7 -> 0xFC -> reply)
const kbWireless = new MockG84Transport();
const wire = new MockDongleWire(kbWireless);
const dongleTransport = new EpomakerDongleTransport(wire, { pollDelayMs: 0, stepDelayMs: 0, maxPolls: 10 });
await dongleTransport.open();
const drvWireless = new EpomakerDriver(def, dongleTransport, core, {
  sendDelayMs: 0, readDelayMs: 0, vendorSleepMs: 0, flashCommitMs: 0, livePacketDelayMs: 0,
  connectionLabel: "2.4 GHz wireless dongle",
});
await drvWireless.open();
eq("dongle relay info includes Connection & Device ID", [
  drvWireless.info().Connection, drvWireless.info()["Device ID"],
], ["2.4 GHz wireless dongle", "3703"]);
eq("dongle relay uses 0xF7, 0xF6, 0xFC handshake", [
  wire.log.includes(0xf7), wire.log.includes(0xf6), wire.log.includes(0xfc),
], [true, true, true]);
eq("dongle status tracks battery & online", [dongleTransport.status.online, dongleTransport.status.battery], [true, 88]);
wire.online = false;
let offlineErr = false;
try { await drvWireless.getProfiles(); } catch { offlineErr = true; }
eq("dongle relay throws clear error when keyboard sleeps/offline", offlineErr, true);
await drvWireless.close();

// LocalServerDriver endpoint & snake_case/camelCase mapping checks
const origFetch = globalThis.fetch;
const requests: { method: string; path: string; body: unknown }[] = [];
try {
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    const path = url.replace(/^http:\/\/local\.test\/api\//, "");
    const method = init?.method ?? "GET";
    const body = init?.body ? JSON.parse(String(init.body)) : undefined;
    requests.push({ method, path, body });
    const respond = (data: unknown) => new Response(JSON.stringify(data), { status: 200 });
    if (path === "connect") {
      return respond({
        connected: true,
        capabilities: ["actuation", "rapid_trigger", "deadzones", "rgb_effects", "rgb_side", "macros", "remap", "polling_rate", "os_mode"],
        info: { device_id: 3703 },
      });
    }
    if (path === "keys") {
      return respond({
        w: { actuation: 1.1, release: 1.2, rt: true, rt_press: 0.2, rt_release: 0.25, top_deadzone: 0.15, bottom_deadzone: 0.2, switch_type: 2 },
      });
    }
    if (path === "lighting") {
      return respond({
        settings: { on: true, effect: 20, brightness: 4, speed: 2, direction: false, option: 2, sleep_minutes: 5, static_color: 0, effect_color: 0, colors: [[255, 0, 0]], super_response: false },
        effects: ["Static", "Music Follow (Bars)", "Custom (per-key)"],
        custom_slots: 5,
        sleep_options: [0, 5],
        effect_directions: { 1: { kind: "variant", options: [{ value: 0, label: "Upright" }] } },
      });
    }
    if (path === "side-lighting") {
      return respond({
        settings: { on: true, effect: 1, brightness: 4, speed: 2, rainbow: false, color: [0, 255, 128] },
        effects: ["Static", "Wave"],
        static_effect: 0,
        always_rainbow: [4],
        min_brightness: 1,
        max_brightness: 4,
        max_speed: 3,
      });
    }
    if (path.startsWith("key-colors")) return respond({ w: [10, 20, 30] });
    if (path === "macros" && method === "GET") {
      return respond({
        count: 15,
        max_bytes: 256,
        slots: [{ slot: 0, repeat: 2, bytes_used: 12, events: [{ code: 4, down: true, delay_ms: 20 }] }],
      });
    }
    if (path === "device" && method === "GET") {
      return respond({
        polling_rate: 8000,
        os_mode: "win",
        auto_os: true,
        fn_index: 1,
        rt_stability: 2,
        switch_type: 3,
        sleep_timers: { bt_sleep_min: 5, rf24_sleep_min: 10, bt_deep_sleep_min: 30, rf24_deep_sleep_min: 45 },
      });
    }
    return respond({ ok: true });
  }) as typeof fetch;

  const ls = new LocalServerDriver(def, "epomaker:0", "http://local.test/api/");
  eq("LocalServerDriver epomaker switchTypes", ls.switchTypes, EPOMAKER_SWITCH_TYPES);
  await ls.open();
  const lsKeys = await ls.getKeySettings();
  eq("LocalServerDriver getKeySettings maps deadzones & switchType", lsKeys.w, {
    actuation: 1.1, rt: true, rtPress: 0.2, rtRelease: 0.25, release: 1.2, topDeadzone: 0.15, bottomDeadzone: 0.2, switchType: 2,
  });
  await ls.setDeadzones(["w"], { top: 0.1, bottom: 0.2, release: 0.9 });
  await ls.setSwitchType(["w"], 4);
  const lsLight = await ls.getLighting();
  eq("LocalServerDriver getLighting customSlots & effectDirections", [lsLight.customSlots, Boolean(lsLight.effectDirections?.[1])], [5, true]);
  const lsSide = await ls.getSideLighting();
  eq("LocalServerDriver getSideLighting", [lsSide.minBrightness, lsSide.alwaysRainbow, lsSide.settings.color], [1, [4], [0, 255, 128]]);
  await ls.setSideLighting({ on: false });
  await ls.getKeyColors(2);
  await ls.setKeyColors({ w: [1, 2, 3] }, 2);
  const lsMacros = await ls.getMacros();
  eq("LocalServerDriver getMacros", [lsMacros.count, lsMacros.maxBytes, lsMacros.slots[0].bytesUsed, lsMacros.slots[0].events[0].delayMs], [15, 256, 12, 20]);
  await ls.setMacro(0, [{ code: 4, down: true, delayMs: 15 }], 3);
  await ls.clearMacro(0);
  const lsDev = await ls.getDeviceSettings();
  eq("LocalServerDriver getDeviceSettings maps nested sleepTimers", [lsDev.autoOs, lsDev.fnIndex, lsDev.sleepTimers], [
    true, 1, { btSleepMin: 5, rf24SleepMin: 10, btDeepSleepMin: 30, rf24DeepSleepMin: 45 },
  ]);
  await ls.setDeviceSettings({ autoOs: false, fnIndex: 2, sleepTimers: { btSleepMin: 2, rf24SleepMin: 4, btDeepSleepMin: 20, rf24DeepSleepMin: 40 } });
  const devPost = requests.find((r) => r.method === "POST" && r.path === "device");
  eq("LocalServerDriver setDeviceSettings encodes nested sleep_timers", devPost?.body, {
    auto_os: false,
    fn_index: 2,
    sleep_timers: { bt_sleep_min: 2, rf24_sleep_min: 4, bt_deep_sleep_min: 20, rf24_deep_sleep_min: 40 },
  });
  const kcGet = requests.find((r) => r.method === "GET" && r.path === "key-colors?slot=2");
  const kcPost = requests.find((r) => r.method === "POST" && r.path === "key-colors");
  eq("LocalServerDriver multi-slot key-colors requests", [Boolean(kcGet), kcPost?.body], [true, { slot: 2, colors: { w: [1, 2, 3] } }]);
  await ls.close();
} finally {
  globalThis.fetch = origFetch;
}

// Switch catalogue & firmware LUT recommendation engine checks
eq("switch catalog includes 6 native + third-party switches", BUILTIN_SWITCH_CATALOG.filter((s) => s.origin === "native").length, 6);
eq("fluxTierOf categorizes low / medium / high", [fluxTierOf(480), fluxTierOf(620), fluxTierOf(750)], ["low", "medium", "high"]);
const owlab = BUILTIN_SWITCH_CATALOG.find((s) => s.id === "owlab-ti-he")!;
const owlabMatch = matchFirmwarePreset(owlab, owlab.nativePresetId);
eq("Owlab Ti HE funnels to Preset #1 (Magnetic Jade)", [owlabMatch.presetId, owlabMatch.quality], [1, "close"]);
const astrolink = BUILTIN_SWITCH_CATALOG.find((s) => s.id === "akko-astrolink")!;
const astroMatch = matchFirmwarePreset(astrolink, astrolink.nativePresetId);
eq("Akko Astrolink (480 Gs @ 1.6mm) funnels to Preset #4 (TTC Uranus)", [astroMatch.presetId, astroMatch.quality], [4, "close"]);
eq("Akko Astrolink shifts to Preset #5 (KOM) on a thin 1.2mm PCB", matchFirmwarePreset(astrolink, undefined, 1.2).presetId, 5);
const flipKom = BUILTIN_SWITCH_CATALOG.find((s) => s.id === "ttc-flip-king-kom")!;
eq("TTC Flip King KOM (480 Gs) funnels to Preset #4 (TTC Uranus)", matchFirmwarePreset(flipKom).presetId, 4);
const shortCustom = matchFirmwarePreset({ travelMm: 3.2, initFluxGs: 120, bottomFluxGs: 700, polarity: "S-down" });
eq("Short 3.2mm S-down custom switch emits deadzoneHint & polarityWarning", [Boolean(shortCustom.deadzoneHint), Boolean(shortCustom.polarityWarning)], [true, true]);

// Switch characteristic tiering, multi-facet filtering, sorting & physical section grouping
{
  eq("travelTierOf categorizes short / standard / long", [
    travelTierOf(3.2), travelTierOf(3.4), travelTierOf(3.6), travelTierOf(3.8),
  ], ["short", "standard", "standard", "long"]);
  eq("initialForceGf parses leading gf number or null", [
    initialForceGf("30–48 gf"), initialForceGf("36.5g / 50g"), initialForceGf(undefined), initialForceGf("custom"),
  ], [30, 36.5, null, null]);
  eq("forceTierOf categorizes light / medium / heavy / unknown", [
    forceTierOf("30–45 gf"), forceTierOf("35–50 gf"), forceTierOf("40–55 gf"), forceTierOf(undefined),
  ], ["light", "medium", "heavy", "unknown"]);

  // Multi-facet OR within same facet + AND across facets
  const thockyOrSilent = filterSwitches(BUILTIN_SWITCH_CATALOG, { sounds: ["thocky", "silent"] });
  eq("filterSwitches ORs multiple values within a facet", [
    thockyOrSilent.length > 0,
    thockyOrSilent.every((s) => s.sound === "thocky" || s.sound === "silent"),
    thockyOrSilent.some((s) => s.sound === "thocky") && thockyOrSilent.some((s) => s.sound === "silent"),
  ], [true, true, true]);

  const combined = filterSwitches(BUILTIN_SWITCH_CATALOG, {
    sounds: ["clacky", "thocky"],
    fluxTiers: ["high"],
    travelTiers: ["standard"],
  });
  eq("filterSwitches ANDs across distinct facets", [
    combined.length > 0,
    combined.every((s) => (s.sound === "clacky" || s.sound === "thocky") && fluxTierOf(s.bottomFluxGs) === "high" && travelTierOf(s.travelMm) === "standard"),
  ], [true, true]);

  // Preset ID filter & #N search
  const preset1Only = filterSwitches(BUILTIN_SWITCH_CATALOG, { presetIds: [1] });
  eq("filterSwitches filters by mapped firmware preset LUT", [
    preset1Only.some((s) => s.id === "owlab-ti-he"),
    preset1Only.every((s) => matchFirmwarePreset(s, s.nativePresetId).presetId === 1),
  ], [true, true]);
  const hashSearch = filterSwitches(BUILTIN_SWITCH_CATALOG, { search: "#4" });
  eq("filterSwitches search matches #N preset token", [
    hashSearch.some((s) => s.id === "ttc-flip-king-kom"),
    hashSearch.every((s) => matchFirmwarePreset(s, s.nativePresetId).presetId === 4),
  ], [true, true]);

  // Brand + origin + polarity filter
  const thirdPartyGateron = filterSwitches(BUILTIN_SWITCH_CATALOG, { origin: "third-party", brands: ["Gateron"], polarities: ["N-down"] });
  eq("filterSwitches combines origin, brand, and polarity", [
    thirdPartyGateron.length > 0,
    thirdPartyGateron.every((s) => s.origin === "third-party" && s.brand === "Gateron" && s.polarity === "N-down"),
  ], [true, true]);

  // Sorting by force-asc places lightest first and unspecified last
  const customNoForce = {
    ...BUILTIN_SWITCH_CATALOG[0],
    id: "custom-no-force",
    name: "Z-Custom",
    origin: "custom" as const,
    nativePresetId: undefined,
    forceRange: undefined,
  };
  const byForce = sortSwitches([...BUILTIN_SWITCH_CATALOG, customNoForce], "force-asc");
  eq("sortSwitches force-asc puts lightest first and unspecified force last", [
    (initialForceGf(byForce[0].forceRange) ?? 999) <= (initialForceGf(byForce[1].forceRange) ?? 999),
    byForce.at(-1)?.id,
  ], [true, "custom-no-force"]);

  // Physical section grouping across all 8 SwitchGroupBy modes
  const modes = ["origin", "preset", "sound", "flux", "travel", "force", "brand", "none"] as const;
  for (const mode of modes) {
    const groups = groupSwitches(BUILTIN_SWITCH_CATALOG, mode);
    const total = groups.reduce((acc, g) => acc + g.switches.length, 0);
    eq(`groupSwitches("${mode}") partitions all switches without loss or duplication`, total, BUILTIN_SWITCH_CATALOG.length);
  }
  const byOrigin = groupSwitches(BUILTIN_SWITCH_CATALOG, "origin");
  eq("groupSwitches('origin') separates Native and 3rd-Party into distinct sections", byOrigin.map((g) => g.id), ["origin-native", "origin-third-party"]);
  const byPreset = groupSwitches(BUILTIN_SWITCH_CATALOG, "preset");
  eq("groupSwitches('preset') creates one section per populated firmware LUT (#0..#5)", byPreset.length, 6);
  const byNone = groupSwitches(BUILTIN_SWITCH_CATALOG, "none");
  eq("groupSwitches('none') returns a single ungrouped section", byNone.length, 1);
  eq("groupSwitches on empty list returns []", groupSwitches([], "sound").length, 0);

  // Verified real-only HE switch database integrity, stock switches, Six Realms trio & PCB depth calibration
  const hexRe = /^#[0-9a-f]{6}$/i;
  const uniqueIds = new Set(BUILTIN_SWITCH_CATALOG.map((s) => s.id));
  eq("verified real-only third-party HE switch database has >= 100 unique switches with valid stem & housing hex colours", [
    THIRD_PARTY_SWITCHES.length >= 100,
    uniqueIds.size === BUILTIN_SWITCH_CATALOG.length,
    BUILTIN_SWITCH_CATALOG.every((s) => hexRe.test(s.color) && hexRe.test(s.housingColor ?? "")),
  ], [true, true, true]);

  // Ensure previously invented / MX-only mechanical switches are removed
  const removedFakeIds = [
    "cherry-mx-magnetic-red",
    "gateron-oil-king-he",
    "ttc-frozen-silent-he",
    "kailh-white-rain",
    "akko-cream-yellow-he",
    "hmx-cloud-he",
    "ttc-qinglong",
  ];
  eq(
    "removed fake / MX-only switches are absent from BUILTIN_SWITCH_CATALOG",
    removedFakeIds.every((id) => !uniqueIds.has(id)),
    true,
  );

  // Ensure newly added real HE switches are present with verified colorways
  const addedRealIds = [
    "hmx-crystal-he",
    "haimu-snow-silent-he",
    "akko-astroaim",
    "ttc-elf-king",
    "ttc-dragon-lord",
    "gateron-jade-sapphire",
    "gateron-black-lotus",
    "aeboards-raeds-he",
    "ur-studio-ice-ultra",
    "omnitype-heron-he",
    "keychron-ultra-fast-lime",
    "geon-raptor-he-v2",
  ];
  eq(
    "newly added real HE switches exist in BUILTIN_SWITCH_CATALOG",
    addedRealIds.every((id) => uniqueIds.has(id)),
    true,
  );
  const astrolinkColor = BUILTIN_SWITCH_CATALOG.find((s) => s.id === "akko-astrolink")!;
  const jadeAir = BUILTIN_SWITCH_CATALOG.find((s) => s.id === "gateron-jade-air")!;
  const komPom = BUILTIN_SWITCH_CATALOG.find((s) => s.id === "ttc-kom-pom")!;
  eq("verified colorway corrections (Astrolink navy/clear, Jade Air white/clear, KOM POM opaque purple)", [
    astrolinkColor.color, astrolinkColor.housingColor,
    jadeAir.color, jadeAir.housingColor,
    komPom.color, komPom.housingColor, komPom.translucent,
  ], ["#1e3a5f", "#e2e8f0", "#f8fafc", "#e2e8f0", "#a855f7", "#7e22ce", false]);

  // Every sound profile (incl. creamy) is populated and filterable
  for (const sp of ["thocky", "creamy", "clacky", "muted", "silent"] as const) {
    const list = filterSwitches(BUILTIN_SWITCH_CATALOG, { sounds: [sp] });
    eq(`sound profile "${sp}" is populated in switch catalog`, list.length > 0, true);
  }

  // Stock switches for each supported keyboard + board-aware recommended sort order + Outemu #0 binding
  const creamyJade = BUILTIN_SWITCH_CATALOG.find((s) => s.id === "epomaker-creamy-jade")!;
  const duskrise = BUILTIN_SWITCH_CATALOG.find((s) => s.id === "epomaker-duskrise")!;
  const wingChun = BUILTIN_SWITCH_CATALOG.find((s) => s.id === "leobog-wing-chun")!;
  eq("board stock switches (Creamy Jade, Duskrise, Wing Chun) are tagged for their keyboards", [
    Boolean(creamyJade?.stockFor?.includes("epomaker-g84-he-jis")),
    Boolean(duskrise?.stockFor?.includes("epomaker-g84-he-jis")),
    Boolean(wingChun?.stockFor?.includes("aula-win68-he-max")),
  ], [true, true, true]);
  eq("Epomaker Creamy Jade and Duskrise bind directly to Outemu Stock (#0)", [
    matchFirmwarePreset(creamyJade, creamyJade.nativePresetId, 1.6).presetId,
    matchFirmwarePreset(duskrise, duskrise.nativePresetId, 1.6).presetId,
  ], [0, 0]);
  const g84Sorted = sortSwitches(BUILTIN_SWITCH_CATALOG, "recommended", "epomaker-g84-he-jis");
  eq("sortSwitches('recommended', boardId) surfaces board stock switches right after native presets", [
    g84Sorted[6]?.id,
    g84Sorted[7]?.id,
  ], ["epomaker-creamy-jade", "epomaker-duskrise"]);

  // OFF Studio x TNT Six Realms trio + PCB thickness flux scaling
  const srSilent = BUILTIN_SWITCH_CATALOG.find((s) => s.id === "off-tnt-six-realms-silent")!;
  const srSilentPro = BUILTIN_SWITCH_CATALOG.find((s) => s.id === "off-tnt-six-realms-silent-pro")!;
  const srHifi = BUILTIN_SWITCH_CATALOG.find((s) => s.id === "off-tnt-six-realms-hifi")!;
  eq("Six Realms Silent & Silent Pro have transparent cyan-teal housings (and white stem on Silent Pro)", [
    srSilent.housingColor, srSilent.translucent,
    srSilentPro.housingColor, srSilentPro.translucent, srSilentPro.color,
  ], ["#0891b2", true, "#0891b2", true, "#f8fafc"]);
  eq("Six Realms trio maps to KOM (#5) at standard 1.6 mm PCB", [
    matchFirmwarePreset(srSilent, undefined, 1.6).presetId,
    matchFirmwarePreset(srSilentPro, undefined, 1.6).presetId,
    matchFirmwarePreset(srHifi, undefined, 1.6).presetId,
  ], [5, 5, 5]);
  eq("Six Realms Silent Pro shifts across #2 Jade Pro (1.2 mm), #5 KOM (1.6 mm), and #4 Uranus (1.85 mm)", [
    matchFirmwarePreset(srSilentPro, undefined, 1.2).presetId,
    matchFirmwarePreset(srSilentPro, undefined, 1.6).presetId,
    matchFirmwarePreset(srSilentPro, undefined, 1.85).presetId,
  ], [2, 5, 4]);
  eq("fluxScaleForPcb scales >1 for thin 1.2 mm, 1.0 at 1.6 mm, <1 for thick 2.0 mm", [
    fluxScaleForPcb(1.2) > 1.2,
    Math.abs(fluxScaleForPcb(1.6) - 1.0) < 1e-6,
    fluxScaleForPcb(2.0) < 0.85,
  ], [true, true, true]);

  // Live peak PCB depth estimator
  const estNeed = estimatePcbDepthFromPeak({ peakMm: 0.05, maxTravelMm: 3.3, activePresetId: 1, switchSpec: srSilentPro });
  const estSat = estimatePcbDepthFromPeak({ peakMm: 3.3, maxTravelMm: 3.3, activePresetId: 5, switchSpec: srSilentPro });
  const estStd = estimatePcbDepthFromPeak({ peakMm: 2.45, maxTravelMm: 3.3, activePresetId: 1, switchSpec: srSilentPro });
  const estThick = estimatePcbDepthFromPeak({ peakMm: 2.06, maxTravelMm: 3.3, activePresetId: 1, switchSpec: srSilentPro });
  eq("estimatePcbDepthFromPeak distinguishes need-press, saturated, standard 1.6 mm, and thick ~1.95 mm PCBs", [
    estNeed.status,
    estSat.status,
    estStd.status,
    Math.abs((estStd.estimatedPcbMm ?? 0) - 1.6) <= 0.05,
    estThick.status,
    (estThick.estimatedPcbMm ?? 0) >= 1.85 && (estThick.estimatedPcbMm ?? 0) <= 2.05,
    estThick.recommendedPresetId,
  ], ["need-press", "saturated", "ok", true, "ok", true, 4]);

  // Dynamic per-keyboard native switch profiles (Epomaker, AULA, and generic future boards)
  const epoCat = buildSwitchCatalog(EPOMAKER_SWITCH_TYPES);
  eq("buildSwitchCatalog(EPOMAKER_SWITCH_TYPES) preserves the 6 RY5088 presets and full 148-switch catalog", [
    epoCat.nativePresets.length,
    epoCat.allSwitches.length,
    drv.switchCatalog,
  ], [6, BUILTIN_SWITCH_CATALOG.length, true]);

  const aulaOpts = aulaSwitchOptions([11, 1, 2, 51]); // Yongchun, Jade Pro, TTC KOM RGB, Owlab Ti
  const aulaCat = buildSwitchCatalog(aulaOpts);
  const aulaIds = new Set(aulaCat.allSwitches.map((s) => s.id));
  eq("AULA dynamic catalog promotes reported firmware switches to native with zero duplicate IDs", [
    aulaCat.nativePresets.length,
    aulaCat.nativePresets.map((p) => p.catalogRefId),
    aulaCat.nativePresets[0]?.stockFor?.includes("aula-win68-he-max"),
    aulaIds.size === aulaCat.allSwitches.length,
    // Promoted switches are not duplicated in 3rd-party
    aulaCat.allSwitches.filter((s) => s.id === "leobog-wing-chun" || s.id === "owlab-ti-he" || s.id === "ttc-kom-rgb").length,
    // Non-native RY5088 presets (e.g. Outemu Stock, TTC Uranus) are demoted to 3rd-party so they stay selectable
    aulaCat.allSwitches.some((s) => s.id === "tp-native-0" && s.origin === "third-party"),
    aulaCat.allSwitches.some((s) => s.id === "tp-native-4" && s.origin === "third-party"),
  ], [4, ["leobog-wing-chun", "native-2", "ttc-kom-rgb", "owlab-ti-he"], true, true, 0, true, true]);

  // Matching against AULA's native presets uses AULA's curves (not hardcoded RY5088 #0..#5)
  const astroOnAula = matchFirmwarePreset(astrolink, undefined, 1.6, aulaCat.nativePresets);
  const creamyOnAula = matchFirmwarePreset(creamyJade, undefined, 1.6, aulaCat.nativePresets);
  const geonRaw = BUILTIN_SWITCH_CATALOG.find((s) => s.id === "geon-raw-he")!;
  const geonOnAula = matchFirmwarePreset(geonRaw, undefined, 1.6, aulaCat.nativePresets);
  const lekkerL45V2 = BUILTIN_SWITCH_CATALOG.find((s) => s.id === "lekker-l45-v2")!;
  const lekkerOnAula = matchFirmwarePreset(lekkerL45V2, undefined, 1.6, aulaCat.nativePresets);
  const aulaPresetGroups = groupSwitches(aulaCat.allSwitches, "preset", 1.6, aulaCat.nativePresets);
  eq("matchFirmwarePreset & groupSwitches adapt to AULA's native presets without RY5088 bias", [
    astroOnAula.presetId,  // 90->480 Gs -> #0 Leobog Wing Chun (90->480 Gs)
    geonOnAula.presetId,   // 160->720 Gs -> #1 Jade Pro (120->700 Gs)
    creamyOnAula.presetId, // 95->580 Gs -> #2 TTC KOM RGB (95->560 Gs), NOT forced to #0
    lekkerOnAula.presetId, // 100->750 Gs -> #3 Owlab Ti HE (120->750 Gs)
    aulaPresetGroups.reduce((acc, g) => acc + g.switches.length, 0),
    hexRe.test(presetAccentColor(0, aulaCat.nativePresets)),
  ], [0, 1, 2, 3, aulaCat.allSwitches.length, true]);

  // Generic future keyboard reporting switch options by plain name + unknown custom OEM switch
  const futureNatives = resolveNativePresets([
    { id: 0, name: "Wooting Lekker L45 V2" },
    { id: 1, name: "Custom OEM Magnet", travel: "3.6 mm", flux: "100->620 Gs", color: "#38bdf8" },
  ]);
  eq("resolveNativePresets auto-links known switches by name and parses specs for unknown OEM switches", [
    futureNatives[0].catalogRefId,
    futureNatives[0].bottomFluxGs,
    futureNatives[1].name,
    futureNatives[1].travelMm,
    futureNatives[1].initFluxGs,
    futureNatives[1].bottomFluxGs,
    futureNatives[1].color,
  ], ["lekker-l45-v2", 750, "Custom OEM Magnet", 3.6, 100, 620, "#38bdf8"]);
}


// Cooperative AbortSignal cancellation during multi-page reads (tab-switch responsiveness)
{
  const ac = new AbortController();
  const sentBefore = tr.sent.length;
  let queriesSeen = 0;
  const origSend = tr.sendFeature.bind(tr);
  tr.sendFeature = async (pkt: Uint8Array) => {
    queriesSeen += 1;
    if (queriesSeen === 3) ac.abort(); // abort mid-way through 60-page getMacros()
    return origSend(pkt);
  };
  let abortedName = "";
  try {
    await drv.getMacros(ac.signal);
  } catch (e) {
    abortedName = (e as Error).name;
  } finally {
    tr.sendFeature = origSend;
  }
  eq("aborted getMacros rejects with AbortError", abortedName, "AbortError");
  eq("aborted getMacros stops immediately instead of sending all 60 pages", tr.sent.length - sentBefore, 3);
  const lightingAfterAbort = await drv.getLighting();
  eq("driver queue stays healthy for getLighting immediately after aborted getMacros", lightingAfterAbort.effects.length > 0, true);
}

// Close restores live lighting if still active
await drv.rgbLiveSet({ esc: [255, 255, 255] });
await drv.close();
eq("close restores saved lighting", [tr.sent.at(-1)![0], tr.sent.at(-1)![1]], [0x07, KEY_LIGHT_MODE.wave]);
eq("transport closed", tr.closed, true);

// Release failure is retryable until close, which always retires the session.
{
  const t = new MockG84Transport();
  const d = new EpomakerDriver(def, t, core, { sendDelayMs: 0, readDelayMs: 0, vendorSleepMs: 0, livePacketDelayMs: 0 });
  await d.open();
  await d.rgbLiveSet({ a: [1, 2, 3] });
  const send = t.sendFeature.bind(t);
  let releases = 0, closes = 0;
  t.sendFeature = async () => { releases++; throw new Error("restore failed"); };
  await throws("explicit release reports failure", () => d.rgbLiveRelease());
  t.sendFeature = send;
  await d.rgbLiveRelease();
  eq("explicit release can retry", t.keyLight[1], KEY_LIGHT_MODE.alwaysOn);
  await d.rgbLiveSet({ a: [4, 5, 6] });
  t.sendFeature = async () => { releases++; throw new Error("restore failed"); };
  t.close = async () => { closes++; throw new Error("secondary close failure"); };
  const outcomes = await Promise.allSettled([d.close(), d.close()]);
  eq("concurrent close preserves first failure", outcomes.map(r => r.status === "rejected" && r.reason.message),
    ["restore failed", "restore failed"]);
  eq("subsequent close is harmless", await d.close().then(() => true, () => false), true);
  eq("only one final restore and one transport close", [releases, closes], [2, 1]);
}

// An unanswered feature read must not prevent teardown from restoring the lights.
{
  const t = new MockG84Transport();
  const d = new EpomakerDriver(def, t, core, { sendDelayMs: 0, readDelayMs: 0, vendorSleepMs: 0, livePacketDelayMs: 0 });
  await d.open();
  await d.rgbLiveSet({ a: [1, 2, 3] });
  let reply!: (packet: Uint8Array) => void;
  t.receiveFeature = () => new Promise(resolve => { reply = resolve; });
  const reads = Promise.allSettled([d.getKeySettings(), d.getLighting()]);
  await new Promise(resolve => setImmediate(resolve));
  const before = t.sent.length;
  await d.close();
  eq("hung read and queued operation both aborted", (await reads).map(r => r.status === "rejected" && r.reason.name),
    ["AbortError", "AbortError"]);
  reply(new Uint8Array(64));
  await new Promise(resolve => setImmediate(resolve));
  eq("late feature result cannot resume the old session", [t.closed, t.sent.length - before, t.keyLight[1]],
    [true, 1, KEY_LIGHT_MODE.alwaysOn]);
  await throws("closed driver cannot start a frame", () => d.rgbLiveSet({ a: [1, 2, 3] }));
}

{
  const t = new MockG84Transport();
  const d = new EpomakerDriver(def, t, core, { sendDelayMs: 0, readDelayMs: 0, vendorSleepMs: 60_000 });
  await d.open();
  const frame = d.rgbLiveSet({ a: [1, 2, 3] }).catch(e => e.name);
  await new Promise(resolve => setImmediate(resolve));
  eq("takeover sent before interrupted settle delay", t.keyLight[1], KEY_LIGHT_MODE.screenColor);
  await d.close();
  eq("closing during takeover cancels delay and restores lighting", [await frame, t.keyLight[1]], ["AbortError", KEY_LIGHT_MODE.alwaysOn]);
}

// 2.4 GHz dongle stale-reply recovery when replyReady=1 blocks canSend=0
{
  let statusPolls = 0;
  let releasedStale = 0;
  let relayedCmd = 0;
  let nextReply = new Uint8Array(64);
  const staleInner: FeatureReportTransport & { open(): Promise<void> } = {
    async open() {},
    async close() {},
    async sendFeature(pkt: Uint8Array) {
      if (pkt[0] === 0xf7) {
        statusPolls += 1;
        const r = new Uint8Array(64);
        r[3] = 0; // online
        r[1] = 85; // 85% battery
        if (statusPolls === 1) {
          r[0] = 1; // stale replyReady=1
          r[5] = 0; // canSend=0 (blocked by stale reply)
        } else {
          r[0] = 0;
          r[5] = 1; // unblocked after drain
        }
        nextReply = r;
      } else if (pkt[0] === 0xfc) {
        releasedStale += 1;
        nextReply = new Uint8Array(64);
      } else if (pkt[0] !== 0xf6) {
        relayedCmd = pkt[0];
      }
    },
    async receiveFeature() {
      return nextReply;
    },
  };
  const dTr = new EpomakerDongleTransport(staleInner, { pollDelayMs: 0, stepDelayMs: 0, maxPolls: 5 });
  await dTr.sendFeature(new Uint8Array([0x87, ...new Array(63).fill(0)]));
  eq("dongle drains stale replyReady before sending next command", [releasedStale, relayedCmd], [1, 0x87]);
}

// 0x3151:0x5038 SPI-forward 2.4 GHz dongle mode (no 0xF6 select, byte[3]=charging, 0xFC cached read)
{
  const spiEntry = def.usb?.find((u) => u.vid === 0x3151 && u.pid === 0x5038);
  eq("G84 HE JIS definition includes 0x3151:0x5038 SPI 2.4G dongle", [spiEntry?.usagePage, spiEntry?.usage, spiEntry?.dongle], [0xffff, 2, "spi"]);

  const kbSpi = new MockG84Transport();
  let replyReady = false;
  let pendingReply = new Uint8Array(64);
  let nextRead = new Uint8Array(64);
  let fcCalls = 0;
  const spiCmds: number[] = [];
  let spiBattery = 74;
  let spiCharging = 1;
  const spiWire: FeatureReportTransport & { open(): Promise<void> } = {
    async open() {},
    async close() { await kbSpi.close(); },
    async sendFeature(pkt: Uint8Array) {
      const cmd = pkt[0];
      spiCmds.push(cmd);
      if (cmd === 0xf6) throw new Error("SPI dongle must not send 0xF6 relay select");
      if (cmd === 0xf7) {
        let sum = 0;
        for (let i = 0; i < 7; i++) sum += pkt[i];
        if (pkt[7] !== ((255 - (sum & 0xff)) & 0xff)) throw new Error("bad 0xF7 Bit7 checksum");
        const r = new Uint8Array(64);
        r[0] = replyReady ? 1 : 0;
        r[1] = spiBattery;
        r[3] = spiCharging; // kb_charging (must NOT be treated as offline!)
        r[4] = 1;  // online/alive
        r[5] = 1;  // rf_ready
        r[6] = 1;  // dongle_alive
        nextRead = r;
        return;
      }
      if (cmd === 0xfc) {
        fcCalls += 1;
        if (fcCalls === 1) {
          // Simulate cache-not-ready echo of 0xFC on first read; transport must retry.
          nextRead = new Uint8Array([0xfc, ...new Array(63).fill(0)]);
        } else {
          nextRead = pendingReply.slice();
          replyReady = false;
        }
        return;
      }
      await kbSpi.sendFeature(pkt);
      pendingReply = await kbSpi.receiveFeature();
      replyReady = true;
    },
    async receiveFeature() {
      return nextRead.slice();
    },
  };
  const spiTr = new EpomakerDongleTransport(spiWire, { mode: "spi", pollDelayMs: 0, stepDelayMs: 0, maxPolls: 10 });
  const drvSpi = new EpomakerDriver(def, spiTr, core, {
    sendDelayMs: 0, readDelayMs: 0, vendorSleepMs: 0, flashCommitMs: 0, livePacketDelayMs: 0,
    connectionLabel: "2.4 GHz wireless dongle",
  });
  await spiTr.open();
  await drvSpi.open();
  eq("wireless flag distinguishes wired vs 2.4 GHz dongle", [drv.wireless, drvSpi.wireless], [false, true]);
  eq("SPI 2.4G dongle opens cleanly when charging (reply[3]=1) and reads Device ID", [
    drvSpi.info()["Device ID"], drvSpi.info().Battery, spiCmds.includes(0xf6),
  ], ["3703", "74% (charging)", false]);
  eq("SPI 2.4G dongle retries when 0xFC echo is returned before cached reply", fcCalls >= 2, true);
  spiBattery = 92;
  spiCharging = 0;
  await drvSpi.refreshStatus();
  eq("refreshStatus() updates wireless battery/charging via dongle-local 0xF7", drvSpi.info().Battery, "92%");
  await drvSpi.close();
}

// Smart key selection groups, matchingSettingKeys & per-key RGB zone templates
{
  const groups = keyGroupsFor(def);
  const byId = Object.fromEntries(groups.map((g) => [g.id, g.keys]));
  eq("keyGroupsFor produces WASD (4), Arrows (4), Alphas (26), Numbers (10), F-row (12)", [
    byId.wasd?.length,
    byId.arrows?.length,
    byId.alphas?.length,
    byId.numbers?.length,
    byId.frow?.length,
  ], [4, 4, 26, 10, 12]);
  eq("keyGroupsFor modifiers includes JIS keys (muhenkan/henkan/kana)", [
    byId.modifiers?.includes("muhenkan"),
    byId.modifiers?.includes("henkan"),
    byId.modifiers?.includes("kana"),
  ], [true, true, true]);

  const sampleSettings = {
    w: { actuation: 0.4, release: 0.4, rt: true, rtPress: 0.1, rtRelease: 0.1, topDeadzone: 0.1, bottomDeadzone: 0.1, switchType: 1 },
    a: { actuation: 0.4, release: 0.4, rt: true, rtPress: 0.1, rtRelease: 0.1, topDeadzone: 0.1, bottomDeadzone: 0.1, switchType: 1 },
    s: { actuation: 1.5, release: 1.5, rt: false, rtPress: 0.2, rtRelease: 0.2, topDeadzone: 0.1, bottomDeadzone: 0.1, switchType: 1 },
    d: { actuation: 0.4, release: 0.4, rt: true, rtPress: 0.2, rtRelease: 0.2, topDeadzone: 0.1, bottomDeadzone: 0.1, switchType: 4 },
  };
  eq("matchingSettingKeys switch scope", matchingSettingKeys(sampleSettings, "w", "switch").sort(), ["a", "s", "w"]);
  eq("matchingSettingKeys rt scope", matchingSettingKeys(sampleSettings, "w", "rt").sort(), ["a", "w"]);
  eq("matchingSettingKeys actuation scope", matchingSettingKeys(sampleSettings, "w", "actuation").sort(), ["a", "d", "w"]);
  eq("matchingSettingKeys all scope", matchingSettingKeys(sampleSettings, "w", "all").sort(), ["a", "w"]);

  const totalKeys = def.layout.flat().length;
  const accent: [number, number, number] = [124, 92, 255];
  const tplWasd = buildZoneTemplate(def, "wasd", accent, sampleSettings);
  const tplGaming = buildZoneTemplate(def, "gaming", accent, sampleSettings);
  const tplMods = buildZoneTemplate(def, "modifiers", accent, sampleSettings);
  const tplTwoTone = buildZoneTemplate(def, "two-tone", accent, sampleSettings);
  const tplHeatmap = buildZoneTemplate(def, "heatmap", accent, sampleSettings);
  const tplClear = buildZoneTemplate(def, "clear", accent, sampleSettings);

  eq("all zone templates populate every key on the board", [
    Object.keys(tplWasd).length,
    Object.keys(tplGaming).length,
    Object.keys(tplMods).length,
    Object.keys(tplTwoTone).length,
    Object.keys(tplHeatmap).length,
    Object.keys(tplClear).length,
  ], [totalKeys, totalKeys, totalKeys, totalKeys, totalKeys, totalKeys]);
  eq("wasd template highlights WASD with exact accent and dims other keys", [
    tplWasd.w, tplWasd.a, JSON.stringify(tplWasd.k) !== JSON.stringify(accent),
  ], [accent, accent, true]);
  eq("gaming template separates WASD, gaming abilities, and background", [
    tplGaming.w,
    JSON.stringify(tplGaming.q) !== JSON.stringify(tplGaming.w),
    JSON.stringify(tplGaming.q) !== JSON.stringify(tplGaming.p),
  ], [accent, true, true]);
  eq("modifiers template highlights esc/f1 and dims alpha keys", [
    tplMods.esc, tplMods.f1, JSON.stringify(tplMods.a) !== JSON.stringify(accent),
  ], [accent, accent, true]);
  eq("two-tone template transitions left-to-right across the board",
    JSON.stringify(tplTwoTone.esc) !== JSON.stringify(tplTwoTone.bksp), true);
  eq("heatmap template colours shallow key (w=0.4mm) warmer than deep key (s=1.5mm)",
    tplHeatmap.w[0] > tplHeatmap.s[0], true);
  eq("clear template sets all keys to [0, 0, 0]", [tplClear.w, tplClear.esc], [[0, 0, 0], [0, 0, 0]]);
}

// One-click cloneProfile (Profile 0 -> Profile 2 without macro/device writes or USB reconnect)
{
  const trClone = new MockG84Transport();
  const drvClone = new EpomakerDriver(def, trClone, core, {
    sendDelayMs: 0, readDelayMs: 0, vendorSleepMs: 0, flashCommitMs: 0, livePacketDelayMs: 0,
  });
  await drvClone.open();
  await drvClone.setActiveProfile(1); // start on a different profile than source=0
  trClone.sent = [];

  const steps: string[] = [];
  const res = await cloneProfile(drvClone, 0, 2, (s) => steps.push(s));
  eq("cloneProfile returns no warnings and no reconnects", res, { warnings: [], reconnects: false });
  eq("cloneProfile leaves target profile active", (await drvClone.getProfiles()).active, 2);

  const profileSwitches = trClone.sent.filter((p) => p[0] === 0x04).map((p) => p[1]);
  eq("cloneProfile switches to source (0) then target (2)", profileSwitches, [0, 2]);
  const touchedMacros = trClone.sent.some((p) => p[0] === 0x0b || p[0] === 0x8b);
  const touchedFnLayers = trClone.sent.some((p) => p[0] === 0x10 || p[0] === 0x90);
  const wroteGlobalDevice = trClone.sent.some((p) => [0x03, 0x06, 0x09, 0x11, 0x17].includes(p[0]));
  const wroteProfileRgb = trClone.sent.some((p) => p[0] === 0x0c) && trClone.sent.some((p) => p[0] === 0x07);
  eq("cloneProfile skips global macros, Fn layers & global device/sleep writes while copying profile lighting", [
    touchedMacros, touchedFnLayers, wroteGlobalDevice, wroteProfileRgb,
  ], [false, false, false, true]);
  eq("cloneProfile reports progress steps", steps.length >= 4, true);

  let sameProfileErr = false;
  try { await cloneProfile(drvClone, 1, 1); } catch { sameProfileErr = true; }
  eq("cloneProfile rejects cloning a profile onto itself", sameProfileErr, true);
  await drvClone.close();
}

// Review regression suite: live-RGB profile switch, stuck screenColor, release restore, btSleep preservation,
// layer-0 remap clearing stale MT/DKS mode, upfront validation, deferred Combo Burst unmark, NaN & macro guards.
{
  const trRev = new MockG84Transport();
  const drvRev = new EpomakerDriver(def, trRev, core, {
    sendDelayMs: 0, readDelayMs: 0, vendorSleepMs: 0, flashCommitMs: 0, livePacketDelayMs: 0,
  });
  await drvRev.open();

  // 1. Live RGB takeover releases outgoing profile before switching profiles, and recovers from stuck screenColor
  await drvRev.setLighting({ effect: 3, brightness: 4, speed: 2 });
  await drvRev.rgbLiveSet({ w: [255, 0, 0] });
  trRev.sent = [];
  await drvRev.setActiveProfile(2);
  const idxRestore = trRev.sent.findIndex((p) => p[0] === 0x07 && p[1] === KEY_LIGHT_MODE.wave);
  const idxSwitch = trRev.sent.findIndex((p) => p[0] === 0x04 && p[1] === 2);
  eq("setActiveProfile releases live RGB on outgoing profile before switching", [idxRestore >= 0, idxSwitch > idxRestore], [true, true]);
  trRev.sent = [];
  await drvRev.setLighting({ effect: 1, brightness: 3 });
  eq("setLighting on new profile writes 0x07 directly instead of updating stale savedLighting", trRev.sent.some((p) => p[0] === 0x07), true);

  // Stuck screenColor (mode 21) recovery on reconnect/F5
  trRev.keyLight[1] = KEY_LIGHT_MODE.screenColor;
  await drvRev.rgbLiveSet({ a: [0, 255, 0] });
  await drvRev.rgbLiveRelease();
  eq("rgbLiveRelease recovers to a real effect when hardware started stuck in screenColor", trRev.keyLight[1] !== KEY_LIGHT_MODE.screenColor, true);

  // 2. importBackup overwrites an existing custom release point even when backup has release === actuation
  await drvRev.setActuation(["w"], 0.5); // actuation=0.5, release=0.5
  const snapEqualRel = await exportBackup(drvRev, undefined, { includeMacros: false, includeDevice: false, perProfileOnly: true });
  await drvRev.setActuation(["w"], 1.0);
  await drvRev.setDeadzones(["w"], { release: 2.5 });
  eq("target has custom release=2.5 before import", (await drvRev.getKeySettings()).w.release, 2.5);
  await importBackup(drvRev, snapEqualRel);
  const afterImp = (await drvRev.getKeySettings()).w;
  eq("importBackup overwrites custom release=2.5 back to 0.5", [afterImp.actuation, afterImp.release], [0.5, 0.5]);

  // 3. setLighting({ sleepMinutes }) preserves a distinct custom btSleepMin
  await drvRev.setDeviceSettings({ sleepTimers: { btSleepMin: 2, rf24SleepMin: 10 } });
  await drvRev.setLighting({ sleepMinutes: 5 });
  const devSleep = (await drvRev.getDeviceSettings()).sleepTimers;
  eq("setLighting sleepMinutes updates rf24SleepMin without clobbering distinct btSleepMin", [
    devSleep?.btSleepMin, devSleep?.rf24SleepMin,
  ], [2, 5]);

  // 4. Upfront validation: invalid setKeymap key & invalid setDeviceSettings pollingRate send zero HID writes
  trRev.sent = [];
  let badKeymapCaught = false;
  try { await drvRev.setKeymap(0, { w: 4, nonexistent_key: 5 }); } catch { badKeymapCaught = true; }
  eq("setKeymap validates all keys before sending any HID packet", [badKeymapCaught, trRev.sent.length], [true, 0]);

  trRev.sent = [];
  let badPollCaught = false;
  try { await drvRev.setDeviceSettings({ debounce: 7, pollingRate: 9999 }); } catch { badPollCaught = true; }
  eq("setDeviceSettings validates pollingRate before writing debounce", [badPollCaught, trRev.sent.length], [true, 0]);

  // 5. Deferred Combo Burst unmark: failed clearAdvancedKey must not lose localStorage Combo Burst marker
  await drvRev.setAdvancedKey({ type: "combo_burst", key: "q", codes: [4, 5] });
  const origSendRev = trRev.sendFeature.bind(trRev);
  trRev.sendFeature = async (pkt: Uint8Array) => {
    if (pkt[0] === 0x0a) throw new Error("simulated RF failure");
    return origSendRev(pkt);
  };
  let clearFailed = false;
  try { await drvRev.clearAdvancedKey("q"); } catch { clearFailed = true; }
  trRev.sendFeature = origSendRev;
  const advAfterFail = await drvRev.getAdvancedKeys();
  eq("failed clearAdvancedKey preserves 2-key Combo Burst marker", [
    clearFailed,
    advAfterFail.some((a) => a.type === "combo_burst" && a.key === "q"),
  ], [true, true]);

  // 6. Remapping layer 0 over an existing Mod-Tap resets stale keyMode to normal (preserving RT)
  await drvRev.setRapidTrigger(["e"], { enabled: true, press: 0.15, release: 0.15 });
  await drvRev.setAdvancedKey({ type: "mod_tap", key: "e", hold: 0xe0, tap: 0x08, holdMs: 200 });
  eq("mod_tap active on E before remap", (await drvRev.getAdvancedKeys()).some((a) => a.type === "mod_tap" && a.key === "e"), true);
  await drvRev.setKeymap(0, { e: 0x0106 }); // Ctrl+C
  const eSlot = def.layout.flat().find((k) => k.id === "e")!.slot as number;
  eq("layer-0 remap clears stale MT keyMode while keeping RT enabled", [
    core.modeAdv(trRev.keyMode[eSlot]),
    core.modeRt(trRev.keyMode[eSlot]),
    (await drvRev.getAdvancedKeys()).some((a) => a.key === "e"),
  ], [MAG_MODE.normal, true, false]);

  // 7. Non-finite (NaN) inputs are rejected before sending any HID writes
  trRev.sent = [];
  const nanChecks = await Promise.all([
    drvRev.setActuation(["w"], Number.NaN).then(() => false, () => true),
    drvRev.setDeadzones(["w"], { release: Number.NaN }).then(() => false, () => true),
    drvRev.setSwitchType(["w"], Number.NaN).then(() => false, () => true),
    drvRev.setRapidTrigger(["w"], { enabled: true, press: Number.NaN }).then(() => false, () => true),
    drvRev.setLighting({ brightness: Number.NaN }).then(() => false, () => true),
    drvRev.setSideLighting({ speed: Number.NaN }).then(() => false, () => true),
    drvRev.setDeviceSettings({ debounce: Number.NaN }).then(() => false, () => true),
  ]);
  eq("all NaN driver calls throw without writing to hardware", [
    nanChecks.every(Boolean),
    trRev.sent.length,
  ], [true, 0]);

  // 8. Macro codec & validator reject >0xff keycodes instead of truncating (& 0xff)
  let wideEncCaught = false;
  try { encodeEpomakerMacro([{ code: 0x0300e9, down: true, delayMs: 20 }], 1); } catch { wideEncCaught = true; }
  let wideComboEncCaught = false;
  try { encodeEpomakerMacro([{ code: 0x0106, down: true, delayMs: 20 }], 1); } catch { wideComboEncCaught = true; }
  let wideValCaught = false;
  try {
    validateSingleMacro({
      format: "viber-macro",
      version: 1,
      repeat: 1,
      events: [{ code: 0x0106, down: true, delayMs: 20 }],
    });
  } catch { wideValCaught = true; }
  eq("macro encoder and validator reject wide (>0xff) keycodes", [
    wideEncCaught, wideComboEncCaught, wideValCaught,
  ], [true, true, true]);

  await drvRev.close();
}

// ---- RY5088 SUBOP 252 (switch type) deep-sleep staging buffer regression tests ----
{
  const trSw = new MockG84Transport();
  const makeDrv = () => new EpomakerDriver(def, trSw, core, {
    sendDelayMs: 0, readDelayMs: 0, vendorSleepMs: 0, flashCommitMs: 0, livePacketDelayMs: 0,
  });

  // Session 1: assign Jade Pro (#2) to the entire keyboard
  const drv1 = makeDrv();
  await drv1.open();
  await drv1.setSwitchType(drv1.keyIds, 2);
  await drv1.close();

  // Keyboard enters deep sleep / power cycles: staging RAM is zeroed while flash keeps active table
  trSw.simulateDeepSleep();

  // Session 2: new Kaekey session changes only WASD to TTC Magneto (#5)
  const drv2 = makeDrv();
  await drv2.open();
  const ksBefore = await drv2.getKeySettings();
  eq("new session after deep sleep reads saved switches from flash", [
    ksBefore.esc.switchType, ksBefore.w.switchType, ksBefore.space.switchType,
  ], [2, 2, 2]);

  await drv2.setSwitchType(["w", "a", "s", "d"], 5);
  const ksAfterPartial = await drv2.getKeySettings();
  const otherKeysAllKept = drv2.keyIds
    .filter((id) => !["w", "a", "s", "d"].includes(id))
    .every((id) => ksAfterPartial[id].switchType === 2);
  eq("partial setSwitchType after deep sleep preserves all other keys' switches", [
    ksAfterPartial.w.switchType,
    ksAfterPartial.a.switchType,
    ksAfterPartial.s.switchType,
    ksAfterPartial.d.switchType,
    otherKeysAllKept,
  ], [5, 5, 5, 5, true]);

  // Deep sleep again, then reset only W back to Outemu (#0)
  trSw.simulateDeepSleep();
  await drv2.setSwitchType(["w"], 0);
  const ksAfterZero = await drv2.getKeySettings();
  eq("resetting one key to preset #0 after deep sleep keeps all other keys intact", [
    ksAfterZero.w.switchType,
    ksAfterZero.a.switchType,
    ksAfterZero.esc.switchType,
    ksAfterZero.space.switchType,
  ], [0, 5, 2, 2]);

  // Mid-batch write failure leaves an uncommitted value in staging RAM for W (active is #0);
  // the next setSwitchType must resync zero slots so W doesn't resurrect the uncommitted preset.
  const origSendSw = trSw.sendFeature.bind(trSw);
  let switchWrites = 0;
  trSw.sendFeature = async (pkt: Uint8Array) => {
    if (pkt[0] === 0x65 && pkt[1] === SUBOP.switchType) {
      switchWrites += 1;
      if (switchWrites === 2) throw new Error("simulated RF drop mid-batch");
    }
    return origSendSw(pkt);
  };
  let midBatchFailed = false;
  try { await drv2.setSwitchType(["w", "a"], 4); } catch { midBatchFailed = true; }
  trSw.sendFeature = origSendSw;
  // W is still 0 in active flash, but staging RAM now has dirty uncommitted byte on first slot written
  const wSlot = def.layout.flat().find((k) => k.id === "w")!.slot as number;
  trSw.switchTypeStaging[wSlot] = 4; // guarantee dirty staging byte on W
  await drv2.setSwitchType(["space"], 3);
  const ksAfterRecover = await drv2.getKeySettings();
  eq("post-error setSwitchType resyncs zero slots and prevents stale staging leak", [
    midBatchFailed,
    ksAfterRecover.w.switchType,
    ksAfterRecover.space.switchType,
    ksAfterRecover.esc.switchType,
  ], [true, 0, 3, 2]);

  // Switch calibration is stored in one global RY5088 flash sector shared across all profiles:
  // switching profiles does NOT require re-staging zero slots when staging is already in sync.
  const before = trSw.sent.length;
  await drv2.setActiveProfile(1);
  await drv2.setSwitchType(["esc"], 1);
  const staged = trSw.sent.slice(before).filter((p) => p[0] === 0x65 && p[1] === SUBOP.switchType).length;
  const nonZero = Object.values(await drv2.getKeySettings()).filter((k) => k.switchType !== 0).length;
  eq("partial setSwitchType skips zero slots once staging is synced (even across profile switch)", staged, nonZero);

  // Fresh session after an uncommitted staging write (e.g. from another host/aborted batch):
  // first partial write re-stages zero slots so stale staging bytes cannot leak.
  const drvFresh = makeDrv();
  await drvFresh.open();
  trSw.switchTypeStaging[wSlot] = 2; // W is 0 in active flash, dirty in staging RAM
  const beforeFresh = trSw.sent.length;
  await drvFresh.setSwitchType(["esc"], 1);
  const freshWrites = trSw.sent.slice(beforeFresh).filter((p) => p[0] === 0x65 && p[1] === SUBOP.switchType);
  const ksAfterFresh = await drvFresh.getKeySettings();
  eq("first partial setSwitchType in a new session resyncs zero slots and commits on a non-zero slot", [
    ksAfterFresh.w.switchType,
    ksAfterFresh.esc.switchType,
    ksAfterFresh.space.switchType,
    freshWrites.at(-1)?.[4],
    (freshWrites.at(-1)?.[8] ?? 0) > 0,
  ], [0, 1, 3, 1, true]);
  await drvFresh.close();

  // cloneProfile skips redundant SUBOP 252 writes when driver.switchesGlobal is true
  const beforeClone = trSw.sent.length;
  await cloneProfile(drv2, 1, 0);
  const cloneSwitchWrites = trSw.sent.slice(beforeClone).filter((p) => p[0] === 0x65 && p[1] === SUBOP.switchType).length;
  eq("cloneProfile skips rewriting global switch types on Epomaker", cloneSwitchWrites, 0);
  trSw.profile = 0;

  // Transient busy 0xE5 echo on sub_op=252 retries and succeeds
  let echoLeft = 2;
  trSw.sendFeature = async (pkt: Uint8Array) => {
    if (pkt[0] === 0xe5 && pkt[1] === SUBOP.switchType && pkt[3] === 0 && echoLeft > 0) {
      echoLeft -= 1;
      // Echo our own 0xE5 request verbatim like busy RY5088 firmware
      trSw.sent.push(pkt.slice());
      (trSw as unknown as { lastReply: Uint8Array }).lastReply = pkt.slice();
      return;
    }
    return origSendSw(pkt);
  };
  await drv2.setSwitchType(["esc"], 1);
  trSw.sendFeature = origSendSw;
  const ksAfterTransientEcho = await drv2.getKeySettings();
  eq("transient 0xE5 busy echo retries cleanly without corrupting switches", [
    echoLeft,
    ksAfterTransientEcho.esc.switchType,
    ksAfterTransientEcho.space.switchType,
    ksAfterTransientEcho.a.switchType,
  ], [0, 1, 3, 5]);

  // Persistent 0xE5 echo aborts setSwitchType before sending any 0x65 writes
  trSw.sent = [];
  trSw.sendFeature = async (pkt: Uint8Array) => {
    if (pkt[0] === 0xe5 && pkt[1] === SUBOP.switchType) {
      trSw.sent.push(pkt.slice());
      (trSw as unknown as { lastReply: Uint8Array }).lastReply = pkt.slice();
      return;
    }
    return origSendSw(pkt);
  };
  let persistentEchoCaught = false;
  try { await drv2.setSwitchType(["esc"], 4); } catch { persistentEchoCaught = true; }
  trSw.sendFeature = origSendSw;
  const wroteAny65 = trSw.sent.some((p) => p[0] === 0x65);
  const ksAfterAbort = await drv2.getKeySettings();
  eq("persistent 0xE5 echo aborts setSwitchType without writing to flash", [
    persistentEchoCaught,
    wroteAny65,
    ksAfterAbort.esc.switchType,
    ksAfterAbort.space.switchType,
  ], [true, false, 1, 3]);

  await drv2.close();
}

// ---- Quick use-case presets & Press-to-bind DOM code resolver ----
{
  const totalKeys = def.layout.flat().length;
  for (const p of QUICK_PRESETS) {
    const plan = buildQuickPresetPlan(def, p.id);
    const covered = new Set(plan.groups.flatMap((g) => g.keys));
    const sum = plan.groups.reduce((acc, g) => acc + g.keys.length, 0);
    const inBounds = plan.groups.every((g) =>
      g.actuation >= def.travel.min && g.actuation <= def.travel.max
      && (!g.rt.enabled || ((g.rt.press ?? 0) >= def.travel.rtMin && (g.rt.release ?? 0) >= def.travel.rtMin)),
    );
    eq(`quick preset "${p.id}" partitions every key cleanly within board travel bounds`, [
      covered.size, sum, inBounds,
    ], [totalKeys, totalKeys, true]);
  }
  const fpsNoSocd = buildQuickPresetPlan(def, "fps");
  const fpsWithSocd = buildQuickPresetPlan(def, "fps", { includeSocd: true });
  eq("FPS preset omits SOCD by default and adds A/D SOCD only when opted in", [
    fpsNoSocd.socd,
    fpsWithSocd.socd,
  ], [undefined, { type: "socd", key: "a", other: "d", mode: 0 }]);

  // Clamping test against a tighter travel definition
  const tightDef = { ...def, travel: { min: 0.3, max: 1.5, step: 0.1, rtMin: 0.2, rtMax: 1.0 } };
  const tightFps = buildQuickPresetPlan(tightDef, "fps");
  const tightTyping = buildQuickPresetPlan(tightDef, "typing");
  eq("quick presets clamp actuation and RT values to board travel limits", [
    tightFps.groups[0].actuation,
    tightFps.groups[0].rt.press,
    tightTyping.groups[0].actuation,
  ], [0.3, 0.2, 1.5]);

  // Press-to-bind DOM code resolver against real Epomaker & AULA keycode catalogues
  const epomakerCat = JSON.parse(readFileSync(join(here, "../public/keycodes/epomaker.json"), "utf8")).keycodes;
  const aulaCat = JSON.parse(readFileSync(join(here, "../public/keycodes/aula.json"), "utf8")).keycodes;
  eq("resolveDomCodeKeycode resolves letters, modifiers, Escape, and JIS keys", [
    resolveDomCodeKeycode("KeyW", epomakerCat)?.code,
    resolveDomCodeKeycode("Escape", epomakerCat)?.code,
    resolveDomCodeKeycode("ControlLeft", epomakerCat)?.code,
    resolveDomCodeKeycode("IntlYen", epomakerCat)?.code,
    resolveDomCodeKeycode("F13", aulaCat)?.code,
  ], [0x1a, 0x29, 0xe0, 0x89, 0x68]);
  eq("resolveDomCodeKeycode enforces filter predicate and returns null for unknown codes", [
    resolveDomCodeKeycode("ControlLeft", epomakerCat, (k) => k.code < 0xe0),
    resolveDomCodeKeycode("UnknownCode", epomakerCat),
  ], [null, null]);

  // Appearance presets & custom solid/gradient accent, surface, and corner derivation
  const defDark = computeAppearance(DEFAULT_APPEARANCE, "dark");
  eq("default appearance emits zero CSS overrides and disables gradients", [
    Object.keys(defDark.vars).length, isDefaultAppearance(DEFAULT_APPEARANCE), defDark.gradients,
  ], [0, true, false]);
  const sharp = computeAppearance({ ...DEFAULT_APPEARANCE, corners: "sharp" }, "dark");
  const gradPreset = computeAppearance({ ...DEFAULT_APPEARANCE, corners: "rounded", accentMode: "gradient", gradientId: "kaekey" }, "dark");
  eq("corner styles and curated gradient presets emit expected CSS tokens", [
    sharp.vars["--radius"], sharp.vars["--radius-tag"], isDefaultAppearance({ ...DEFAULT_APPEARANCE, corners: "sharp" }),
    gradPreset.vars["--radius"], gradPreset.vars["--radius-tag"], gradPreset.gradients,
    gradPreset.vars["--accent"], gradPreset.vars["--accent-2"],
    gradPreset.vars["--accent-gradient"], isDefaultAppearance({ ...DEFAULT_APPEARANCE, accentMode: "gradient" }),
  ], ["2px", "2px", false, "12px", "99px", true, "#8b6cff", "#2fd5b5", "linear-gradient(135deg, #8b6cff, #2fd5b5)", false]);
  const customGrad = computeAppearance({
    ...DEFAULT_APPEARANCE,
    accentMode: "gradient",
    gradientId: "custom",
    customGradientFrom: "#facc15",
    customGradientTo: "#fde047",
    customGradientAngle: 90,
  }, "dark");
  eq("custom gradient emits custom stops, angle, and dark ink on bright stops", [
    customGrad.vars["--accent-gradient"], customGrad.vars["--accent-angle"], customGrad.vars["--accent-ink"], customGrad.gradients,
  ], ["linear-gradient(90deg, #facc15, #fde047)", "90deg", "#111", true]);
  const brightAccent = computeAppearance({ ...DEFAULT_APPEARANCE, accentId: "custom", customAccent: "#facc15" }, "dark");
  eq("bright custom accent picks dark button ink (#111) and companion accent-2", [
    brightAccent.vars["--accent"], brightAccent.vars["--accent-ink"], Boolean(brightAccent.vars["--accent-2"]),
  ], ["#facc15", "#111", true]);
  const customLightBg = computeAppearance({ ...DEFAULT_APPEARANCE, surfaceId: "custom", customBg: "#eef4ff" }, "dark");
  const customDarkBg = computeAppearance({ ...DEFAULT_APPEARANCE, surfaceId: "custom", customBg: "#0a0d14" }, "light");
  eq("custom background auto-selects readable text ink & color-scheme", [
    customLightBg.forcedScheme, customLightBg.vars["--text"],
    customDarkBg.forcedScheme, customDarkBg.vars["--text"],
  ], ["light", "#1b1e27", "dark", "#eceef4"]);
  eq("normalizeHex validates 6-digit hex and falls back cleanly", [
    normalizeHex("#AAbbCC", "#000000"), normalizeHex("not-a-color", "#123456"),
  ], ["#aabbcc", "#123456"]);

  // Switch view modes, LED diffuser helpers, and shared key-meta formatters
  eq("normalizeSwitchView validates modes and defaults to caps-off", [
    normalizeSwitchView("off"),
    normalizeSwitchView("badge"),
    normalizeSwitchView("caps-off"),
    normalizeSwitchView("always"),
    normalizeSwitchView("invalid"),
    normalizeSwitchView(null),
  ], ["off", "badge", "caps-off", "always", "caps-off", "caps-off"]);
  eq("resolveSwitchDisplay maps view modes cleanly across Switches, Actuation, and Lighting", [
    resolveSwitchDisplay("off", true, "switches"),
    resolveSwitchDisplay("badge", true, "lighting"),
    resolveSwitchDisplay("caps-off", true, "switches"),
    resolveSwitchDisplay("caps-off", true, "actuation"),
    resolveSwitchDisplay("always", true, "lighting"),
    resolveSwitchDisplay("always", false, "switches"),
  ], ["none", "badge", "caps-off", "none", "caps-off", "none"]);
  eq("diffuserRectFor, isRgbLit, rgbCss, and rgbToHex handle housing shapes and bounds", [
    diffuserRectFor("square"),
    diffuserRectFor("ufo"),
    isRgbLit([0, 0, 0]),
    isRgbLit([6, 6, 6]),
    isRgbLit([0, 25, 0]),
    rgbCss([10, 20, 30]),
    rgbCss(null),
    rgbToHex([59, 130, 246]),
    rgbToHex([-5, 300, 0]),
  ], [DIFFUSER_RECT.square, DIFFUSER_RECT.ufo, false, false, true, "rgb(10,20,30)", null, "#3b82f6", "#00ff00"]);
  const advList = [
    { type: "socd" as const, key: "a", other: "d", mode: 0 },
    { type: "mod_tap" as const, key: "caps", tap: 0x29, hold: 0xe0, holdMs: 200 },
  ];
  const socdOnD = advancedForKey(advList, "d");
  eq("advancedForKey and formatAdvancedKey resolve both primary and paired keys", [
    advancedShortBadge(socdOnD),
    formatAdvancedKey(socdOnD, "d", (id) => id.toUpperCase()),
    formatAdvancedKey(advancedForKey(advList, "caps"), "caps", (id) => id.toUpperCase()),
    advancedForKey(advList, "w"),
  ], ["SOCD", "SOCD (A)", "Mod-Tap", null]);
  eq("formatRapidTrigger, formatDeadzone, and remapCodeForKey format per-key metadata consistently", [
    formatRapidTrigger({ rt: false, rtPress: 0.2, rtRelease: 0.2 }),
    formatRapidTrigger({ rt: true, rtPress: 0.2, rtRelease: 0.2 }),
    formatRapidTrigger({ rt: true, rtPress: 0.2, rtRelease: 0.4 }, { spaced: true, unit: true }),
    formatDeadzone({ topDeadzone: 0, bottomDeadzone: 0 }),
    formatDeadzone({ topDeadzone: 0.1, bottomDeadzone: 0.2 }),
    remapCodeForKey({ layer: 0, map: { w: 0x1a, a: 0x05 } }, "w", () => 0x1a),
    remapCodeForKey({ layer: 0, map: { w: 0x1a, a: 0x05 } }, "a", () => 0x04),
  ], ["", "0.20", "0.20 / 0.40 mm", null, "0.10 / 0.20 mm", null, 0x05]);

  // Real-time board lighting preview renderer (Static, Custom per-key, Off, animated effects)
  const previewPts = keyCenters(def.layout).slice(0, 4);
  const mkLighting = (patch: Partial<Parameters<typeof renderLightingPreview>[1]["settings"]>) => ({
    settings: {
      on: true,
      effect: 0,
      brightness: 4,
      speed: 2,
      direction: false,
      sleepMinutes: 0,
      staticColor: 0,
      effectColor: 0,
      colors: [[255, 0, 0], [0, 255, 0], [0, 0, 255]] as [number, number, number][],
      superResponse: false,
      ...patch,
    },
    effects: ["Static", "Wave", "Breathing", "Ripple", "Circle Wave", "Raindrop", "Custom (per-key)"],
    staticEffect: 0,
    customEffect: 6,
    maxBrightness: 4,
    maxSpeed: 4,
    sleepOptions: [0],
  });
  const offFrame = renderLightingPreview(previewPts, mkLighting({ on: false }), 0);
  const staticRed = renderLightingPreview(previewPts, mkLighting({ effect: 0, staticColor: 0, brightness: 4 }), 0);
  const staticHalf = renderLightingPreview(previewPts, mkLighting({ effect: 0, staticColor: 1, brightness: 2 }), 0);
  const customFrame = renderLightingPreview(
    previewPts,
    mkLighting({ effect: 6, brightness: 4 }),
    0,
    { [previewPts[0].id]: [12, 34, 56] },
  );
  const waveInfo = mkLighting({ effect: 1 });
  const waveT0 = renderLightingPreview(previewPts, waveInfo, 0);
  const waveT1 = renderLightingPreview(previewPts, waveInfo, 0.35);
  eq("lighting-preview classifies Static/Custom/Off/animated effects and renders accurate frames", [
    classifyLightingEffect(mkLighting({ on: false })),
    classifyLightingEffect(mkLighting({ effect: 0 })),
    classifyLightingEffect(mkLighting({ effect: 6 })),
    classifyLightingEffect(mkLighting({ effect: 2 })),
    classifyLightingEffect(mkLighting({ effect: 3 })),
    classifyLightingEffect(mkLighting({ effect: 4 })),
    classifyLightingEffect(mkLighting({ effect: 5 })),
    isAnimatedLightingPreview(mkLighting({ effect: 0 })),
    isAnimatedLightingPreview(waveInfo),
    previewSpeedHz({ speed: 4 }, 4) > previewSpeedHz({ speed: 0 }, 4),
    offFrame[previewPts[0].id],
    staticRed[previewPts[0].id],
    staticHalf[previewPts[0].id],
    customFrame[previewPts[0].id],
    customFrame[previewPts[1].id],
    JSON.stringify(waveT0) !== JSON.stringify(waveT1),
  ], [
    "off", "static", "custom", "breathing", "ripple", "circle", "rain",
    false, true, true,
    [0, 0, 0], [255, 0, 0], [0, 128, 0], [12, 34, 56], [0, 0, 0], true,
  ]);

  // Cancellable Driver.getKeyColors(slot?, signal?) — pre-abort, queued abort, mid-page abort, and recovery
  {
    const trKc = new MockG84Transport();
    const drvKc = new EpomakerDriver(def, trKc, core, {
      sendDelayMs: 0, readDelayMs: 0, vendorSleepMs: 0, flashCommitMs: 0, livePacketDelayMs: 0,
    });
    const asDriver: import("../src/lib/drivers/base.ts").Driver = drvKc;
    await asDriver.open();
    await asDriver.setKeyColors({ w: [12, 34, 56] }, 2);
    await asDriver.setKeyColors({ w: [78, 90, 123] }, 0);

    // 1. Pre-abort sends zero packets
    const sentBeforePre = trKc.sent.length;
    const preAc = new AbortController();
    preAc.abort();
    let preErr: unknown = null;
    try { await asDriver.getKeyColors(2, preAc.signal); } catch (e) { preErr = e; }
    eq("getKeyColors pre-abort rejects with AbortError and sends 0 packets", [
      (preErr as Error)?.name, trKc.sent.length - sentBeforePre,
    ], ["AbortError", 0]);

    // 2. Queued cancellation behind an in-flight serialized read sends 0 packets for the cancelled call
    const origSendKc = trKc.sendFeature.bind(trKc);
    let releaseFirst: (() => void) | null = null;
    let blockedFirst = false;
    trKc.sendFeature = async (pkt: Uint8Array) => {
      if (!blockedFirst) {
        blockedFirst = true;
        await new Promise<void>((r) => { releaseFirst = r; });
      }
      return origSendKc(pkt);
    };
    const pHead = asDriver.getLighting();
    await Promise.resolve();
    const queuedAc = new AbortController();
    const pQueued = asDriver.getKeyColors(2, queuedAc.signal);
    queuedAc.abort();
    let queuedErr: unknown = null;
    try { await pQueued; } catch (e) { queuedErr = e; }
    const sentBeforeRelease = trKc.sent.length;
    releaseFirst!();
    await pHead;
    trKc.sendFeature = origSendKc;
    const userPicAfterQueued = trKc.sent.slice(sentBeforeRelease).filter((p) => p[0] === 0x8c).length;
    eq("getKeyColors queued abort rejects with AbortError and dispatches 0 0x8C page reads", [
      (queuedErr as Error)?.name, userPicAfterQueued,
    ], ["AbortError", 0]);

    // 3. Mid-page cancellation (abort after page 2 of 6 stops before page 3)
    const sentBeforeMid = trKc.sent.length;
    const midAc = new AbortController();
    let pagesSeen = 0;
    trKc.sendFeature = async (pkt: Uint8Array) => {
      await origSendKc(pkt);
      if (pkt[0] === 0x8c) {
        pagesSeen++;
        if (pagesSeen === 2) midAc.abort();
      }
    };
    let midErr: unknown = null;
    try { await asDriver.getKeyColors(2, midAc.signal); } catch (e) { midErr = e; }
    trKc.sendFeature = origSendKc;
    const pagesSent = trKc.sent.slice(sentBeforeMid).filter((p) => p[0] === 0x8c).length;
    eq("getKeyColors mid-page abort stops after 2 of 6 pages with AbortError", [
      (midErr as Error)?.name, pagesSent,
    ], ["AbortError", 2]);

    // 4. Subsequent normal reads succeed for both explicit and omitted slots
    const slot2 = await asDriver.getKeyColors(2);
    const slotDefault = await asDriver.getKeyColors();
    eq("getKeyColors recovers cleanly after mid-page abort (explicit slot 2 and default slot)", [
      slot2.w, slotDefault.w,
    ], [[12, 34, 56], [78, 90, 123]]);
    await asDriver.close();
  }
}

console.log(`epomaker driver: ${pass} passed, ${fails.length} failed`);
for (const f of fails) console.log(`  FAIL ${f}`);
process.exit(fails.length ? 1 : 0);
