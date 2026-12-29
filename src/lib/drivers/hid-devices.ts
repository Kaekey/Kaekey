// Device glue for every HID keyboard family, written once against HidBackend so it runs over
// WebHID (browser) and over the Rust side (desktop app) unchanged.
//
// A family is a HidFamily: which definitions it handles, its vendor interface, its protocol core,
// and how to build its driver from a device. Adding a family means adding one entry here; nothing
// in it may touch WebHID or Tauri directly (npm run check:platform enforces that).

import { AulaCore } from "../core/aula-core.ts";
import { EpomakerCore } from "../core/epomaker-core.ts";
import { SAYO_REPORT_ID, SayoDeviceCore } from "../core/sayodevice-core.ts";
import { EpomakerDongleTransport } from "../transport/epomaker-dongle.ts";
import type { HidBackend, HidDeviceRef, HidFilter } from "../transport/hid-backend.ts";
import type { KeyboardDefinition, UsbId } from "../types.ts";
import { AulaDriver } from "./aula.ts";
import type { Driver } from "./base.ts";
import { EpomakerDriver, type EpomakerTiming, type KeyValueStorage } from "./epomaker.ts";
import { SayoDeviceDriver } from "./sayodevice.ts";

export interface HidCoreLoaders {
  aula?: () => Promise<AulaCore>;
  epomaker?: () => Promise<EpomakerCore>;
  sayodevice?: () => Promise<SayoDeviceCore>;
}

export interface HidConnectOptions {
  /** Optional host persistence adapter passed to drivers that store local bookkeeping (e.g. Epomaker Combo Burst). */
  storage?: KeyValueStorage | null;
  /** Optional core loader overrides (used in Node unit tests without Vite's BASE_URL fetch). */
  cores?: HidCoreLoaders;
}

export interface HidFamily {
  /** `driver` value in keyboard definitions. */
  driver: string;
  label: string;
  /** Vendor (configuration) interface, unless a definition's usb entry says otherwise. */
  usagePage: number;
  /** Required usage within that page; undefined = any. */
  usage?: number;
  /** Build an opened driver for a device whose config interface matched. */
  connect(
    backend: HidBackend,
    device: HidDeviceRef,
    def: KeyboardDefinition,
    usb: UsbId,
    opts?: HidConnectOptions,
  ): Promise<Driver>;
  /** Extra text for device lists, e.g. "2.4 GHz dongle". */
  describe?(usb: UsbId): string | undefined;
}

/** Load a wasm core once per page; retry after a failure. */
function lazy<T>(load: () => Promise<T>): () => Promise<T> {
  let p: Promise<T> | null = null;
  return () => (p ??= load().catch((e) => { p = null; throw e; }));
}

// Protocol cores. Replace the .wasm files to switch implementations (e.g. Rust); see wasm/ABI.md.
const aulaCore = lazy(() => AulaCore.load(`${import.meta.env.BASE_URL}wasm/aula_core.wasm`));
const epomakerCore = lazy(() => EpomakerCore.load(`${import.meta.env.BASE_URL}wasm/epomaker_core.wasm`));
const sayodeviceCore = lazy(() => SayoDeviceCore.load(`${import.meta.env.BASE_URL}wasm/sayodevice_core.wasm`));

export const AULA: HidFamily = {
  driver: "aula",
  label: "AULA",
  usagePage: 0xffa0,
  async connect(backend, device, def, _usb, opts) {
    const core = await (opts?.cores?.aula ?? aulaCore)();
    const transport = await backend.openReports(device);
    try {
      const driver = new AulaDriver(def, transport, core);
      await driver.open();
      return driver;
    } catch (e) {
      await transport.close().catch(() => {});
      throw e;
    }
  },
};

export const EPOMAKER: HidFamily = {
  driver: "epomaker",
  label: "Epomaker",
  usagePage: 0xffff,
  usage: 0x0002,
  describe: (usb) => (usb.dongle ? "2.4 GHz dongle" : "USB"),
  async connect(backend, device, def, usb, opts) {
    const dongleMode = usb.dongle === "spi" ? "spi" : "relay";
    const raw = backend.featureTransport(device);
    const transport = usb.dongle ? new EpomakerDongleTransport(raw, { mode: dongleMode }) : raw;
    const timing: EpomakerTiming = usb.dongle
      ? {
          sendDelayMs: dongleMode === "spi" ? 35 : 60,
          readDelayMs: dongleMode === "spi" ? 10 : 20,
          telemetrySendDelayMs: dongleMode === "spi" ? 20 : 40,
          telemetryReadDelayMs: dongleMode === "spi" ? 8 : 15,
          vendorSleepMs: 120,
          flashCommitMs: 400,
          livePacketDelayMs: 20,
          connectionLabel: "2.4 GHz wireless dongle",
          storage: opts?.storage,
        }
      : { connectionLabel: "USB wired", storage: opts?.storage };
    // Load the core and build the driver before opening the device, so a failure there (offline,
    // bad definition) never leaves the keyboard open with no driver attached.
    const driver = new EpomakerDriver(def, transport, await (opts?.cores?.epomaker ?? epomakerCore)(), timing);
    await transport.open();
    try {
      await driver.open();
    } catch (e) {
      await transport.close().catch(() => {});
      throw e;
    }
    return driver;
  },
};

