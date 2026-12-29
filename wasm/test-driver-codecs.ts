// Tests for Driver keycode codecs, macro codecs, and advanced-key constraints:
// preserves Epomaker modifier round trips, macro byte counts, mouse actions, DKS depth bounds,
// toggle options, and SOCD modes, and verifies a synthetic second codec works through Driver.
//   npm run test:codecs

import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { EpomakerCore } from "../src/lib/core/epomaker-core.ts";
import {
  DEFAULT_ADVANCED_KEY_CONSTRAINTS,
  Driver,
  type AdvancedKeyConstraints,
  type KeycodeCodec,
  type MacroCodec,
} from "../src/lib/drivers/base.ts";
import { DemoDriver } from "../src/lib/drivers/demo.ts";
import { EpomakerDriver } from "../src/lib/drivers/epomaker.ts";
import { LocalServerDriver } from "../src/lib/drivers/local-server.ts";
import { DOM_CODE_TO_HID, resolveDomCodeKeycode } from "../src/lib/hid-keycodes.ts";
import type { FeatureReportTransport } from "../src/lib/transport/types.ts";
import type { KeyboardDefinition, MacroEvent } from "../src/lib/types.ts";

const here = dirname(fileURLToPath(import.meta.url));
const epomakerDef: KeyboardDefinition = JSON.parse(readFileSync(join(here, "../public/keyboards/epomaker-g84-he-jis.json"), "utf8"));
const aulaDef: KeyboardDefinition = JSON.parse(readFileSync(join(here, "../public/keyboards/aula-win68-he-max.json"), "utf8"));
const epomakerCore = await EpomakerCore.load(readFileSync(join(here, "../public/wasm/epomaker_core.wasm")));

const noopFeature: FeatureReportTransport = {
  async sendFeature() {},
  async receiveFeature() { return new Uint8Array(64); },
  async close() {},
};

let pass = 0;
const fails: string[] = [];
function check(name: string, ok: boolean, detail = "") {
  if (ok) pass++;
  else fails.push(`${name}${detail ? `: ${detail}` : ""}`);
}

const lookup = (hid: number) => ({ 0x04: "A", 0x06: "C", 0x1b: "X" }[hid] ?? `0x${hid.toString(16)}`);

// ---- 1. Epomaker KeycodeCodec, MacroCodec, AdvancedKeyConstraints -----------

