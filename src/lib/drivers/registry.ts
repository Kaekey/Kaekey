// Every driver the UI can offer.
//
// Demo drivers are plain classes. Hardware drivers provide `request` (pick a device,
// needs a user click) and `paired` (devices already granted, for reconnecting).

import type { KeyboardDefinition } from "../types.ts";
import type { Driver, DriverClass } from "./base.ts";
import { DemoDriver } from "./demo.ts";
import * as aulaWebHid from "./aula-webhid.ts";
import * as epomakerWebHid from "./epomaker-webhid.ts";
import { LocalServerDriver, serverDevices } from "./local-server.ts";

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
  /** Devices already granted. */
  paired?: (defs: KeyboardDefinition[]) => Promise<PairedDevice[]>;
  /** False when this browser can't use the driver. */
  supported: () => boolean;
}

export const webHidSupported = (): boolean => "hid" in navigator;

/** Where the Python backend's API is: same origin (server.py serves the UI, or Vite proxies /api). */
const SERVER_API = `${import.meta.env.BASE_URL}api/`;

async function connectServer(device: { id: string; keyboard: string }, defs: KeyboardDefinition[]): Promise<Connection> {
  const def = defs.find((d) => d.id === device.keyboard);
  if (!def) throw new Error(`the server's keyboard "${device.keyboard}" has no definition in this UI`);
  const driver = new LocalServerDriver(def, device.id, SERVER_API);
  await driver.open();
  return { driver, def };
}

const fromAula = (c: aulaWebHid.Connected): Connection => ({
  driver: c.driver, def: c.def, watchLost: (onLost) => aulaWebHid.watchDisconnect(c.device, onLost),
});

const fromEpomaker = (c: epomakerWebHid.Connected): Connection => ({
  driver: c.driver, def: c.def, watchLost: (onLost) => epomakerWebHid.watchDisconnect(c.device, onLost),
});

export const DRIVERS: DriverEntry[] = [
  { id: "demo", label: "Demo", demo: DemoDriver, supported: () => true,
    description: "Simulated keyboard for trying the app." },
  { id: "aula-webhid", label: "AULA (WebHID)", supported: webHidSupported,
    description: "Connect an AULA HE keyboard directly from the browser.",
    request: async (defs) => { const c = await aulaWebHid.requestDevice(defs); return c && fromAula(c); },
    paired: async (defs) => (await aulaWebHid.pairedDevices(defs)).map((device) => {
      const def = aulaWebHid.definitionFor(device, defs)!;
      return { label: device.productName || def.name, def, connect: async () => fromAula(await aulaWebHid.connectDevice(device, defs)) };
    }) },
  { id: "epomaker-webhid", label: "Epomaker (WebHID)", supported: webHidSupported,
    description: "Connect an Epomaker HE keyboard directly from the browser.",
    request: async (defs) => { const c = await epomakerWebHid.requestDevice(defs); return c && fromEpomaker(c); },
    paired: async (defs) => (await epomakerWebHid.pairedDevices(defs)).map((device) => {
      const def = epomakerWebHid.definitionFor(device, defs)!;
      const mode = epomakerWebHid.isDongleDevice(device, defs) ? "2.4 GHz dongle" : "USB";
      return {
        label: `${device.productName || def.name} · ${mode}`,
        def,
        connect: async () => fromEpomaker(await epomakerWebHid.connectDevice(device, defs)),
      };
    }) },
  { id: "local-server", label: "Local server (Python)", supported: () => true,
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
    } },
];

export const isHardware = (e: DriverEntry) => !!e.request;
