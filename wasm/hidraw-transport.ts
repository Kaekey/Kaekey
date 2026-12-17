// Test-only ReportTransport over Linux hidraw, so the real driver (TypeScript + wasm
// core) can be exercised against hardware from Node. Not part of the app bundle.

import { closeSync, constants, openSync, readdirSync, readFileSync, readSync, writeSync } from "node:fs";
import type { ReportTransport } from "../src/lib/transport/types.ts";

/** True if a HID report descriptor declares the given 16-bit Usage Page in any top-level collection. */
function hasUsagePage(rdesc: Uint8Array, page: number): boolean {
  let i = 0;
  while (i < rdesc.length) {
    const b = rdesc[i];
    if (b === 0xfe) {
      // Long item: 0xfe <dataSize> <tag> <data...>
      if (i + 1 >= rdesc.length) break;
      i += 3 + rdesc[i + 1];
      continue;
    }
    const sizeCode = b & 0x03;
    const dataLen = sizeCode === 3 ? 4 : sizeCode;
    // Global Usage Page item: tag 0 (0x04 | sizeCode). Vendor pages 0xFF00..0xFFFF use sizeCode 2 (0x06).
    if ((b & 0xfc) === 0x04 && dataLen === 2 && i + 2 < rdesc.length) {
      const val = rdesc[i + 1] | (rdesc[i + 2] << 8);
      if (val === page) return true;
    }
    i += 1 + dataLen;
  }
  return false;
}

/** First hidraw node whose VID:PID matches and whose report descriptor includes `usagePage` (default 0xFFA0). */
export function findHidraw(ids: { vid: number; pid: number }[], usagePage = 0xffa0): string | null {
  for (const node of readdirSync("/sys/class/hidraw").sort()) {
    try {
      const uevent = readFileSync(`/sys/class/hidraw/${node}/device/uevent`, "utf8");
      const m = uevent.match(/HID_ID=\w+:(\w+):(\w+)/);
      const rdesc = readFileSync(`/sys/class/hidraw/${node}/device/report_descriptor`);
      if (m && ids.some((i) => i.vid === parseInt(m[1], 16) && i.pid === parseInt(m[2], 16))
          && hasUsagePage(rdesc, usagePage)) return `/dev/${node}`;
    } catch { /* not readable */ }
  }
  return null;
}

export interface HidrawOptions {
  /** Numbered HID Report ID (default 0 = unnumbered). */
  reportId?: number;
  /** Read buffer size in bytes (default 64 for unnumbered, 1024 for numbered). */
  bufSize?: number;
}

// One non-blocking descriptor, opened synchronously (hidraw only queues reports for
// descriptors that are already open) and polled, so no read is ever stuck in Node's
// thread pool. Polling every millisecond is fine for tests.
export class HidrawTransport implements ReportTransport {
  private readonly listeners = new Set<(d: Uint8Array) => void>();
  private readonly fd: number;
  private readonly reportId: number;
  private readonly timer: ReturnType<typeof setInterval>;

  constructor(path: string, options?: HidrawOptions) {
    this.reportId = options?.reportId ?? 0;
    const bufSize = options?.bufSize ?? (this.reportId ? 1024 : 64);
    this.fd = openSync(path, constants.O_RDWR | constants.O_NONBLOCK);
    const buf = new Uint8Array(bufSize);
    this.timer = setInterval(() => {
      for (;;) {
        let n: number;
        try { n = readSync(this.fd, buf); } catch (e) {
          if ((e as NodeJS.ErrnoException).code === "EAGAIN") return;
          throw e;
        }
        if (n <= 0) return;
        if (this.reportId !== 0) {
          if (buf[0] !== this.reportId) continue;
          const d = buf.slice(1, n);
          for (const l of this.listeners) l(d);
        } else {
          const d = buf.slice(0, n);
          for (const l of this.listeners) l(d);
        }
      }
    }, 1);
  }

  async send(report: Uint8Array) {
    const b = new Uint8Array(report.length + 1); // leading byte = report id (0 for unnumbered)
    b[0] = this.reportId;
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