{
  const hw = new EpomakerDriver(epomakerDef, noopFeature, epomakerCore);
  const ls = new LocalServerDriver(epomakerDef, "epo:0", "http://127.0.0.1:8765/api/");
  const demo = new DemoDriver(epomakerDef);

  check("1a. Epomaker codecs & constraints identical across HW, LocalServer, Demo",
    hw.keycodeCodec !== null && hw.keycodeCodec === ls.keycodeCodec && hw.keycodeCodec === demo.keycodeCodec
    && hw.macroCodec !== null && hw.macroCodec === ls.macroCodec && hw.macroCodec === demo.macroCodec
    && hw.advancedKeyConstraints === ls.advancedKeyConstraints && hw.advancedKeyConstraints === demo.advancedKeyConstraints);

  const kc = hw.keycodeCodec!;
  // Modifier round trips
  const ctrlC = kc.combineWithModifiers(0x06, 0x01);
  check("1b. combineWithModifiers encodes Ctrl+C (0x0106)",
    ctrlC === 0x0106 && kc.getModifierMask(ctrlC) === 0x01 && kc.getBaseCode(ctrlC) === 0x06 && !kc.isPrefixed(ctrlC));
  const ctrlShiftC = kc.toggleModifier(ctrlC, 0x02);
  check("1c. toggleModifier adds Shift -> 0x0306 and formats cleanly",
    ctrlShiftC === 0x0306 && kc.formatKeycode(ctrlShiftC!, lookup) === "Ctrl + Shift + C",
    String(ctrlShiftC));
  const backToC = kc.toggleModifier(kc.toggleModifier(ctrlShiftC!, 0x02)!, 0x01);
  check("1d. toggling modifiers off round-trips back to plain C (0x06)", backToC === 0x06);

  // Prefixed codes refuse modifiers and stay intact
  const mediaVolUp = 0x0300e9;
  check("1e. prefixed media code cannot be modified and passes through combineWithModifiers",
    kc.isPrefixed(mediaVolUp) && kc.getModifierMask(mediaVolUp) === 0
    && kc.toggleModifier(mediaVolUp, 0x01) === null
    && kc.combineWithModifiers(mediaVolUp, 0x01) === mediaVolUp);

  // Macro bind round trip
  const mBind = kc.encodeMacroBind!(3, 2);
  check("1f. macro bind encode/decode round-trips slot 3 mode 2",
    kc.decodeMacroBind!(mBind)?.slot === 3 && kc.decodeMacroBind!(mBind)?.mode === 2
    && kc.getBaseCode(mBind) === null
    && kc.formatKeycode(mBind, lookup) === "M4 (Hold)");
  check("1g. fnKeyCode exposed for Epomaker", kc.fnKeyCode === 0x0a0100);

  // MacroCodec byte counts, mouse actions, text events, export/import
  const mc = hw.macroCodec!;
  const evs: MacroEvent[] = [
    { code: 0x04, down: true, delayMs: 20 },   // short 2B
    { code: 0x04, down: false, delayMs: 200 }, // extended 4B
  ];
  check("1h. measureBytes matches 2B header + 2B + 4B + 2B terminator = 10 B", mc.measureBytes(evs) === 10);
  check("1i. mouseButtons include all 5 buttons with browser MouseEvent.button mapping",
    mc.mouseButtons.length === 5
    && mc.mouseButtons.find((b) => b.domButton === 0)?.code === 0xf0
    && mc.mouseButtons.find((b) => b.domButton === 2)?.code === 0xf1
    && mc.mouseButtons.find((b) => b.domButton === 1)?.code === 0xf2);
  check("1j. textToEvents and exportMacro/validateImport round-trip",
    mc.textToEvents("Hi", 15).length === 6
    && mc.validateImport(mc.exportMacro(evs, 3, "M1")).events.length === 2);

  // AdvancedKeyConstraints
  const ak = hw.advancedKeyConstraints;
  check("1k. Epomaker advancedKeyConstraints match 0.5-2.5 mm DKS, tap_or_long toggle, single SOCD mode [0]",
    ak.dksDepthRange?.[0] === 0.5 && ak.dksDepthRange?.[1] === 2.5
    && ak.toggleMode === "tap_or_long"
    && ak.socdModes.length === 1 && ak.socdModes[0] === 0);
}

// ---- 2. AULA defaults & vendor-neutral DOM HID lookup -----------------------

{
  const aulaDemo = new DemoDriver(aulaDef);
  check("2a. AULA uses default advancedKeyConstraints (travel bounds, ms toggle, 4 SOCD modes)",
    aulaDemo.advancedKeyConstraints === DEFAULT_ADVANCED_KEY_CONSTRAINTS
    && aulaDemo.advancedKeyConstraints.dksDepthRange === null
    && aulaDemo.advancedKeyConstraints.toggleMode === "ms"
    && aulaDemo.advancedKeyConstraints.socdModes.join(",") === "0,1,2,3");

  const catalogue = [{ code: 0x04, name: "A" }, { code: 0x29, name: "Escape" }, { code: 0x0300e9, name: "Vol+" }];
  check("2b. vendor-neutral resolveDomCodeKeycode resolves physical KeyA and respects filter",
    DOM_CODE_TO_HID.KeyA === 0x04
    && resolveDomCodeKeycode("KeyA", catalogue)?.code === 0x04
    && resolveDomCodeKeycode("KeyA", catalogue, (k) => k.code !== 0x04) === null);
}

// ---- 3. Synthetic second codec works cleanly through Driver -----------------

