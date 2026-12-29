// Side-effect-free checks shared by direct writes and backup preparation.
// Callers can attach a section path to the offending field without parsing error text.
import type { AdvancedKey } from "../types.ts";
import type { Driver } from "./base.ts";
import { checkedUm } from "./shared.ts";

export function validateAdvancedKey(
  driver: Driver,
  item: AdvancedKey,
  fail: (field: string, message: string) => never = (field, message) => {
    throw new Error(`${field}: ${message}`);
  },
): void {
  if (driver.advancedKeyTypes && !driver.advancedKeyTypes.has(item.type)) {
    fail("type", `unsupported advanced key type ${item.type}`);
  }
  if ("other" in item && driver.samePhysicalKey(item.key, item.other)) {
    fail("other", "a pair requires two distinct keys");
  }

  const code = (value: number, field: string, optional = false) => {
    if (optional && value === 0) return;
    if (!Number.isInteger(value) || value < 0 || (driver.advancedKeyCode && !driver.advancedKeyCode(value))) {
      fail(field, `unsupported action keycode ${value}`);
    }
  };
  const depth = (value: number, field: string, range?: readonly [number, number] | null) => {
    if (!Number.isFinite(value)) fail(field, "expected a finite depth");
    if (driver.travelRangePolicy === "clamp") return;
    const { min, max } = driver.definition.travel;
    const [lo, hi] = range ?? [min, max];
    try {
      checkedUm(value, lo, hi, "depth");
    } catch (e) {
      fail(field, (e as Error).message);
    }
  };

  if ("holdMs" in item && (!Number.isFinite(item.holdMs) || item.holdMs < 0)) {
    fail("holdMs", "expected a finite non-negative hold time");
  }
  if ("codes" in item) {
    item.codes.forEach((c, i) => code(c, `codes[${i}]`, true));
  }
  switch (item.type) {
    case "mod_tap":
      code(item.tap, "tap");
      code(item.hold, "hold");
      break;
    case "toggle":
    case "release":
      code(item.code, "code");
      break;
    case "dks":
      if (item.codes.length > 4 || !item.codes.some(Boolean)) fail("codes", "DKS needs 1–4 actions");
      if (item.codes.length !== item.masks.length) fail("masks", "expected one mask per action");
      item.masks.forEach((mask, i) => {
        if (!Number.isInteger(mask) || mask < 0 || mask > 255) fail(`masks[${i}]`, "expected a byte");
      });
      depth(item.depth, "depth", driver.advancedKeyConstraints.dksDepthRange);
      break;
    case "multi_point":
      if (item.codes.length > 3 || !item.codes.some(Boolean)) fail("codes", "multi-point needs 1–3 actions");
      if (item.depths.length !== item.codes.length) fail("depths", "expected one depth per action");
      item.depths.forEach((d, i) => depth(d, `depths[${i}]`));
      break;
    case "socd": {
      const modes = driver.advancedKeyConstraints.socdModes;
      if (modes.length && !modes.includes(item.mode)) fail("mode", `unsupported SOCD mode ${item.mode}`);
      break;
    }
    case "combo_burst": {
      const count = item.codes.filter(Boolean).length;
      if (count < 2 || count > 3) fail("codes", "Combo Burst needs 2 or 3 keys");
      break;
    }
  }
}
