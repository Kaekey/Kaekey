// Epomaker RY5088 onboard macro codec (256-byte slots, M1..M15), modifier-combo
// keycode formatting, and browser KeyboardEvent.code -> USB HID Usage ID table.
// Framework-free and Node-compatible.

import type { MacroEvent, MacroSlot } from "./types.ts";

export const MAX_MACRO_SLOTS = 15;
export const MACRO_TOTAL_BYTES = 256;

export const MACRO_MODES = [
  { value: 0, label: "Repeat", hint: "Plays the macro's repeat count once per press" },
  { value: 1, label: "Toggle", hint: "Starts repeating on press; stops on the next press" },
  { value: 2, label: "Hold", hint: "Repeats continuously while the key is held down" },
] as const;

export const EPOMAKER_MODIFIERS = [
  { mask: 0x01, label: "Ctrl", full: "Left Ctrl" },
  { mask: 0x02, label: "Shift", full: "Left Shift" },
  { mask: 0x04, label: "Alt", full: "Left Alt" },
  { mask: 0x08, label: "Win", full: "Left Win / Cmd" },
  { mask: 0x10, label: "RCtrl", full: "Right Ctrl" },
  { mask: 0x20, label: "RShift", full: "Right Shift" },
  { mask: 0x40, label: "RAlt", full: "Right Alt" },
  { mask: 0x80, label: "RWin", full: "Right Win / Cmd" },
] as const;

/** Keymap encoding for an Epomaker base-layer macro binding: [0x09, mode, slot, 0x00]. */
export const MACRO_BIND_PREFIX = 0x090000;

export function encodeMacroBind(slot: number, mode = 0): number {
  return MACRO_BIND_PREFIX | ((mode & 0xff) << 8) | (slot & 0xff);
}

export function decodeMacroBind(code: number): { slot: number; mode: number } | null {
  if ((code & 0xff0000) !== MACRO_BIND_PREFIX) return null;
  return { mode: (code >> 8) & 0xff, slot: code & 0xff };
}

export function macroModeLabel(mode: number): string {
  return MACRO_MODES.find((m) => m.value === mode)?.label ?? `Mode ${mode}`;
}

/** Format an Epomaker encoded keycode (macro bind or modifier combo); returns null for plain 8-bit HID codes. */
export function formatEpomakerKeycode(code: number, lookupHid: (hid: number) => string): string | null {
  const macro = decodeMacroBind(code);
  if (macro) return `M${macro.slot + 1} (${macroModeLabel(macro.mode)})`;
  if (code > 0xff && code <= 0xffff) {
    const mod = (code >> 8) & 0xff;
    const hid = code & 0xff;
    const mods = EPOMAKER_MODIFIERS.filter((m) => (mod & m.mask) !== 0).map((m) => m.label);
    if (mods.length) return hid ? `${mods.join(" + ")} + ${lookupHid(hid)}` : mods.join(" + ");
  }
  return null;
}

/**
 * Encode events + repeat count into a 256-byte RY5088 macro buffer.
 *
 * Binary layout:
 * - bytes 0..1: repeat count (u16le)
 * - bytes 2..N: sequence of events:
 *     - short form (2 B, 1 <= delayMs <= 127): [hid, (down ? 0x80 : 0) | delayMs]
 *     - extended form (4 B, delayMs == 0 || delayMs > 127): [hid, down ? 0x80 : 0, delayLo, delayHi]
 * - trailing 2 zero bytes terminator
 */
export function encodeEpomakerMacro(events: MacroEvent[], repeat = 1): { raw: Uint8Array; bytesUsed: number } {
  const raw = new Uint8Array(MACRO_TOTAL_BYTES);
  const valid = events.filter((e) => (e.code & 0xff) !== 0);
  if (!valid.length) return { raw, bytesUsed: 0 };

  const rep = Math.max(0, Math.min(0xffff, Math.round(repeat)));
  raw[0] = rep & 0xff;
  raw[1] = (rep >> 8) & 0xff;

  let pos = 2;
  for (const ev of valid) {
    const hid = ev.code & 0xff;
    const delay = Math.max(0, Math.min(0xffff, Math.round(ev.delayMs)));
    const flag = ev.down ? 0x80 : 0x00;
    const isShort = delay >= 1 && delay <= 127;
    const needed = isShort ? 2 : 4;
    if (pos + needed + 2 > MACRO_TOTAL_BYTES) {
      throw new Error(`Macro exceeds ${MACRO_TOTAL_BYTES}-byte onboard limit`);
    }
    if (isShort) {
      raw[pos] = hid;
      raw[pos + 1] = flag | delay;
    } else {
      raw[pos] = hid;
      raw[pos + 1] = flag;
      raw[pos + 2] = delay & 0xff;
      raw[pos + 3] = (delay >> 8) & 0xff;
    }
    pos += needed;
  }
  return { raw, bytesUsed: pos + 2 };
}

