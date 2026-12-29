// AULA HE keyboard driver (WIN 68 HE MAX): actuation, rapid trigger, dead zones, per-key switch
// types, live travel, live and saved lighting, profiles, remapping (base + Fn1-3), advanced keys
// (mod-tap, toggle, release, DKS, multi-point, SOCD, depth duel), and device settings.
//
// Transport-agnostic: protocol bytes come from the WebAssembly core (AulaCore) and travel over
// any ReportTransport (WebHID in the browser, hidraw in tests). Keyboard definitions give each key
// a `code`: the keyboard's own matrix keycode, which is also how per-key commands address it.
// The work lives in aula/: context.ts (serialized I/O, key maps), magnetic.ts, lighting.ts, settings.ts.

import { validateAdvancedKey } from "./advanced-key.ts";
import { ORDER, type AulaCore } from "../core/aula-core.ts";
import type { ReportTransport } from "../transport/types.ts";
import type {
  AdvancedKey,
  DeadzoneChange,
  DeviceSettings,
  KeyboardDefinition,
  KeyMap,
  KeySettings,
  LightingInfo,
  LightingSettings,
  ProfileInfo,
  Rgb,
  SwitchOption,
} from "../types.ts";
import { AulaContext, type AulaTiming } from "./aula/context.ts";
import { AulaLightingController, validateLightingChange } from "./aula/lighting.ts";
import * as magnetic from "./aula/magnetic.ts";
import * as settings from "./aula/settings.ts";
import { aulaSwitchOptions } from "./aula/switches.ts";
import { Driver, FeatureNotImplemented, type Feature, type RapidTriggerChange } from "./base.ts";
import { DRIVER_FAMILIES } from "./families.ts";

export { AULA_EFFECT_DIRECTIONS, AULA_EFFECTS, AULA_SLEEP_OPTIONS } from "./aula/constants.ts";
export { aulaSwitchOptions } from "./aula/switches.ts";

const AULA_META = DRIVER_FAMILIES.aula;

export class AulaDriver extends Driver {
  static readonly id = "aula";
  static readonly label = "AULA";
  override readonly advancedKeyTypes = AULA_META.advancedKeyTypes;
  override readonly advancedKeyCode = AULA_META.advancedKeyCode;
  readonly layers = AULA_META.layers;
  readonly keycodeSet = AULA_META.keycodeSet;
  /** Filled from the keyboard's switch list on open (field 25 = position in that list). */
  override switchTypes: readonly SwitchOption[] = [];
  /** Field 24 (release point) reads back as unset on this firmware and the official app never writes it. */
  override readonly releasePoint = AULA_META.releasePoint;

  private readonly ctx: AulaContext;
  private readonly lighting: AulaLightingController;
  private facts: Record<string, string> = {};

  private readonly baseCapabilities: readonly Feature[];

