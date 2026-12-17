import type { HidBackend } from "./hid-backend.ts";
import type { FeatureReportTransport, ReportTransport } from "./types.ts";

/** ReportTransport over WebHID. The device must be one the user granted access to. */
export class WebHidTransport implements ReportTransport {
  private readonly listeners = new Set<(data: Uint8Array) => void>();
  private readonly device: HIDDevice;
  private readonly reportId: number;
  private readonly onInput = (e: HIDInputReportEvent) => {
    if (this.reportId !== 0 && e.reportId !== this.reportId) return;
    const data = new Uint8Array(e.data.buffer, e.data.byteOffset, e.data.byteLength).slice();
    for (const l of this.listeners) l(data);
  };

  constructor(device: HIDDevice, reportId = 0) {
    this.device = device;
    this.reportId = reportId;
  }

  async open() {
    if (!this.device.opened) await this.device.open();
    this.device.addEventListener("inputreport", this.onInput);
  }

  async send(report: Uint8Array) {
    await this.device.sendReport(this.reportId, report as Uint8Array<ArrayBuffer>);
  }

  onReport(listener: (data: Uint8Array) => void) {
    this.listeners.add(listener);
    return () => { this.listeners.delete(listener); };
  }

  async close() {
    this.device.removeEventListener("inputreport", this.onInput);
    this.listeners.clear();
    if (this.device.opened) await this.device.close();
  }
}

const FEATURE_TIMEOUT_MS = 3000;

function withTimeout<T>(promise: Promise<T>, ms: number, what: string): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(`${what} timed out after ${ms} ms`)), ms);
    promise.then(
      (v) => { clearTimeout(timer); resolve(v); },
      (e) => { clearTimeout(timer); reject(e); },
    );
  });
}

/** FeatureReportTransport over WebHID (sendFeatureReport / receiveFeatureReport with report id 0). */
export class WebHidFeatureTransport implements FeatureReportTransport {
  private readonly device: HIDDevice;

  constructor(device: HIDDevice) {
    this.device = device;
  }

  async open() {
    if (!this.device.opened) await this.device.open();
  }

  async sendFeature(report: Uint8Array) {
    await withTimeout(
      this.device.sendFeatureReport(0, report as Uint8Array<ArrayBuffer>),
      FEATURE_TIMEOUT_MS,
      "HID feature write",
    );
  }

  async receiveFeature(): Promise<Uint8Array> {
    const dv = await withTimeout(
      this.device.receiveFeatureReport(0),
      FEATURE_TIMEOUT_MS,
      "HID feature read",
    );
    const raw = new Uint8Array(dv.buffer, dv.byteOffset, dv.byteLength).slice();
    // Strip leading 0x00 report-id byte if the platform includes it (65 -> 64 bytes).
    return raw.length === 65 && raw[0] === 0 ? raw.subarray(1).slice() : raw;
  }

  async close() {
    if (this.device.opened) await this.device.close();
  }
}

/** HidBackend over WebHID. Device refs are the browser's own HIDDevice objects. */
export const webHidBackend: HidBackend = {
  id: "webhid",
  needsPicker: true,
  supported: () => typeof navigator !== "undefined" && "hid" in navigator,

  async request(filters) {
    if (!navigator.hid) throw new Error("this browser has no WebHID");
    return navigator.hid.requestDevice({ filters });
  },

  async available() {
    return navigator.hid ? navigator.hid.getDevices() : [];
  },

  async openReports(device, options) {
    const transport = new WebHidTransport(device as HIDDevice, options?.reportId ?? 0);
    await transport.open();
    return transport;
  },

  featureTransport: (device) => new WebHidFeatureTransport(device as HIDDevice),

  watchDisconnect(device, onLost) {
    if (!navigator.hid) return () => {};
    const hid = navigator.hid;
    const handler = (e: HIDConnectionEvent) => {
      if (e.device === device) { hid.removeEventListener("disconnect", handler); onLost(); }
    };
    hid.addEventListener("disconnect", handler);
    return () => hid.removeEventListener("disconnect", handler);
  },

  watchConnect(_filters, onConnect) {
    if (!navigator.hid) return () => {};
    const hid = navigator.hid;
    hid.addEventListener("connect", onConnect);
    return () => hid.removeEventListener("connect", onConnect);
  },
};
