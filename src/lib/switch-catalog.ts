// Full synchronous switch catalogue barrel (re-exports switch-catalog-core + eager switch-database).
// App runtime code (state.svelte.ts, Switches.svelte) imports switch-catalog-core.ts and loads
// switch-database.ts on demand so the 3,200+ line switch database stays out of the initial bundle.

import type { SwitchOption } from "./types.ts";
import {
  NATIVE_SWITCH_PRESETS,
  buildSwitchCatalog as buildSwitchCatalogCore,
  resolveNativePresets as resolveNativePresetsCore,
  type CatalogSwitch,
} from "./switch-catalog-core.ts";
import { THIRD_PARTY_SWITCHES } from "./switch-database.ts";

export * from "./switch-catalog-core.ts";
export { THIRD_PARTY_SWITCHES };

export const BUILTIN_SWITCH_CATALOG: readonly CatalogSwitch[] = [
  ...NATIVE_SWITCH_PRESETS,
  ...THIRD_PARTY_SWITCHES,
];

export function resolveNativePresets(
  switchTypes: readonly SwitchOption[],
  thirdPartySwitches: readonly CatalogSwitch[] = THIRD_PARTY_SWITCHES,
): CatalogSwitch[] {
  return resolveNativePresetsCore(switchTypes, thirdPartySwitches);
}

export function buildSwitchCatalog(
  switchTypes: readonly SwitchOption[],
  customSwitches: readonly CatalogSwitch[] = [],
  thirdPartySwitches: readonly CatalogSwitch[] = THIRD_PARTY_SWITCHES,
): { nativePresets: CatalogSwitch[]; allSwitches: CatalogSwitch[] } {
  return buildSwitchCatalogCore(switchTypes, customSwitches, thirdPartySwitches);
}
