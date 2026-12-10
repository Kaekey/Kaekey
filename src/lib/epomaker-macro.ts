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

/** Keymap encoding for an Epomaker macro binding: [0x09, mode, slot, 0x00]. */
export const MACRO_BIND_PREFIX = 0x090000;
export const MOUSE_KEY_PREFIX = 0x010000;
export const MEDIA_KEY_PREFIX = 0x030000;
export const SPECIAL_KEY_PREFIX = 0x0a0000;
/** Keymap encoding for the physical Fn modifier key: [0x0A, 0x01, 0x00, 0x00]. */
export const FN_KEY_CODE = 0x0a0100;

/** Mouse button event codes inside RY5088 0x0B onboard macros. */
export const EPOMAKER_MACRO_MOUSE_BUTTONS = [
  { code: 0xf0, label: "Mouse Left", short: "LClick" },
  { code: 0xf1, label: "Mouse Right", short: "RClick" },
  { code: 0xf2, label: "Mouse Middle", short: "MClick" },
  { code: 0xf3, label: "Mouse Back", short: "MBack" },
  { code: 0xf4, label: "Mouse Forward", short: "MFwd" },
] as const;

export function encodeMacroBind(slot: number, mode = 0): number {
  return MACRO_BIND_PREFIX | ((mode & 0xff) << 8) | (slot & 0xff);
}

export function decodeMacroBind(code: number): { slot: number; mode: number } | null {
  if ((code & 0xff0000) !== MACRO_BIND_PREFIX) return null;
  return { mode: (code >> 8) & 0xff, slot: code & 0xff };
}

/** Encode a JS Epomaker keycode into the 4-byte RY5088 keymap/Fn slot payload [b0, b1, b2, b3]. */
export function encodeEpomakerSlotBytes(code: number): [number, number, number, number] {
  const prefix = (code >> 16) & 0xff;
  if (prefix === 0x03) {
    // Consumer / Media usage: [0x03, 0x00, usageLo, usageHi]
    return [0x03, 0x00, code & 0xff, (code >> 8) & 0xff];
  }
  return [prefix, (code >> 8) & 0xff, code & 0xff, 0x00];
}

/** Decode a 4-byte RY5088 keymap/Fn slot payload [b0, b1, b2, b3] into a JS Epomaker keycode. */
export function decodeEpomakerSlotBytes(b0: number, b1: number, b2: number, b3: number): number {
  if (b0 === 0x00) return ((b1 & 0xff) << 8) | (b2 & 0xff);
  if (b0 === 0x03) return MEDIA_KEY_PREFIX | ((b3 & 0xff) << 8) | (b2 & 0xff);
  return ((b0 & 0xff) << 16) | ((b1 & 0xff) << 8) | (b2 & 0xff);
}

export function macroModeLabel(mode: number): string {
  return MACRO_MODES.find((m) => m.value === mode)?.label ?? `Mode ${mode}`;
}

/** Format an Epomaker encoded keycode (macro bind, macro mouse code, modifier combo, or raw prefixed code); returns null for plain 8-bit HID codes. */
export function formatEpomakerKeycode(code: number, lookupHid: (hid: number) => string): string | null {
  const macro = decodeMacroBind(code);
  if (macro) return `M${macro.slot + 1} (${macroModeLabel(macro.mode)})`;
  const mouseMacro = EPOMAKER_MACRO_MOUSE_BUTTONS.find((m) => m.code === code);
  if (mouseMacro) return mouseMacro.label;
  if (code > 0xff && code <= 0xffff) {
    const mod = (code >> 8) & 0xff;
    const hid = code & 0xff;
    const mods = EPOMAKER_MODIFIERS.filter((m) => (mod & m.mask) !== 0).map((m) => m.label);
    if (mods.length) return hid ? `${mods.join(" + ")} + ${lookupHid(hid)}` : mods.join(" + ");
  }
  const prefix = (code >> 16) & 0xff;
  if (prefix === 0x03) return `Media 0x${(code & 0xffff).toString(16).toUpperCase()}`;
  if (prefix === 0x01) return `Mouse 0x${(code & 0xffff).toString(16).toUpperCase()}`;
  if (prefix === 0x0a) return `Special 0x${(code & 0xffff).toString(16).toUpperCase()}`;
  return null;
}

