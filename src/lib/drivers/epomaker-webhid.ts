// Browser glue for Epomaker RY5088 HE keyboards over WebHID: device picker, paired
// devices, and building an EpomakerDriver from a granted HIDDevice. The driver itself
// (epomaker.ts) and the protocol core (wasm) know nothing about WebHID.

import { EpomakerCore } from "../core/epomaker-core.ts";
import { EpomakerDongleTransport } from "../transport/epomaker-dongle.ts";
import { WebHidFeatureTransport } from "../transport/webhid.ts";
import type { KeyboardDefinition } from "../types.ts";
import { EpomakerDriver, type EpomakerTiming } from "./epomaker.ts";

/** Protocol core for Epomaker RY5088 keyboards. Replace this file to switch implementations (e.g. Rust). */
const CORE_URL = `${import.meta.env.BASE_URL}wasm/epomaker_core.wasm`;
const VENDOR_USAGE_PAGE = 0xffff;
const VENDOR_USAGE = 0x0002;

let core: Promise<EpomakerCore> | null = null;
const loadCore = () => (core ??= EpomakerCore.load(CORE_URL).catch((e) => { core = null; throw e; }));

const epomakerDefs = (defs: KeyboardDefinition[]) => defs.filter((d) => d.driver === "epomaker");

export function definitionFor(device: HIDDevice, defs: KeyboardDefinition[]) {
  return epomakerDefs(defs).find((d) => d.usb?.some((u) => u.vid === device.vendorId && u.pid === device.productId));
}

const isConfigInterface = (device: HIDDevice, def: KeyboardDefinition) => {
  const usb = def.usb?.find((u) => u.vid === device.vendorId && u.pid === device.productId);
  const up = usb?.usagePage ?? VENDOR_USAGE_PAGE;
  const usage = usb?.usage ?? VENDOR_USAGE;
  return device.collections.some((c) => c.usagePage === up && (usage == null || c.usage === usage));
};

export interface Connected {
  driver: EpomakerDriver;
  def: KeyboardDefinition;
  device: HIDDevice;
}

export async function connectDevice(device: HIDDevice, defs: KeyboardDefinition[]): Promise<Connected> {
  const def = definitionFor(device, defs);
  if (!def) throw new Error(`no keyboard definition for ${device.productName || "this device"}`);
  const usb = def.usb?.find((u) => u.vid === device.vendorId && u.pid === device.productId);
  const isDongle = !!usb?.dongle;
  const dongleMode = usb?.dongle === "spi" ? "spi" : "relay";
  const rawTransport = new WebHidFeatureTransport(device);
  const transport = isDongle ? new EpomakerDongleTransport(rawTransport, { mode: dongleMode }) : rawTransport;
  const timing: EpomakerTiming = isDongle
    ? {
        sendDelayMs: dongleMode === "spi" ? 35 : 60,
        readDelayMs: dongleMode === "spi" ? 10 : 20,
        vendorSleepMs: 120,
        flashCommitMs: 300,
        livePacketDelayMs: 20,
        connectionLabel: "2.4 GHz wireless dongle",
      }
    : { connectionLabel: "USB wired" };
  // Load the core and build the driver before opening the device, so a failure there (offline,
  // bad definition) never leaves the keyboard open with no driver attached.
  const driver = new EpomakerDriver(def, transport, await loadCore(), timing);
  await transport.open();
  try {
    await driver.open();
  } catch (e) {
    await transport.close();
    throw e;
  }
  return { driver, def, device };
}

export function isDongleDevice(device: HIDDevice, defs: KeyboardDefinition[]): boolean {
  const def = definitionFor(device, defs);
  return !!def?.usb?.find((u) => u.vid === device.vendorId && u.pid === device.productId)?.dongle;
}

/** Ask the user to pick a keyboard (needs a click). Returns null if they cancel. */
export async function requestDevice(defs: KeyboardDefinition[]): Promise<Connected | null> {
  if (!navigator.hid) throw new Error("this browser has no WebHID");
  const filters = epomakerDefs(defs).flatMap((d) => (d.usb ?? []).map((u) => ({
    vendorId: u.vid,
    productId: u.pid,
    usagePage: u.usagePage ?? VENDOR_USAGE_PAGE,
    usage: u.usage ?? VENDOR_USAGE,
  })));
  const devices = await navigator.hid.requestDevice({ filters });
  const device = devices.find((d) => {
    const def = definitionFor(d, defs);
    return !!def && isConfigInterface(d, def);
  }) ?? devices[0];
  return device ? connectDevice(device, defs) : null;
}

/** Keyboards the user already granted, for one-click (or automatic) reconnect. */
export async function pairedDevices(defs: KeyboardDefinition[]): Promise<HIDDevice[]> {
  if (!navigator.hid) return [];
  return (await navigator.hid.getDevices()).filter((d) => {
    const def = definitionFor(d, defs);
    return !!def && isConfigInterface(d, def);
  });
}

/** Call `onLost` once if `device` is unplugged. Returns a function that stops watching. */
export function watchDisconnect(device: HIDDevice, onLost: () => void): () => void {
  if (!navigator.hid) return () => {};
  const hid = navigator.hid;
  const handler = (e: HIDConnectionEvent) => {
    if (e.device === device) { hid.removeEventListener("disconnect", handler); onLost(); }
  };
  hid.addEventListener("disconnect", handler);
  return () => hid.removeEventListener("disconnect", handler);
}
