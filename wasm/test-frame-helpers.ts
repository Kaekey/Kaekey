// Shared independent wire-frame builders for AULA and SayoDevice driver test suites.
// Deliberately independent of production WASM encoders so conformance, lifecycle, and family
// fixtures verify the real protocol decoders against independent wire framing.

import { SAYO_REPORT_ID, SAYO_REPORT_SIZE } from "../src/lib/core/sayodevice-core.ts";

/** Build a 64-byte AULA reply frame: 5C len (cmd|0x80) chk payload... */
export function aulaReply(cmd: number, payload: number[] | Uint8Array): Uint8Array {
  const out = new Uint8Array(64);
  const len = payload.length;
  out[0] = 0x5c;
  out[1] = len;
  out[2] = (cmd | 0x80) & 0xff;
  for (let i = 0; i < len; i++) out[4 + i] = payload[i];
  out[3] = (0x35 + 0x5c + len + out[2] + (len > 0 ? out[3 + len] : 0)) & 0xff;
  return out;
}

/** Independent SayoDevice v2 16-bit word-sum checksum (docs/protocols/sayodevice.md). */
export function sayoChecksum(reportId: number, payload: Uint8Array): number {
  let sum = (reportId & 0xff) | ((payload[0] & 0xff) << 8);
  for (let i = 3; i < payload.length; i += 2) {
    sum = (sum + (payload[i] | ((i + 1 < payload.length ? payload[i + 1] : 0) << 8))) & 0xffff;
  }
  return sum;
}

/** Build a 1023-byte SayoDevice Report ID 0x22 reply frame with echo=0x12 and valid checksum. */
export function sayoReply(cmd: number, index: number, payload: number[], status = 0): Uint8Array {
  const out = new Uint8Array(SAYO_REPORT_SIZE);
  const subLen = 4 + payload.length;
  out[0] = 0x12;
  out[3] = subLen & 0xff;
  out[4] = ((subLen >> 8) & 0x03) | ((status & 0x3f) << 2);
  out[5] = cmd;
  out[6] = index;
  for (let i = 0; i < payload.length; i++) out[7 + i] = payload[i];
  const cs = sayoChecksum(SAYO_REPORT_ID, out);
  out[1] = cs & 0xff;
  out[2] = cs >> 8;
  return out;
}