const ASCII_TO_HID: Readonly<Record<string, [number, boolean]>> = {
  a: [0x04, false], b: [0x05, false], c: [0x06, false], d: [0x07, false],
  e: [0x08, false], f: [0x09, false], g: [0x0a, false], h: [0x0b, false],
  i: [0x0c, false], j: [0x0d, false], k: [0x0e, false], l: [0x0f, false],
  m: [0x10, false], n: [0x11, false], o: [0x12, false], p: [0x13, false],
  q: [0x14, false], r: [0x15, false], s: [0x16, false], t: [0x17, false],
  u: [0x18, false], v: [0x19, false], w: [0x1a, false], x: [0x1b, false],
  y: [0x1c, false], z: [0x1d, false],
  "1": [0x1e, false], "2": [0x1f, false], "3": [0x20, false], "4": [0x21, false], "5": [0x22, false],
  "6": [0x23, false], "7": [0x24, false], "8": [0x25, false], "9": [0x26, false], "0": [0x27, false],
  "!": [0x1e, true], "@": [0x1f, true], "#": [0x20, true], "$": [0x21, true], "%": [0x22, true],
  "^": [0x23, true], "&": [0x24, true], "*": [0x25, true], "(": [0x26, true], ")": [0x27, true],
  "\n": [0x28, false], "\t": [0x2b, false], " ": [0x2c, false],
  "-": [0x2d, false], "_": [0x2d, true], "=": [0x2e, false], "+": [0x2e, true],
  "[": [0x2f, false], "{": [0x2f, true], "]": [0x30, false], "}": [0x30, true],
  "\\": [0x31, false], "|": [0x31, true], ";": [0x33, false], ":": [0x33, true],
  "'": [0x34, false], "\"": [0x34, true], "`": [0x35, false], "~": [0x35, true],
  ",": [0x36, false], "<": [0x36, true], ".": [0x37, false], ">": [0x37, true],
  "/": [0x38, false], "?": [0x38, true],
};

