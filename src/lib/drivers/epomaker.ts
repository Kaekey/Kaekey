// Epomaker RY5088 Hall-effect keyboard driver (G84 HE JIS): actuation, rapid trigger,
// live travel, live and saved lighting, onboard profiles, remapping (base + Win/Mac Fn
// layers), advanced keys (Mod-Tap, Toggle, DKS, SOCD, Combo Burst), macros, and settings.
//
// Transport-agnostic: protocol bytes come from the WebAssembly core (EpomakerCore) and
// travel over any FeatureReportTransport (WebHID in the browser, mock/hidraw in tests).
// Keyboard definitions give each key a `slot` (0..127 RY5088 column-major matrix index,
// also used by saved 0x0C USERPIC per-key RGB) and an optional `sync` index or index list
// (0..125 row-major 6x21 LED grid index used by live 0x0F SYNC_COLOR frames).

import { validateAdvancedKey } from "./advanced-key.ts";
import { PROFILES, type EpomakerCore } from "../core/epomaker-core.ts";
import { isWirelessFeatureTransport, type FeatureReportTransport } from "../transport/types.ts";
import type {
  AdvancedKey,
  DeadzoneChange,
  DeviceSettings,
  KeyboardDefinition,
  KeyMap,
  KeySettings,
  LightingInfo,
  LightingSettings,
  MacroEvent,
  MacroInfo,
  ProfileInfo,
  Rgb,
  SideLightingInfo,
  SideLightingSettings,
} from "../types.ts";
import { Driver, FeatureNotImplemented, type Feature, type RapidTriggerChange } from "./base.ts";
import { requireFinite } from "./epomaker/constants.ts";
import { EpomakerContext, type EpomakerTiming } from "./epomaker/context.ts";
import { EpomakerLightingController } from "./epomaker/lighting.ts";
import * as magnetic from "./epomaker/magnetic.ts";
import * as settings from "./epomaker/settings.ts";
import { DRIVER_FAMILIES } from "./families.ts";

export {
  EPOMAKER_ADVANCED_KEY_TYPES,
  EPOMAKER_EFFECT_DIRECTIONS,
  EPOMAKER_EFFECT_ENTRIES,
  EPOMAKER_EFFECTS,
  EPOMAKER_SIDE_EFFECT_ENTRIES,
  EPOMAKER_SIDE_EFFECTS,
  EPOMAKER_SLEEP_OPTIONS,
  EPOMAKER_SWITCH_TYPES,
} from "./epomaker/constants.ts";
export type { EpomakerTiming, KeyValueStorage } from "./epomaker/context.ts";

const EPOMAKER_META = DRIVER_FAMILIES.epomaker;

export class EpomakerDriver extends Driver {
  static readonly id = "epomaker";
  static readonly label = "Epomaker";
  readonly layers = EPOMAKER_META.layers;
  /** Only layer 0 (base) is stored per profile; Fn1..Fn3 are global per-OS layers. */
  override readonly profileLayers = EPOMAKER_META.profileLayers;
  readonly keycodeSet = EPOMAKER_META.keycodeSet;
  override readonly keycodeCodec = EPOMAKER_META.keycodeCodec;
  override readonly macroCodec = EPOMAKER_META.macroCodec;
  readonly canRenameProfiles = EPOMAKER_META.canRenameProfiles;
  readonly advancedKeyTypes = EPOMAKER_META.advancedKeyTypes;
  /** Advanced keys hold one 8-bit HID usage per action: no media, mouse, Fn, macro or modifier-combo codes. */
  readonly advancedKeyCode = EPOMAKER_META.advancedKeyCode;
  override readonly advancedKeyConstraints = EPOMAKER_META.advancedKeyConstraints;
  override readonly switchTypes = EPOMAKER_META.defaultSwitchTypes;
  /** RY5088 stores SUBOP 252 switch calibration in a single global flash sector shared across profiles. */
  override readonly switchesGlobal = EPOMAKER_META.switchesGlobal;
  /** RY5088 setters clamp finite out-of-range travel/deadzone/switch values to firmware bounds. */
  override readonly travelRangePolicy = "clamp" as const;

