// Page registry. Each page declares its navigation entry, how the keyboard view
// behaves, whether live telemetry should run, and what to draw on each key.

import type { Component } from "svelte";
import type { IconName } from "../lib/icons";
import type { OverlayFn } from "../lib/overlay";
import { app } from "../lib/state.svelte";
import { fmt } from "../lib/util";
import Actuation from "./Actuation.svelte";
import AdvancedKeys from "./AdvancedKeys.svelte";
import Help from "./Help.svelte";
import KeyTester from "./KeyTester.svelte";
import Lighting from "./Lighting.svelte";
import Macros from "./Macros.svelte";
import Profiles from "./Profiles.svelte";
import QuickSettings from "./QuickSettings.svelte";
import RapidTrigger from "./RapidTrigger.svelte";
import Remap from "./Remap.svelte";
import Settings from "./Settings.svelte";
import Switches from "./Switches.svelte";

export interface PageDef {
  id: string;
  title: string;
  icon: IconName;
  /** Sidebar group; pages without one are reached from the icon rail. */
  group?: "Profile" | "Configure";
  /** "select": keys can be selected · "view": read-only · "hidden": no keyboard. */
  keyboard: "select" | "view" | "hidden";
  /** Poll telemetry while open. */
  live?: boolean;
  /** Optional predicate to hide a page from the sidebar when unsupported by the connected keyboard. */
  visible?: () => boolean;
  overlay?: OverlayFn;
  component: Component;
}

const travel = () => app.def?.travel.max ?? 1;
const shortName = (n: string) => (n.length > 6 ? n.slice(0, 5) + "…" : n);
const ADV_SHORT: Record<string, string> = {
  mod_tap: "MT", toggle: "TGL", release: "REL", dks: "DKS", multi_point: "MPT", socd: "SOCD", depth_duel: "DUEL", combo_burst: "CMB", macro: "MAC",
};

function keyMeta(id: string) {
  const s = app.settings?.[id];
  const a = app.advanced.find((x) => x.key === id || ("other" in x && x.other === id));
  const adv = a ? (ADV_SHORT[a.type] ?? "ADV") : undefined;
  const swObj = app.switchForKey(id);
  const sw = !!(s?.switchType && app.driver?.switchTypes.length);
  const parts: string[] = [];
  if (s) {
    parts.push(`Actuation ${fmt(s.actuation)} mm`);
    if (s.rt) parts.push(`RT ${fmt(s.rtPress)}/${fmt(s.rtRelease)} mm`);
    if (swObj && app.driver?.switchTypes.length) parts.push(swObj.name);
  }
  if (adv) parts.push(`Advanced: ${adv}`);
  return { s, adv, sw, swObj, tooltip: parts.length ? parts.join(" · ") : undefined };
}

export const PAGES: PageDef[] = [
  { id: "quick", title: "Quick settings", icon: "bolt", group: "Profile", keyboard: "select", component: QuickSettings,
    overlay: (id) => {
      const { s, adv, sw, tooltip } = keyMeta(id);
      return s ? { sub: fmt(s.actuation), dot: s.rt, adv, sw, tooltip } : { adv, tooltip };
    } },
  { id: "profiles", title: "Profiles", icon: "profiles", group: "Profile", keyboard: "hidden", component: Profiles },
  { id: "actuation", title: "Actuation point", icon: "actuation", group: "Configure", keyboard: "select", live: true,
    component: Actuation,
    overlay: (id) => {
      const { s, adv, sw, tooltip } = keyMeta(id);
      return s
        ? { sub: fmt(s.actuation), fill: (app.telemetry[id] ?? 0) / travel(), dot: s.rt, adv, sw, tooltip }
        : { adv, tooltip };
    } },
  { id: "switches", title: "Switches", icon: "switch", group: "Configure", keyboard: "select", live: true,
    visible: () => !app.connected || (!!app.driver?.switchCatalog && app.driver.switchTypes.length > 0),
    component: Switches,
    overlay: (id) => {
      const s = app.settings?.[id];
      const swObj = app.switchForKey(id);
      const presetId = s?.switchType ?? 0;
      const v = app.telemetry[id] ?? 0;
      return swObj
        ? { sub: `#${presetId}`, tint: swObj.color, fill: v / travel(), tooltip: `${swObj.name} (Preset #${presetId})` }
        : { fill: v / travel() };
    } },
  { id: "rapid", title: "Rapid trigger", icon: "rapid", group: "Configure", keyboard: "select", component: RapidTrigger,
    overlay: (id) => {
      const { s, adv, sw, tooltip } = keyMeta(id);
      if (!s) return { adv, tooltip };
      const sub = !s.rt ? "" : s.rtPress === s.rtRelease ? fmt(s.rtPress) : `${fmt(s.rtPress)}/${fmt(s.rtRelease)}`;
      return { sub, dot: s.rt, adv, sw, tooltip };
    } },
  { id: "lighting", title: "Lighting", icon: "light", group: "Configure", keyboard: "select", component: Lighting,
    overlay: (id) => { const c = app.liveColors[id]; return c ? { bg: c } : {}; } },
  { id: "remap", title: "Remap", icon: "remap", group: "Configure", keyboard: "select", component: Remap,
    overlay: (id) => {
      const { adv, tooltip } = keyMeta(id);
      const code = app.remap.map?.[id];
      if (code == null || code === app.defaultKeycode(id, app.remap.layer)) return { adv, tooltip };
      return { sub: shortName(app.keycodeName(code)), dot: true, adv, tooltip };
    } },
  { id: "advanced", title: "Advanced keys", icon: "advanced", group: "Configure", keyboard: "select", component: AdvancedKeys,
    overlay: (id) => {
      const { s, adv, sw, tooltip } = keyMeta(id);
      return adv ? { sub: adv, dot: true, sw, tooltip } : (s ? { dot: s.rt, sw, tooltip } : {});
    } },
  { id: "macros", title: "Macros", icon: "macros", group: "Configure", keyboard: "select", component: Macros },
  { id: "tester", title: "Key tester", icon: "tester", group: "Configure", keyboard: "view", live: true, component: KeyTester,
    overlay: (id) => {
      const { s, adv, sw, tooltip } = keyMeta(id);
      const v = app.telemetry[id] ?? 0;
      return { fill: v / travel(), sub: v > 0.005 ? fmt(v) : "", dot: s?.rt, adv, sw, tooltip };
    } },
  { id: "settings", title: "Settings", icon: "settings", keyboard: "hidden", component: Settings },
  { id: "help", title: "Help", icon: "help", keyboard: "hidden", component: Help },
];

export const NAV_GROUPS = ["Profile", "Configure"] as const;