/** Convert ASCII text (including uppercase, punctuation, Enter, Tab) into HID keystroke MacroEvents. */
export function textToMacroEvents(text: string, delayMs = 20): MacroEvent[] {
  const d = Math.max(1, Math.min(0xffff, Math.round(delayMs)));
  const events: MacroEvent[] = [];
  for (const ch of text) {
    let mapping = ASCII_TO_HID[ch];
    if (!mapping && ch >= "A" && ch <= "Z") {
      const lower = ASCII_TO_HID[ch.toLowerCase()];
      if (lower) mapping = [lower[0], true];
    }
    if (!mapping) continue;
    const [hid, shifted] = mapping;
    if (shifted) events.push({ code: 0xe1, down: true, delayMs: d });
    events.push({ code: hid, down: true, delayMs: d });
    events.push({ code: hid, down: false, delayMs: d });
    if (shifted) events.push({ code: 0xe1, down: false, delayMs: d });
  }
  return events;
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
  if (!Number.isFinite(repeat)) throw new Error("Macro repeat count must be a finite number");
  for (let i = 0; i < events.length; i++) {
    const c = events[i].code;
    if (!Number.isInteger(c) || c < 1 || c > 0xff) {
      throw new Error(`Macro event ${i + 1}: only 8-bit HID keycodes and mouse buttons (1..255) are supported in onboard macros`);
    }
    if (!Number.isFinite(events[i].delayMs)) {
      throw new Error(`Macro event ${i + 1}: delay must be a finite number`);
    }
  }
  if (!events.length) return { raw, bytesUsed: 0 };

  const rep = Math.max(0, Math.min(0xffff, Math.round(repeat)));
  raw[0] = rep & 0xff;
  raw[1] = (rep >> 8) & 0xff;

  let pos = 2;
  for (const ev of events) {
    const hid = ev.code;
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
  const valid = events.filter((e) => Number.isInteger(e.code) && e.code >= 1 && e.code <= 0xff);
  if (!valid.length) return 0;
  let bytes = 4; // 2B repeat header + 2B zero terminator
  for (const ev of valid) {
    const delay = Number.isFinite(ev.delayMs) ? Math.max(0, Math.min(0xffff, Math.round(ev.delayMs))) : 0;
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
  NumpadDecimal: 0x63, IntlBackslash: 0x64, ContextMenu: 0x65, NumpadEqual: 0x67,
  F13: 0x68, F14: 0x69, F15: 0x6a, F16: 0x6b, F17: 0x6c, F18: 0x6d,
  F19: 0x6e, F20: 0x6f, F21: 0x70, F22: 0x71, F23: 0x72, F24: 0x73,
  IntlRo: 0x87, KanaMode: 0x88, IntlYen: 0x89, Convert: 0x8a, NonConvert: 0x8b,
  ControlLeft: 0xe0, ShiftLeft: 0xe1, AltLeft: 0xe2, MetaLeft: 0xe3,
  ControlRight: 0xe4, ShiftRight: 0xe5, AltRight: 0xe6, MetaRight: 0xe7,
};

/** Resolve a physical KeyboardEvent.code to a catalogue Keycode (respecting optional filter). */
export function resolveDomCodeKeycode<T extends { code: number }>(
  domCode: string,
  keycodes: readonly T[],
  filter?: (k: T) => boolean,
): T | null {
  const hid = DOM_CODE_TO_HID[domCode];
  if (hid == null) return null;
  const found = keycodes.find((k) => k.code === hid);
  if (!found) return null;
  if (filter && !filter(found)) return null;
  return found;
}

export const MACRO_FILE_FORMAT = "kaekey-macro" as const;
/** Format tag of macro files exported before the rename to Kaekey; still accepted on import. */
const LEGACY_MACRO_FILE_FORMAT = "viber-macro";
export const MACRO_FILE_VERSION = 1;

export interface KaekeyMacroFile {
  format: typeof MACRO_FILE_FORMAT;
  version: number;
  exportedAt: string;
  name?: string;
  repeat: number;
  events: MacroEvent[];
}

/** Package a single macro slot as a standalone portable JSON object. */
export function exportSingleMacro(events: MacroEvent[], repeat = 1, name?: string): KaekeyMacroFile {
  return {
    format: MACRO_FILE_FORMAT,
    version: MACRO_FILE_VERSION,
    exportedAt: new Date().toISOString(),
    ...(name?.trim() ? { name: name.trim() } : {}),
    repeat: Math.max(1, Math.min(0xffff, Math.round(repeat) || 1)),
    events: events.map((e) => ({
      code: e.code & 0xff,
      down: !!e.down,
      delayMs: Math.max(0, Math.min(0xffff, Math.round(e.delayMs) || 0)),
    })),
  };
}

/** Validate and normalize an imported standalone macro JSON object. */
export function validateSingleMacro(raw: unknown): { repeat: number; events: MacroEvent[]; name?: string } {
  if (!raw || typeof raw !== "object") throw new Error("Macro file is not a JSON object");
  const obj = raw as Record<string, unknown>;
  if (obj.format !== MACRO_FILE_FORMAT && obj.format !== LEGACY_MACRO_FILE_FORMAT) {
    throw new Error(`Unsupported macro format (expected "${MACRO_FILE_FORMAT}")`);
  }
  if (typeof obj.version !== "number" || obj.version > MACRO_FILE_VERSION) {
    throw new Error(`Unsupported macro file version: ${String(obj.version)}`);
  }
  if (!Array.isArray(obj.events)) {
    throw new Error("Macro file is missing an events array");
  }
  const events: MacroEvent[] = [];
  for (let i = 0; i < obj.events.length; i++) {
    const item = obj.events[i] as Record<string, unknown> | null;
    if (!item || typeof item !== "object" || typeof item.code !== "number" || typeof item.down !== "boolean") {
      throw new Error(`Invalid macro event at index ${i}`);
    }
    if (!Number.isInteger(item.code) || item.code < 1 || item.code > 0xff) {
      throw new Error(`Invalid keycode ${item.code} at event ${i} (expected 1..255)`);
    }
    const delayMs = typeof item.delayMs === "number" && Number.isFinite(item.delayMs)
      ? Math.max(0, Math.min(0xffff, Math.round(item.delayMs)))
      : 20;
    events.push({ code: item.code, down: item.down, delayMs });
  }
  const bytes = measureEpomakerMacroBytes(events);
  if (bytes > MACRO_TOTAL_BYTES) {
    throw new Error(`Imported macro is ${bytes} bytes (exceeds ${MACRO_TOTAL_BYTES}-byte onboard limit)`);
  }
  const repeat = typeof obj.repeat === "number" && Number.isFinite(obj.repeat)
    ? Math.max(1, Math.min(0xffff, Math.round(obj.repeat)))
    : 1;
  const name = typeof obj.name === "string" && obj.name.trim() ? obj.name.trim() : undefined;
  return { repeat, events, name };
}