  private readonly ctx: EpomakerContext;
  private readonly lighting: EpomakerLightingController;
  private facts: Record<string, string> = {};

  constructor(
    definition: KeyboardDefinition,
    transport: FeatureReportTransport,
    core: EpomakerCore,
    timing: EpomakerTiming = {},
  ) {
    super(definition);
    this.ctx = new EpomakerContext(definition, transport, core, timing);
    this.lighting = new EpomakerLightingController(this.ctx);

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
    this.setCapabilities(caps);
  }

  // ---- lifecycle -----------------------------------------------------------

  async open() {
    await this.ctx.serialize(async () => {
      const ident = this.ctx.core.decodeUsbVersion(await this.ctx.queryRaw(this.ctx.core.getUsbVersion()));
      const feat = this.ctx.core.decodeFeatureList(await this.ctx.queryRaw(this.ctx.core.getFeatureList()));
      let rfVer: number | null = null;
      try {
        rfVer = this.ctx.core.decodeRfVersion(await this.ctx.queryRaw(this.ctx.core.getRfVersion()));
      } catch {
        this.ctx.session.signal.throwIfAborted();
        // Optional over 2.4 GHz RF.
      }
      let battery: number | null = null;
      if (!isWirelessFeatureTransport(this.ctx.transport)) {
        try {
          battery = this.ctx.core.decodeBattery(await this.ctx.queryRaw(this.ctx.core.getBattery()));
        } catch {
          this.ctx.session.signal.throwIfAborted();
          // Optional if firmware doesn't echo 0x82.
        }
      }

      const facts: Record<string, string> = {
        Model: this.definition.name,
        "Device ID": String(ident.deviceId),
        Firmware: `0x${ident.usbVersion.toString(16).toUpperCase().padStart(4, "0")}`,
        Precision: feat.precisionMm,
        Travel: `${this.definition.travel.min}–${this.definition.travel.max} mm`,
      };
      if (this.ctx.connectionLabel) facts.Connection = this.ctx.connectionLabel;
      if (rfVer != null) facts["RF Firmware"] = `0x${rfVer.toString(16).toUpperCase().padStart(4, "0")}`;
      if (battery != null) facts.Battery = `${battery}%`;
      this.facts = facts;
    });
  }

  close() {
    return this.ctx.session.close(this.ctx.transport, signal => this.lighting.releaseOnClose(signal));
  }

  override get wireless(): boolean {
    return isWirelessFeatureTransport(this.ctx.transport) || /2\.4|dongle/i.test(this.ctx.connectionLabel ?? "");
  }

  override async refreshStatus(signal?: AbortSignal): Promise<void> {
    if (!isWirelessFeatureTransport(this.ctx.transport)) return;
    const wireless = this.ctx.transport;
    await this.ctx.serialize(async () => {
      await this.ctx.session.io(stop => wireless.refreshStatus(stop));
    }, signal);
  }

  info() {
    if (!isWirelessFeatureTransport(this.ctx.transport)) return this.facts;
    const { status } = this.ctx.transport;
    const out = { ...this.facts };
    if (status.battery != null) {
      out.Battery = status.charging ? `${status.battery}% (charging)` : `${status.battery}%`;
    }
    if (!status.online) out.Connection = `${this.ctx.connectionLabel ?? "2.4 GHz dongle"} (sleeping)`;
    return out;
  }

  // ---- per-key performance & live travel -----------------------------------

  getKeySettings(signal?: AbortSignal): Promise<KeyMap<KeySettings>> { return magnetic.getKeySettings(this.ctx, signal); }
  setActuation(keyIds: string[], mm: number) { return magnetic.setActuation(this.ctx, keyIds, mm); }
  setDeadzones(keyIds: string[], change: DeadzoneChange) { return magnetic.setDeadzones(this.ctx, keyIds, change); }
  setSwitchType(keyIds: string[], switchId: number) { return magnetic.setSwitchType(this.ctx, keyIds, switchId); }
  setRapidTrigger(keyIds: string[], change: RapidTriggerChange) { return magnetic.setRapidTrigger(this.ctx, keyIds, change); }
  telemetry(signal?: AbortSignal, focusKeyId?: string): Promise<KeyMap<number>> {
    return magnetic.telemetry(this.ctx, signal, focusKeyId);
  }

