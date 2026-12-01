import type { ReportTransport } from "./types.ts";

/** ReportTransport over WebHID. The device must be one the user granted access to. */
export class WebHidTransport implements ReportTransport {
  private readonly listeners = new Set<(data: Uint8Array) => void>();
  private readonly device: HIDDevice;
  private readonly onInput = (e: HIDInputReportEvent) => {
    const data = new Uint8Array(e.data.buffer, e.data.byteOffset, e.data.byteLength).slice();
    for (const l of this.listeners) l(data);
  };

  constructor(device: HIDDevice) {
    this.device = device;
  }

  async open() {
    if (!this.device.opened) await this.device.open();
    this.device.addEventListener("inputreport", this.onInput);
  }

  async send(report: Uint8Array) {
    await this.device.sendReport(0, report as Uint8Array<ArrayBuffer>);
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
