// Browser glue for AULA keyboards over WebHID: device picker, paired devices, and
// building an AulaDriver from a granted HIDDevice. The driver itself (aula.ts) and the
// protocol core (wasm) know nothing about WebHID.

import { AulaCore } from "../core/aula-core.ts";
import { WebHidTransport } from "../transport/webhid.ts";
import type { KeyboardDefinition } from "../types.ts";
import { AulaDriver } from "./aula.ts";

/** Protocol core for AULA keyboards. Replace this file to switch implementations (e.g. Rust). */
const CORE_URL = `${import.meta.env.BASE_URL}wasm/aula_core.wasm`;
const VENDOR_USAGE_PAGE = 0xffa0;

let core: Promise<AulaCore> | null = null;
const loadCore = () => (core ??= AulaCore.load(CORE_URL).catch((e) => { core = null; throw e; }));

const aulaDefs = (defs: KeyboardDefinition[]) => defs.filter((d) => d.driver === "aula");

export function definitionFor(device: HIDDevice, defs: KeyboardDefinition[]) {
  return aulaDefs(defs).find((d) => d.usb?.some((u) => u.vid === device.vendorId && u.pid === device.productId));
}

const isConfigInterface = (device: HIDDevice) =>
  device.collections.some((c) => c.usagePage === VENDOR_USAGE_PAGE);

export interface Connected {
  driver: AulaDriver;
  def: KeyboardDefinition;
  device: HIDDevice;
}

export async function connectDevice(device: HIDDevice, defs: KeyboardDefinition[]): Promise<Connected> {
  const def = definitionFor(device, defs);
  if (!def) throw new Error(`no keyboard definition for ${device.productName || "this device"}`);
  const transport = new WebHidTransport(device);
  await transport.open();
  const driver = new AulaDriver(def, transport, await loadCore());
  try {
    await driver.open();
  } catch (e) {
    await transport.close();
    throw e;
  }
  return { driver, def, device };
}

/** Ask the user to pick a keyboard (needs a click). Returns null if they cancel. */
export async function requestDevice(defs: KeyboardDefinition[]): Promise<Connected | null> {
  if (!navigator.hid) throw new Error("this browser has no WebHID");
  const filters = aulaDefs(defs).flatMap((d) => (d.usb ?? []).map((u) => ({
    vendorId: u.vid, productId: u.pid, usagePage: u.usagePage ?? VENDOR_USAGE_PAGE,
  })));
  const [device] = await navigator.hid.requestDevice({ filters });
  return device ? connectDevice(device, defs) : null;
}

/** Keyboards the user already granted, for one-click (or automatic) reconnect. */
export async function pairedDevices(defs: KeyboardDefinition[]): Promise<HIDDevice[]> {
  if (!navigator.hid) return [];
  return (await navigator.hid.getDevices()).filter((d) => isConfigInterface(d) && definitionFor(d, defs));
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
