// Every driver the UI can offer.
//
// Demo drivers are plain classes. Hardware drivers provide `request` (pick a device; in the
// browser this needs a user click) and `paired` (devices usable now, for reconnecting).

import type { KeyboardDefinition } from "../types.ts";
import type { Driver, DriverClass } from "./base.ts";
import { desktop, hid } from "../platform.ts";
import { DemoDriver } from "./demo.ts";
import type { KeyValueStorage } from "./epomaker.ts";
import * as hidDevices from "./hid-devices.ts";
import { LocalServerDriver, serverDevices } from "./local-server.ts";

/** Host persistence adapter (returns null when localStorage is unavailable or blocked). */
function hostStorage(): KeyValueStorage | null {
  try {
    return globalThis.localStorage ?? null;
  } catch {
    return null;
  }
}

export interface Connection {
  driver: Driver;
  def: KeyboardDefinition;
  /** Calls back once if the device goes away (unplugged). Returns an unsubscribe. */
  watchLost?: (onLost: () => void) => () => void;
}

export interface PairedDevice {
  label: string;
  def: KeyboardDefinition;
  connect: () => Promise<Connection>;
}

export interface DriverEntry {
  id: string;
  label: string;
  description: string;
  /** Simulated driver (works with any definition). */
  demo?: DriverClass;
  /** Ask the user for a device. Resolves null if they cancel. */
  request?: (defs: KeyboardDefinition[]) => Promise<Connection | null>;
  /** Devices usable without asking: granted earlier (browser) or plugged in (desktop). */
  paired?: (defs: KeyboardDefinition[]) => Promise<PairedDevice[]>;
  /** False when this browser can't use the driver. */
  supported: () => boolean;
}

/** Where the Python backend's API is: same origin (server.py serves the UI, or Vite proxies /api). */
const SERVER_API = `${import.meta.env.BASE_URL}api/`;

async function connectServer(device: { id: string; keyboard: string }, defs: KeyboardDefinition[]): Promise<Connection> {
  const def = defs.find((d) => d.id === device.keyboard);
  if (!def) throw new Error(`the server's keyboard "${device.keyboard}" has no definition in this UI`);
  const driver = new LocalServerDriver(def, device.id, SERVER_API);
  await driver.open();
  return { driver, def };
}

const fromHid = (c: hidDevices.HidConnection): Connection => ({
  driver: c.driver, def: c.def, watchLost: (onLost) => hid.watchDisconnect(c.device, onLost),
});

/** One entry per keyboard family, over WebHID in the browser or native HID in the desktop app. */
const hidEntry = (family: hidDevices.HidFamily): DriverEntry => ({
  id: `${family.driver}-${hid.id}`,
  label: desktop ? family.label : `${family.label} (WebHID)`,
  description: desktop
    ? `Connect a plugged-in ${family.label} HE keyboard.`
    : `Connect an ${family.label} HE keyboard directly from the browser.`,
  supported: () => hid.supported(),
  request: async (defs) => {
    const c = await hidDevices.request(family, hid, defs, { storage: hostStorage() });
    return c && fromHid(c);
  },
  paired: async (defs) => (await hidDevices.available(family, hid, defs)).map((device) => ({
    label: hidDevices.deviceLabel(family, device, defs),
    def: hidDevices.match(family, device, defs)!.def,
    connect: async () => fromHid(await hidDevices.connect(family, hid, device, defs, { storage: hostStorage() })),
  })),
});

const localServer: DriverEntry = {
  id: "local-server", label: "Local server (Python)", supported: () => true,
  description: "Use the Python drivers (Viber-Drivers) through their local server (http://127.0.0.1:8765).",
  request: async (defs) => {
    const [first] = await serverDevices(SERVER_API);
    if (!first) throw new Error("the local server doesn't see a keyboard. Is it plugged in?");
    return connectServer(first, defs);
  },
  paired: async (defs) => {
    const devices = await serverDevices(SERVER_API, { probe: true }).catch(() => []); // server not running: nothing to list
    return devices.filter((d) => defs.some((x) => x.id === d.keyboard)).map((d) => ({
      label: `${d.name} · ${d.target ?? "server"}`,
      def: defs.find((x) => x.id === d.keyboard)!,
      connect: () => connectServer(d, defs),
    }));
  },
};

export const DRIVERS: DriverEntry[] = [
  { id: "demo", label: "Demo", demo: DemoDriver, supported: () => true,
    description: "Simulated keyboard for trying the app." },
  ...hidDevices.HID_FAMILIES.map(hidEntry),
  // The Python backend is reached through the dev/preview server's /api proxy, which the desktop app doesn't have.
  ...(desktop ? [] : [localServer]),
];

export const isHardware = (e: DriverEntry) => !!e.request;

/** Call `onPlug` when a supported keyboard is plugged in (in the browser: one granted before). */
export function watchHidPlugIn(defs: () => KeyboardDefinition[], onPlug: () => void): () => void {
  if (!hid.supported()) return () => {};
  return hid.watchConnect(() => hidDevices.HID_FAMILIES.flatMap((f) => hidDevices.filters(f, defs())), onPlug);
}
