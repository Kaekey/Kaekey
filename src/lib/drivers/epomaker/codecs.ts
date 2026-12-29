// Typed KeycodeCodec, MacroCodec, and AdvancedKeyConstraints for Epomaker RY5088 drivers.

import {
  decodeMacroBind,
  encodeMacroBind,
  EPOMAKER_MACRO_MOUSE_BUTTONS,
  EPOMAKER_MODIFIERS,
  exportSingleMacro,
  FN_KEY_CODE,
  formatEpomakerKeycode,
  MACRO_MODES,
  MACRO_TOTAL_BYTES,
  macroModeLabel,
  MAX_MACRO_SLOTS,
  measureEpomakerMacroBytes,
  textToMacroEvents,
  validateSingleMacro,
} from "../../epomaker-macro.ts";
import { DOM_CODE_TO_HID } from "../../hid-keycodes.ts";
import type { AdvancedKeyConstraints, KeycodeCodec, MacroCodec, MacroMouseButton } from "../base.ts";
import { MAX_DKS_MM, MIN_DKS_MM } from "./constants.ts";

const DOM_BUTTON_BY_CODE: Readonly<Record<number, number>> = {
  0xf0: 0, // Left
  0xf1: 2, // Right
  0xf2: 1, // Middle
  0xf3: 3, // Back
  0xf4: 4, // Forward
};

const EPOMAKER_MOUSE_BUTTONS: readonly MacroMouseButton[] = Object.freeze(
  EPOMAKER_MACRO_MOUSE_BUTTONS.map((b) => Object.freeze({
    code: b.code,
    label: b.label,
    short: b.short,
    domButton: DOM_BUTTON_BY_CODE[b.code] ?? -1,
  })),
);

export const EPOMAKER_KEYCODE_CODEC: KeycodeCodec = Object.freeze({
  formatKeycode: formatEpomakerKeycode,
  modifiers: EPOMAKER_MODIFIERS,
  isPrefixed: (code: number) => (code & 0xff0000) !== 0,
  getModifierMask: (code: number) => ((code & 0xff0000) !== 0 ? 0 : (code >> 8) & 0xff),
  getBaseCode: (code: number) => {
    if (decodeMacroBind(code)) return null;
    return (code & 0xff0000) !== 0 ? code : (code & 0xff);
  },
  combineWithModifiers: (baseCode: number, modMask: number) =>
    baseCode > 0 && baseCode <= 0xff ? (((modMask & 0xff) << 8) | baseCode) : baseCode,
  toggleModifier: (code: number, mask: number) => {
    if ((code & 0xff0000) !== 0) return null;
    const nextMod = ((code >> 8) & 0xff) ^ mask;
    const base = code & 0xff;
    return (nextMod << 8) | (base > 0 && base <= 0xff ? base : 0);
  },
  fnKeyCode: FN_KEY_CODE,
  encodeMacroBind,
  decodeMacroBind,
});

export const EPOMAKER_MACRO_CODEC: MacroCodec = Object.freeze<MacroCodec>({
  maxSlots: MAX_MACRO_SLOTS,
  maxBytes: MACRO_TOTAL_BYTES,
  modes: MACRO_MODES,
  mouseButtons: EPOMAKER_MOUSE_BUTTONS,
  isValidEventCode: (code: number) => code > 0 && code <= 0xff,
  measureBytes: (events) => measureEpomakerMacroBytes([...events]),
  modeLabel: macroModeLabel,
  domCodeToEventCode: (domCode: string) => DOM_CODE_TO_HID[domCode] ?? null,
  textToEvents: textToMacroEvents,
  exportMacro: (events, repeat, name) => exportSingleMacro([...events], repeat, name),
  validateImport: validateSingleMacro,
});

export const EPOMAKER_ADVANCED_KEY_CONSTRAINTS: AdvancedKeyConstraints = Object.freeze({
  dksDepthRange: Object.freeze([MIN_DKS_MM, MAX_DKS_MM] as const),
  toggleMode: "tap_or_long",
  socdModes: Object.freeze([0]),
});