{
  // Completely different wire layout:
  // - modifiers live in bits 12..15 (only 2 modifiers: 0x1 = Super, 0x2 = Hyper)
  // - macro bindings live at 0x500000 | (mode << 4) | slot
  // - fixed 3 bytes per macro event, 8 slots, 128 bytes max, 2 mouse buttons
  // - DKS bounds [0.2, 3.0], SOCD modes [0, 3]
  const syntheticKeycodeCodec: KeycodeCodec = {
    modifiers: [
      { mask: 0x1, label: "Super", full: "Super Mod" },
      { mask: 0x2, label: "Hyper", full: "Hyper Mod" },
    ],
    fnKeyCode: null,
    isPrefixed: (c) => (c & 0xff0000) !== 0,
    getModifierMask: (c) => ((c & 0xff0000) !== 0 ? 0 : (c >> 12) & 0x0f),
    getBaseCode: (c) => ((c & 0xff0000) === 0x500000 ? null : ((c & 0xff0000) !== 0 ? c : (c & 0x0fff))),
    combineWithModifiers: (base, mask) => (base > 0 && base <= 0x0fff ? (((mask & 0x0f) << 12) | base) : base),
    toggleModifier: (code, mask) => {
      if ((code & 0xff0000) !== 0) return null;
      const next = (((code >> 12) & 0x0f) ^ mask) & 0x0f;
      return (next << 12) | (code & 0x0fff);
    },
    encodeMacroBind: (slot, mode) => 0x500000 | ((mode & 0x0f) << 4) | (slot & 0x0f),
    decodeMacroBind: (code) => ((code & 0xff0000) === 0x500000 ? { slot: code & 0x0f, mode: (code >> 4) & 0x0f } : null),
    formatKeycode: (code, lookupBase) => {
      if ((code & 0xff0000) === 0x500000) return `Synthetic M${(code & 0x0f) + 1}`;
      const mod = (code >> 12) & 0x0f;
      if (mod) return `Mod${mod}+${lookupBase(code & 0x0fff)}`;
      return null;
    },
  };

  const syntheticMacroCodec: MacroCodec = {
    maxSlots: 8,
    maxBytes: 128,
    modes: [
      { value: 0, label: "Once", hint: "Run once" },
      { value: 1, label: "Loop", hint: "Loop while held" },
    ],
    mouseButtons: [
      { code: 0xa0, label: "Left", short: "L", domButton: 0 },
      { code: 0xa1, label: "Right", short: "R", domButton: 2 },
    ],
    isValidEventCode: (c) => c >= 1 && c <= 0xff,
    measureBytes: (events) => events.length * 3,
    modeLabel: (m) => (m === 1 ? "Loop" : "Once"),
    domCodeToEventCode: (code) => DOM_CODE_TO_HID[code] ?? null,
    textToEvents: (text, delayMs) => [...text].map((ch) => ({ code: ch.charCodeAt(0) & 0xff, down: true, delayMs })),
    exportMacro: (events, repeat) => ({ format: "synthetic", repeat, events }),
    validateImport: (raw) => raw as { repeat: number; events: MacroEvent[] },
  };

  const syntheticConstraints: AdvancedKeyConstraints = {
    dksDepthRange: [0.2, 3.0],
    toggleMode: "ms",
    socdModes: [0, 3],
  };

  class SyntheticDriver extends Driver {
    static readonly id = "synthetic";
    static readonly label = "Synthetic";
    override readonly keycodeCodec = syntheticKeycodeCodec;
    override readonly macroCodec = syntheticMacroCodec;
    override readonly advancedKeyConstraints = syntheticConstraints;
    constructor(d: KeyboardDefinition) {
      super(d);
      this.setCapabilities(["remap", "macros", "advanced_keys"]);
    }
  }

  const drv: Driver = new SyntheticDriver(aulaDef);
  const kc = drv.keycodeCodec!;
  const mc = drv.macroCodec!;
  const combined = kc.combineWithModifiers(0x04, 0x1);
  const toggled = kc.toggleModifier(combined, 0x2)!;
  const bound = kc.encodeMacroBind!(5, 1);

  check("3a. synthetic codec works through base Driver interface (modifiers, macro bind, formatting)",
    combined === 0x1004
    && toggled === 0x3004
    && kc.formatKeycode(toggled, lookup) === "Mod3+A"
    && kc.decodeMacroBind!(bound)?.slot === 5
    && kc.decodeMacroBind!(bound)?.mode === 1
    && kc.fnKeyCode === null);

  check("3b. synthetic MacroCodec computes custom byte count (3B/event) and mouse mappings",
    mc.maxSlots === 8 && mc.maxBytes === 128
    && mc.measureBytes([{ code: 4, down: true, delayMs: 10 }, { code: 4, down: false, delayMs: 500 }]) === 6
    && mc.mouseButtons.find((b) => b.domButton === 2)?.code === 0xa1);

  check("3c. synthetic AdvancedKeyConstraints expose custom DKS bounds and SOCD subset",
    drv.advancedKeyConstraints.dksDepthRange?.[0] === 0.2
    && drv.advancedKeyConstraints.dksDepthRange?.[1] === 3.0
    && drv.advancedKeyConstraints.socdModes.join(",") === "0,3");
}

console.log(`driver codecs: ${pass} passed, ${fails.length} failed`);
if (fails.length) {
  for (const f of fails) console.error("  FAIL", f);
  process.exit(1);
}
