// Test-only ReportTransport over Linux hidraw, so the real driver (TypeScript + wasm
// core) can be exercised against hardware from Node. Not part of the app bundle.

import { closeSync, constants, openSync, readdirSync, readFileSync, readSync, writeSync } from "node:fs";
import type { ReportTransport } from "../src/lib/transport/types.ts";

/** First hidraw node whose VID:PID matches and whose report descriptor starts with Usage Page 0xFFA0. */
export function findHidraw(ids: { vid: number; pid: number }[]): string | null {
  for (const node of readdirSync("/sys/class/hidraw").sort()) {
    try {
      const uevent = readFileSync(`/sys/class/hidraw/${node}/device/uevent`, "utf8");
      const m = uevent.match(/HID_ID=\w+:(\w+):(\w+)/);
      const rdesc = readFileSync(`/sys/class/hidraw/${node}/device/report_descriptor`);
      if (m && ids.some((i) => i.vid === parseInt(m[1], 16) && i.pid === parseInt(m[2], 16))
          && rdesc[0] === 0x06 && rdesc[1] === 0xa0 && rdesc[2] === 0xff) return `/dev/${node}`;
    } catch { /* not readable */ }
  }
  return null;
}

// One non-blocking descriptor, opened synchronously (hidraw only queues reports for
// descriptors that are already open) and polled, so no read is ever stuck in Node's
// thread pool. Polling every millisecond is fine for tests.
export class HidrawTransport implements ReportTransport {
  private readonly listeners = new Set<(d: Uint8Array) => void>();
  private readonly fd: number;
  private readonly timer: ReturnType<typeof setInterval>;

  constructor(path: string) {
    this.fd = openSync(path, constants.O_RDWR | constants.O_NONBLOCK);
    const buf = new Uint8Array(64);
    this.timer = setInterval(() => {
      for (;;) {
        let n: number;
        try { n = readSync(this.fd, buf); } catch (e) {
          if ((e as NodeJS.ErrnoException).code === "EAGAIN") return;
          throw e;
        }
        if (n <= 0) return;
        const d = buf.slice(0, n);
        for (const l of this.listeners) l(d);
      }
    }, 1);
  }

  async send(report: Uint8Array) {
    const b = new Uint8Array(report.length + 1); // leading 0 = report id
    b.set(report, 1);
    writeSync(this.fd, b);
  }

  onReport(l: (d: Uint8Array) => void) { this.listeners.add(l); return () => { this.listeners.delete(l); }; }

  async close() {
    this.listeners.clear();
    clearInterval(this.timer);
    closeSync(this.fd);
  }
}