  // ---- lighting (live, saved, side bar, per-key slots) ---------------------

  rgbLiveSet(colors: KeyMap<Rgb>) { return this.lighting.rgbLiveSet(colors); }
  rgbLiveRelease() { return this.lighting.rgbLiveRelease(); }
  getLighting(signal?: AbortSignal): Promise<LightingInfo> { return this.lighting.getLighting(signal); }
  setLighting(change: Partial<LightingSettings>) { return this.lighting.setLighting(change); }
  getSideLighting(signal?: AbortSignal): Promise<SideLightingInfo> {
    if (!this.has("rgb_side")) return Promise.reject(new FeatureNotImplemented("rgb_side"));
    return this.lighting.getSideLighting(signal);
  }
  setSideLighting(change: Partial<SideLightingSettings>) {
    if (!this.has("rgb_side")) return Promise.reject(new FeatureNotImplemented("rgb_side"));
    return this.lighting.setSideLighting(change);
  }
  getKeyColors(slot?: number, signal?: AbortSignal): Promise<KeyMap<Rgb>> { return this.lighting.getKeyColors(slot, signal); }
  setKeyColors(colors: KeyMap<Rgb>, slot?: number) { return this.lighting.setKeyColors(colors, slot); }

  // ---- profiles, keymaps & onboard macros ----------------------------------

  getProfiles(signal?: AbortSignal): Promise<ProfileInfo> { return settings.getProfiles(this.ctx, signal); }
  async setActiveProfile(index: number) {
    requireFinite(index, "profile");
    if (!Number.isInteger(index) || index < 0 || index >= PROFILES) {
      throw new Error(`profile must be 0-${PROFILES - 1}`);
    }
    // Restore the outgoing profile's lighting before switching so savedLighting never leaks across profiles.
    if (this.lighting.hasLiveTakeover) await this.lighting.rgbLiveRelease();
    await settings.setActiveProfile(this.ctx, index);
  }
  async renameProfile(_index: number, _name: string) {
    throw new Error("Epomaker G84 HE does not store onboard profile names");
  }
  getKeymap(layer: number, signal?: AbortSignal): Promise<KeyMap<number>> { return settings.getKeymap(this.ctx, layer, this.layers, signal); }
  setKeymap(layer: number, changes: KeyMap<number>) { return settings.setKeymap(this.ctx, layer, this.layers, changes); }
  getMacros(signal?: AbortSignal): Promise<MacroInfo> { return settings.getMacros(this.ctx, signal); }
  setMacro(slot: number, events: MacroEvent[], repeat = 1) { return settings.setMacro(this.ctx, slot, events, repeat); }
  clearMacro(slot: number) { return settings.clearMacro(this.ctx, slot); }

  // ---- advanced keys -------------------------------------------------------

  getAdvancedKeys(signal?: AbortSignal): Promise<AdvancedKey[]> { return magnetic.getAdvancedKeys(this.ctx, signal); }
  clearAdvancedKey(keyId: string) { return magnetic.clearAdvancedKey(this.ctx, keyId); }
  override samePhysicalKey(a: string, b: string) { return this.ctx.slotOf(a) === this.ctx.slotOf(b); }
  async setAdvancedKey(item: AdvancedKey) {
    validateAdvancedKey(this, item);
    await magnetic.setAdvancedKey(this.ctx, item);
  }

  // ---- device settings -----------------------------------------------------

  getDeviceSettings(signal?: AbortSignal): Promise<DeviceSettings> { return settings.getDeviceSettings(this.ctx, signal); }
  setDeviceSettings(change: DeviceSettings) { return settings.setDeviceSettings(this.ctx, change); }
}