/** Measure how many bytes `events` will occupy in an onboard slot (including 2B header + 2B terminator). */
export function measureEpomakerMacroBytes(events: MacroEvent[]): number {
  const valid = events.filter((e) => (e.code & 0xff) !== 0);
  if (!valid.length) return 0;
  let bytes = 4; // 2B repeat header + 2B zero terminator
  for (const ev of valid) {
    const delay = Math.max(0, Math.min(0xffff, Math.round(ev.delayMs)));
    bytes += delay >= 1 && delay <= 127 ? 2 : 4;
  }
  return bytes;
}

/** Decode a 256-byte RY5088 macro buffer into a MacroSlot. */
export function decodeEpomakerMacro(slot: number, raw: Uint8Array): MacroSlot {
  if (raw.length < 4) return { slot, repeat: 1, events: [], bytesUsed: 0 };
  // Uninitialized SPI flash reads back as 0xFF.
  if (raw[0] === 0xff && raw[1] === 0xff && raw[2] === 0xff && raw[3] === 0xff) {
    return { slot, repeat: 1, events: [], bytesUsed: 0 };
  }

  const repeat = raw[0] | (raw[1] << 8);
  const events: MacroEvent[] = [];
  let pos = 2;
  while (pos + 1 < raw.length) {
    const hid = raw[pos];
    const meta = raw[pos + 1];
    if ((hid === 0 && meta === 0) || (hid === 0xff && meta === 0xff)) break;
    const down = (meta & 0x80) !== 0;
    const shortDelay = meta & 0x7f;
    let delayMs: number;
    if (shortDelay === 0) {
      if (pos + 3 >= raw.length) break;
      delayMs = raw[pos + 2] | (raw[pos + 3] << 8);
      pos += 4;
    } else {
      delayMs = shortDelay;
      pos += 2;
    }
    events.push({ code: hid, down, delayMs });
  }

  const bytesUsed = events.length ? Math.min(MACRO_TOTAL_BYTES, pos + 2) : 0;
  return { slot, repeat: events.length ? repeat : 1, events, bytesUsed };
}

/** Browser KeyboardEvent.code -> USB HID Usage ID (Page 0x07), including JIS keys. */
export const DOM_CODE_TO_HID: Readonly<Record<string, number>> = {
  KeyA: 0x04, KeyB: 0x05, KeyC: 0x06, KeyD: 0x07, KeyE: 0x08, KeyF: 0x09, KeyG: 0x0a,
  KeyH: 0x0b, KeyI: 0x0c, KeyJ: 0x0d, KeyK: 0x0e, KeyL: 0x0f, KeyM: 0x10, KeyN: 0x11,
  KeyO: 0x12, KeyP: 0x13, KeyQ: 0x14, KeyR: 0x15, KeyS: 0x16, KeyT: 0x17, KeyU: 0x18,
  KeyV: 0x19, KeyW: 0x1a, KeyX: 0x1b, KeyY: 0x1c, KeyZ: 0x1d,
  Digit1: 0x1e, Digit2: 0x1f, Digit3: 0x20, Digit4: 0x21, Digit5: 0x22,
  Digit6: 0x23, Digit7: 0x24, Digit8: 0x25, Digit9: 0x26, Digit0: 0x27,
  Enter: 0x28, Escape: 0x29, Backspace: 0x2a, Tab: 0x2b, Space: 0x2c,
  Minus: 0x2d, Equal: 0x2e, BracketLeft: 0x2f, BracketRight: 0x30, Backslash: 0x31,
  IntlHash: 0x32, Semicolon: 0x33, Quote: 0x34, Backquote: 0x35, Comma: 0x36,
  Period: 0x37, Slash: 0x38, CapsLock: 0x39,
  F1: 0x3a, F2: 0x3b, F3: 0x3c, F4: 0x3d, F5: 0x3e, F6: 0x3f,
  F7: 0x40, F8: 0x41, F9: 0x42, F10: 0x43, F11: 0x44, F12: 0x45,
  PrintScreen: 0x46, ScrollLock: 0x47, Pause: 0x48, Insert: 0x49, Home: 0x4a,
  PageUp: 0x4b, Delete: 0x4c, End: 0x4d, PageDown: 0x4e,
  ArrowRight: 0x4f, ArrowLeft: 0x50, ArrowDown: 0x51, ArrowUp: 0x52,
  NumLock: 0x53, NumpadDivide: 0x54, NumpadMultiply: 0x55, NumpadSubtract: 0x56,
  NumpadAdd: 0x57, NumpadEnter: 0x58,
  Numpad1: 0x59, Numpad2: 0x5a, Numpad3: 0x5b, Numpad4: 0x5c, Numpad5: 0x5d,
  Numpad6: 0x5e, Numpad7: 0x5f, Numpad8: 0x60, Numpad9: 0x61, Numpad0: 0x62,
  NumpadDecimal: 0x63, IntlBackslash: 0x64, ContextMenu: 0x65,
  IntlRo: 0x87, KanaMode: 0x88, IntlYen: 0x89, Convert: 0x8a, NonConvert: 0x8b,
  ControlLeft: 0xe0, ShiftLeft: 0xe1, AltLeft: 0xe2, MetaLeft: 0xe3,
  ControlRight: 0xe4, ShiftRight: 0xe5, AltRight: 0xe6, MetaRight: 0xe7,
};
