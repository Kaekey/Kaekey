// SayoDevice v2 Hall-effect keyboard driver (verified on SayoDevice O3C, 0x8089:0x0009):
// per-key actuation, rapid trigger, and live analog travel telemetry.
//
// Transport-agnostic: protocol bytes come from the WebAssembly core (SayoDeviceCore) and travel
// over any ReportTransport configured for HID Report ID 0x22 (WebHID, native hidapi, hidraw, mock).
// Keyboard definitions give each key an `index` (0-based AnalogKeyInfo2 / HallInfoUm slot).
// The work lives in sayodevice/: constants.ts, context.ts (serialized I/O, key maps), magnetic.ts.

import { CMD, type SayoDeviceCore } from "../core/sayodevice-core.ts";
import type { ReportTransport } from "../transport/types.ts";
import type { KeyboardDefinition, KeyMap, KeySettings } from "../types.ts";
import { Driver, FeatureNotImplemented, type RapidTriggerChange } from "./base.ts";
import { SayoDeviceContext, type SayoDeviceTiming } from "./sayodevice/context.ts";
import * as magnetic from "./sayodevice/magnetic.ts";

export type { SayoDeviceTiming } from "./sayodevice/context.ts";

export class SayoDeviceDriver extends Driver {
  static readonly id = "sayodevice";
  static readonly label = "SayoDevice";

  private readonly ctx: SayoDeviceContext;
  private facts: Record<string, string> = {};

  constructor(
    definition: KeyboardDefinition,
    transport: ReportTransport,
    core: SayoDeviceCore,
    timing: SayoDeviceTiming = {},
  ) {
    super(definition);
    this.ctx = new SayoDeviceContext(definition, transport, core, timing);
    this.setCapabilities(["actuation", "rapid_trigger", "telemetry"]);
  }

  // ---- lifecycle -----------------------------------------------------------

  async open(): Promise<void> {
    this.ctx.resetSync();
    const { core } = this.ctx;
    const info = core.decodeDeviceInfo(await this.ctx.ask(core.deviceInfo()));
    // Bootloader / recovery firmware does not advertise AnalogKeyInfo2 (0x1c) or SaveAll (0x0d).
    if (info.modelCode === 0 || !info.apiList.includes(CMD.analogKey2) || !info.apiList.includes(CMD.saveAll)) {
      throw new Error("Device is in bootloader or unsupported mode (missing AnalogKey2/SaveAll); refusing to touch it.");
    }
    this.setCapabilities(["actuation", "rapid_trigger", "telemetry"]);
    // Gate live travel telemetry on cmd 0x15 advertisement, matching the vendor configurator.
    if (!info.apiList.includes(CMD.hallInfoUm)) {
      this._capabilities.delete("telemetry");
    }

    const name = core.decodeDeviceName(await this.ctx.ask(core.deviceName()));
    const sys = core.decodeSystemInfo(await this.ctx.ask(core.systemInfo()));
    const fwHex = `0x${info.firmwareVersion.toString(16).padStart(4, "0")}`;
    const vidHex = `0x${sys.vid.toString(16).padStart(4, "0")}`;
    const pidHex = `0x${sys.pid.toString(16).padStart(4, "0")}`;

    this.facts = {
      Model: name || this.definition.name,
      Firmware: fwHex,
      Display: `${sys.lcdWidth}×${sys.lcdHeight} @ ${sys.lcdHz} Hz`,
      USB: `${vidHex}:${pidHex}`,
    };
  }

  async close(): Promise<void> {
    this.ctx.cancelPendingDrain();
    this.ctx.resetSync();
    await this.ctx.transport.close();
  }

  info(): Record<string, string> {
    return this.facts;
  }

  // ---- per-key performance & live travel -----------------------------------

  getKeySettings(signal?: AbortSignal): Promise<KeyMap<KeySettings>> {
    return magnetic.getKeySettings(this.ctx, signal);
  }

  setActuation(keyIds: string[], mm: number): Promise<void> {
    return magnetic.setActuation(this.ctx, keyIds, mm);
  }

  setRapidTrigger(keyIds: string[], change: RapidTriggerChange): Promise<void> {
    return magnetic.setRapidTrigger(this.ctx, keyIds, change);
  }

  telemetry(signal?: AbortSignal): Promise<KeyMap<number>> {
    if (!this.has("telemetry")) return Promise.reject(new FeatureNotImplemented("telemetry"));
    return magnetic.telemetry(this.ctx, signal);
  }
}