  constructor(definition: KeyboardDefinition, transport: ReportTransport, core: AulaCore, timing?: AulaTiming) {
    super(definition);
    this.ctx = new AulaContext(definition, transport, core, timing);
    this.lighting = new AulaLightingController(this.ctx);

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
      "polling_rate",
      "os_mode",
    ];
    // "super response" only where the official app offers it (definition: "driverOptions": {"superResponse": true})
    if (definition.driverOptions?.superResponse) caps.push("low_latency");
    this.baseCapabilities = caps;
    this.setCapabilities(caps);
  }

  // ---- lifecycle -----------------------------------------------------------

  async open() {
    const { core } = this.ctx;
    const sync = core.decodeSync(await this.ctx.ask(core.sync()));
    if (sync.bootloader) throw new Error("Keyboard is in bootloader mode; refusing to touch it.");
    const name = core.decodeName(await this.ctx.ask(core.query(ORDER.name)));
    const protocol = core.decodeVersion(await this.ctx.ask(core.query(ORDER.protocolVersion)));
    const travel = core.decodePrecision(await this.ctx.ask(core.query(ORDER.precision)));
    // Reset per-instance negotiated state before applying discovered capabilities/switches.
    this.setCapabilities(this.baseCapabilities);
    this.switchTypes = this.definition.switchTypes?.length ? this.definition.switchTypes : [];
    // Per-key dead zones since protocol 1.0.1, per-key switches since 1.0.2 (the official app's gates).
    const atLeast = (v: string) => protocol.localeCompare(v, undefined, { numeric: true }) >= 0;
    if (!atLeast("1.0.1")) this._capabilities.delete("deadzones");
    if (atLeast("1.0.2")) {
      this.switchTypes = aulaSwitchOptions(core.decodeSwitchList(await this.ctx.ask(core.query(ORDER.switchList))));
    }
    await this.ctx.loadMatrix();

    this.facts = {
      Model: name, Firmware: sync.firmware, Protocol: protocol,
      Travel: `${travel.minUm / 1000}–${travel.maxUm / 1000} mm`, Built: sync.buildDate,
    };
    if (this.switchTypes.length) this.facts.Switches = this.switchTypes.map((s) => s.name).join(", ");
  }

  async close() {
    try {
      if (this.lighting.hasLiveTakeover) await this.lighting.rgbLiveRelease();
    } finally {
      this.ctx.cancelPendingDrain();
      await this.ctx.transport.close();
    }
  }

  info() { return this.facts; }

  // ---- per-key performance & live travel -----------------------------------

  getKeySettings(signal?: AbortSignal): Promise<KeyMap<KeySettings>> {
    return this.ctx.serialize(() => magnetic.getKeySettings(this.ctx, {
      deadzones: this.has("deadzones"), switchCount: this.switchTypes.length,
    }, signal), signal);
  }
  setActuation(keyIds: string[], mm: number) { return magnetic.setActuation(this.ctx, keyIds, mm); }
  setRapidTrigger(keyIds: string[], change: RapidTriggerChange) { return magnetic.setRapidTrigger(this.ctx, keyIds, change); }
  setDeadzones(keyIds: string[], change: DeadzoneChange) {
    if (!this.has("deadzones")) return Promise.reject(new FeatureNotImplemented("deadzones"));
    return magnetic.setDeadzones(this.ctx, keyIds, change);
  }
  setSwitchType(keyIds: string[], switchId: number) {
    if (!this.has("deadzones")) return Promise.reject(new FeatureNotImplemented("deadzones"));
    return magnetic.setSwitchType(this.ctx, keyIds, switchId, this.switchTypes);
  }
  telemetry(signal?: AbortSignal, focusKeyId?: string): Promise<KeyMap<number>> {
    return magnetic.telemetry(this.ctx, focusKeyId, signal);
  }

  // ---- lighting (live, saved, per-key colours) -----------------------------

  override readonly validateLightingChange = validateLightingChange;
  rgbLiveSet(colors: KeyMap<Rgb>) { return this.ctx.serialize(() => this.lighting.rgbLiveSet(colors)); }
  rgbLiveRelease() { return this.ctx.serialize(() => this.lighting.rgbLiveRelease()); }
  getLighting(signal?: AbortSignal): Promise<LightingInfo> {
    return this.ctx.serialize(() => this.lighting.getLighting(signal), signal);
  }
  setLighting(change: Partial<LightingSettings>) { return this.ctx.serialize(() => this.lighting.setLighting(change)); }
  getKeyColors(_slot = 0, signal?: AbortSignal): Promise<KeyMap<Rgb>> { return this.lighting.getKeyColors(signal); }
  setKeyColors(colors: KeyMap<Rgb>) { return this.lighting.setKeyColors(colors); }

  // ---- profiles & keymaps --------------------------------------------------

  getProfiles(signal?: AbortSignal): Promise<ProfileInfo> { return settings.getProfiles(this.ctx, signal); }
  setActiveProfile(index: number) { return settings.setActiveProfile(this.ctx, index); }
  renameProfile(index: number, name: string) { return settings.renameProfile(this.ctx, index, name); }
  getKeymap(layer: number, signal?: AbortSignal): Promise<KeyMap<number>> { return settings.getKeymap(this.ctx, layer, signal); }
  setKeymap(layer: number, changes: KeyMap<number>) { return settings.setKeymap(this.ctx, layer, this.layers, changes); }

  // ---- advanced keys -------------------------------------------------------

  getAdvancedKeys(signal?: AbortSignal): Promise<AdvancedKey[]> { return magnetic.getAdvancedKeys(this.ctx, signal); }
  override samePhysicalKey(a: string, b: string) { return this.ctx.codeOf(a) === this.ctx.codeOf(b); }
  async setAdvancedKey(item: AdvancedKey) {
    validateAdvancedKey(this, item);
    await magnetic.setAdvancedKey(this.ctx, item);
  }
  clearAdvancedKey(keyId: string) { return magnetic.clearAdvancedKey(this.ctx, keyId); }

  // ---- device settings -----------------------------------------------------

  getDeviceSettings(signal?: AbortSignal): Promise<DeviceSettings> {
    return this.ctx.serialize(() => settings.getDeviceSettings(this.ctx, signal), signal);
  }
  setDeviceSettings(change: DeviceSettings) { return this.ctx.serialize(() => settings.setDeviceSettings(this.ctx, change)); }
}