export const SAYODEVICE: HidFamily = {
  driver: "sayodevice",
  label: "SayoDevice",
  usagePage: 0xff12,
  usage: 0x0002,
  async connect(backend, device, def, _usb, opts) {
    const core = await (opts?.cores?.sayodevice ?? sayodeviceCore)();
    const transport = await backend.openReports(device, { reportId: SAYO_REPORT_ID });
    try {
      const driver = new SayoDeviceDriver(def, transport, core);
      await driver.open();
      return driver;
    } catch (e) {
      await transport.close().catch(() => {});
      throw e;
    }
  },
};

export const HID_FAMILIES: readonly HidFamily[] = [AULA, EPOMAKER, SAYODEVICE];

const familyDefs = (family: HidFamily, defs: KeyboardDefinition[]) => defs.filter((d) => d.driver === family.driver);

/** The definition and usb entry for a device, if this family handles it. */
export function match(family: HidFamily, device: HidDeviceRef, defs: KeyboardDefinition[]) {
  for (const def of familyDefs(family, defs)) {
    const usb = def.usb?.find((u) => u.vid === device.vendorId && u.pid === device.productId);
    if (usb) return { def, usb };
  }
  return null;
}

function isConfigInterface(family: HidFamily, device: HidDeviceRef, usb: UsbId) {
  const page = usb.usagePage ?? family.usagePage;
  const usage = usb.usage ?? family.usage;
  return device.collections.some((c) => c.usagePage === page && (usage == null || c.usage === usage));
}

export function filters(family: HidFamily, defs: KeyboardDefinition[]): HidFilter[] {
  return familyDefs(family, defs).flatMap((d) => (d.usb ?? []).map((u) => {
    const usage = u.usage ?? family.usage;
    return {
      vendorId: u.vid,
      productId: u.pid,
      usagePage: u.usagePage ?? family.usagePage,
      ...(usage == null ? {} : { usage }),
    };
  }));
}

export interface HidConnection {
  driver: Driver;
  def: KeyboardDefinition;
  device: HidDeviceRef;
}

export async function connect(
  family: HidFamily,
  backend: HidBackend,
  device: HidDeviceRef,
  defs: KeyboardDefinition[],
  opts?: HidConnectOptions,
): Promise<HidConnection> {
  const m = match(family, device, defs);
  if (!m) throw new Error(`no keyboard definition for ${device.productName || "this device"}`);
  return { driver: await family.connect(backend, device, m.def, m.usb, opts), def: m.def, device };
}

/** Devices of this family whose configuration interface is usable now. */
export async function available(family: HidFamily, backend: HidBackend, defs: KeyboardDefinition[]) {
  return (await backend.available(filters(family, defs))).filter((d) => {
    const m = match(family, d, defs);
    return !!m && isConfigInterface(family, d, m.usb);
  });
}

/** Pick a device (browser picker, or the first plugged-in one on desktop). Null if cancelled. */
export async function request(
  family: HidFamily,
  backend: HidBackend,
  defs: KeyboardDefinition[],
  opts?: HidConnectOptions,
): Promise<HidConnection | null> {
  const devices = await backend.request(filters(family, defs));
  const device = devices.find((d) => {
    const m = match(family, d, defs);
    return !!m && isConfigInterface(family, d, m.usb);
  }) ?? (backend.needsPicker ? devices[0] : undefined);
  if (!device) {
    if (backend.needsPicker) return null;
    throw new Error(`no ${family.label} keyboard found. Is it plugged in?`);
  }
  return connect(family, backend, device, defs, opts);
}

/** Label for a device in lists: its product name, plus the family's note (e.g. dongle). */
export function deviceLabel(family: HidFamily, device: HidDeviceRef, defs: KeyboardDefinition[]) {
  const m = match(family, device, defs);
  const name = device.productName || m?.def.name || family.label;
  const note = m && family.describe?.(m.usb);
  return note ? `${name} · ${note}` : name;
}
