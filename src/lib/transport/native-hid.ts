// HidBackend for the desktop app: HID I/O runs in Rust (src-tauri/src/hid.rs, via hidapi) and
// reaches the UI through Tauri commands. Same transports as WebHID, so drivers can't tell the
// difference. Reports cross the bridge without their report id, like WebHID.

import { Channel, invoke } from "@tauri-apps/api/core";
import type { HidBackend, HidDeviceRef, HidFilter, OpenableFeatureTransport } from "./hid-backend.ts";
import type { ReportTransport } from "./types.ts";

/** A device as the Rust side lists it: one entry per device path, with all its collections. */
interface NativeDevice extends HidDeviceRef {
  readonly path: string;
}

const FEATURE_TIMEOUT_MS = 3000;
const DISCONNECT_POLL_MS = 1000;
const CONNECT_POLL_MS = 1500;

function withTimeout<T>(promise: Promise<T>, ms: number, what: string): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(`${what} timed out after ${ms} ms`)), ms);
    promise.then(
      (v) => { clearTimeout(timer); resolve(v); },
      (e) => { clearTimeout(timer); reject(e); },
    );
  });
}

/** Rust returns errors as plain strings; turn them into Errors so callers can read `.message`. */
async function call<T>(cmd: string, args?: Record<string, unknown>): Promise<T> {
  try {
    return await invoke<T>(cmd, args);
  } catch (e) {
    throw e instanceof Error ? e : new Error(String(e));
  }
}

// Handles left open by a previous page load (dev reload) would keep the device busy.
let cleaned: Promise<void> | null = null;
const ready = () => (cleaned ??= call<void>("hid_close_all").catch(() => {}));

const list = async (filters: HidFilter[]): Promise<NativeDevice[]> => {
  await ready();
  return call<NativeDevice[]>("hid_list", {
    filters: filters.map((f) => ({ vendorId: f.vendorId, productId: f.productId })),
  });
};

const bytes = (data: Uint8Array) => Array.from(data);

class NativeReportTransport implements ReportTransport {
  private readonly listeners = new Set<(data: Uint8Array) => void>();
  private id: number | null = null;
  private readonly device: NativeDevice;
  private readonly reportId: number;

  constructor(device: NativeDevice, reportId = 0) {
    this.device = device;
    this.reportId = reportId;
  }

  async open() {
    await ready();
    const channel = new Channel<number[]>();
    channel.onmessage = (msg) => {
      const data = Uint8Array.from(msg);
      for (const l of this.listeners) l(data);
    };
    this.id = await call<number>("hid_open_reports", {
      path: this.device.path,
      onReport: channel,
      reportId: this.reportId,
    });
  }

  async send(report: Uint8Array) {
    if (this.id == null) throw new Error("device is not open");
    await call("hid_write", { id: this.id, data: bytes(report) });
  }

  onReport(listener: (data: Uint8Array) => void) {
    this.listeners.add(listener);
    return () => { this.listeners.delete(listener); };
  }

  async close() {
    this.listeners.clear();
    if (this.id == null) return;
    const id = this.id;
    this.id = null;
    await call("hid_close", { id }).catch(() => {});
  }
}

class NativeFeatureTransport implements OpenableFeatureTransport {
  private id: number | null = null;
  private readonly device: NativeDevice;

  constructor(device: NativeDevice) {
    this.device = device;
  }

  async open() {
    if (this.id != null) return;
    await ready();
    this.id = await call<number>("hid_open", { path: this.device.path });
  }

  private openId() {
    if (this.id == null) throw new Error("device is not open");
    return this.id;
  }

  async sendFeature(report: Uint8Array) {
    await withTimeout(
      call("hid_send_feature", { id: this.openId(), data: bytes(report) }),
      FEATURE_TIMEOUT_MS,
      "HID feature write",
    );
  }

  async receiveFeature(): Promise<Uint8Array> {
    const data = await withTimeout(
      call<number[]>("hid_get_feature", { id: this.openId(), length: 64 }),
      FEATURE_TIMEOUT_MS,
      "HID feature read",
    );
    return Uint8Array.from(data);
  }

  async close() {
    if (this.id == null) return;
    const id = this.id;
    this.id = null;
    await call("hid_close", { id }).catch(() => {});
  }
}

export const nativeHidBackend: HidBackend = {
  id: "native",
  needsPicker: false,
  supported: () => true,
  request: list,
  available: list,

  async openReports(device, options) {
    const transport = new NativeReportTransport(device as NativeDevice, options?.reportId ?? 0);
    await transport.open();
    return transport;
  },

  featureTransport: (device) => new NativeFeatureTransport(device as NativeDevice),

  // hidapi has no hotplug events: poll for the device's path. A polling-rate change re-enumerates
  // the keyboard under a new path, which also counts as lost (the app then reconnects).
  watchDisconnect(device, onLost) {
    const { path, vendorId, productId } = device as NativeDevice;
    let stopped = false;
    let busy = false;
    const timer = setInterval(async () => {
      if (stopped || busy) return;
      busy = true;
      try {
        const devices = await list([{ vendorId, productId }]).catch(() => null);
        if (stopped || !devices || devices.some((d) => d.path === path)) return;
        stopped = true;
        clearInterval(timer);
        onLost();
      } finally {
        busy = false;
      }
    }, DISCONNECT_POLL_MS);
    return () => { stopped = true; clearInterval(timer); };
  },

  // No hotplug events either: report when a matching device path appears that wasn't there before.
  watchConnect(filters, onConnect) {
    let known: Set<string> | null = null;
    let busy = false;
    const timer = setInterval(async () => {
      const f = filters();
      if (busy || !f.length) return;
      busy = true;
      try {
        const paths = new Set((await list(f)).map((d) => d.path));
        const added = known !== null && [...paths].some((p) => !known!.has(p));
        known = paths;
        if (added) onConnect();
      } catch { /* try again next tick */ } finally {
        busy = false;
      }
    }, CONNECT_POLL_MS);
    return () => clearInterval(timer);
  },
};
