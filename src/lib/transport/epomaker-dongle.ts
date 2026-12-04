// RY5088 2.4 GHz wireless dongle relay wrapper (PID 0x9019).
//
// Over 2.4 GHz, the USB receiver does not forward feature reports directly. Each
// command is wrapped in a 3-step handshake using Bit7-checksummed 64-byte reports:
//   1. Poll 0xF7 until reply[5] == 1 (dongle ready to accept a relayed command)
//      and verify reply[3] == 0 (keyboard online / awake).
//   2. Send 0xF6 (sub=10) to select the keyboard target, then send the payload.
//   3. When a reply is requested (receiveFeature), poll 0xF7 until reply[0] == 1
//      (relayed reply waiting), send 0xFC to release it, then read the report.
//
// Framework-free and Node-compatible.

import type { FeatureReportTransport } from "./types.ts";

const REPORT_SIZE = 64;
const CMD_SELECT_KB = 0xf6;
const CMD_STATUS = 0xf7;
const CMD_RELEASE_REPLY = 0xfc;
const TARGET_KEYBOARD = 10;

const sleep = (ms: number) => (ms > 0 ? new Promise<void>((r) => setTimeout(r, ms)) : Promise.resolve());

function bit7Packet(bytes: number[]): Uint8Array {
  const pkt = new Uint8Array(REPORT_SIZE);
  for (let i = 0; i < Math.min(7, bytes.length); i++) pkt[i] = bytes[i] & 0xff;
  let sum = 0;
  for (let i = 0; i < 7; i++) sum += pkt[i];
  pkt[7] = (0xff - (sum & 0xff)) & 0xff;
  return pkt;
}

const PKT_STATUS = bit7Packet([CMD_STATUS]);
const PKT_SELECT_KB = bit7Packet([CMD_SELECT_KB, TARGET_KEYBOARD]);
const PKT_RELEASE_REPLY = bit7Packet([CMD_RELEASE_REPLY]);

export interface DongleStatus {
  online: boolean;
  battery: number | null;
  charging: boolean;
  replyReady: boolean;
  canSend: boolean;
}

export interface EpomakerDongleOptions {
  /** Delay between 0xF7 status polls in ms (default 20). */
  pollDelayMs?: number;
  /** Maximum 0xF7 poll attempts before timing out (default 60). */
  maxPolls?: number;
  /** Delay after sending 0xF6 / 0xFC before the next USB transfer (default 10). */
  stepDelayMs?: number;
}

export class EpomakerDongleTransport implements FeatureReportTransport {
  private readonly inner: FeatureReportTransport & { open?: () => Promise<void> };
  private readonly pollDelayMs: number;
  private readonly maxPolls: number;
  private readonly stepDelayMs: number;
  private lastStatus: DongleStatus = {
    online: false,
    battery: null,
    charging: false,
    replyReady: false,
    canSend: false,
  };

  constructor(inner: FeatureReportTransport & { open?: () => Promise<void> }, opts: EpomakerDongleOptions = {}) {
    this.inner = inner;
    this.pollDelayMs = opts.pollDelayMs ?? 20;
    this.maxPolls = opts.maxPolls ?? 60;
    this.stepDelayMs = opts.stepDelayMs ?? 10;
  }

  get status(): DongleStatus {
    return { ...this.lastStatus };
  }

  private async pollStatus(): Promise<DongleStatus> {
    await this.inner.sendFeature(PKT_STATUS);
    if (this.stepDelayMs > 0) await sleep(this.stepDelayMs);
    const reply = await this.inner.receiveFeature();
    const online = (reply[3] ?? 1) === 0;
    const rawBat = reply[1] ?? 0xff;
    const status: DongleStatus = {
      online,
      battery: rawBat <= 100 ? rawBat : null,
      charging: (reply[2] ?? 0) === 1,
      replyReady: (reply[0] ?? 0) === 1,
      canSend: (reply[5] ?? 0) === 1,
    };
    this.lastStatus = status;
    return status;
  }

  private async waitFor(predicate: (s: DongleStatus) => boolean, what: string): Promise<DongleStatus> {
    for (let attempt = 0; attempt < this.maxPolls; attempt++) {
      const s = await this.pollStatus();
      if (!s.online) {
        throw new Error("2.4 GHz keyboard is asleep or out of range — press a key to wake it and try again");
      }
      if (predicate(s)) return s;
      if (this.pollDelayMs > 0) await sleep(this.pollDelayMs);
    }
    throw new Error(`2.4 GHz dongle timed out waiting for ${what}`);
  }

  async open(): Promise<void> {
    await this.inner.open?.();
    try {
      await this.waitFor((s) => s.canSend || s.replyReady || s.online, "dongle ready");
    } catch (e) {
      await this.inner.close().catch(() => {});
      throw e;
    }
  }

  async close(): Promise<void> {
    await this.inner.close();
  }

  private async drainStaleReply(): Promise<void> {
    await this.inner.sendFeature(PKT_RELEASE_REPLY);
    if (this.stepDelayMs > 0) await sleep(this.stepDelayMs);
    await this.inner.receiveFeature().catch(() => undefined);
  }

  async sendFeature(report: Uint8Array): Promise<void> {
    let drained = 0;
    for (let attempt = 0; attempt < this.maxPolls; attempt++) {
      const s = await this.pollStatus();
      if (!s.online) {
        throw new Error("2.4 GHz keyboard is asleep or out of range — press a key to wake it and try again");
      }
      if (s.canSend) {
        await this.inner.sendFeature(PKT_SELECT_KB);
        if (this.stepDelayMs > 0) await sleep(this.stepDelayMs);
        await this.inner.sendFeature(report);
        return;
      }
      // If a previous command left an unread reply in the dongle buffer, drain it so canSend unblocks.
      if (s.replyReady && drained < 2) {
        drained += 1;
        await this.drainStaleReply();
        if (this.pollDelayMs > 0) await sleep(this.pollDelayMs);
        continue;
      }
      if (this.pollDelayMs > 0) await sleep(this.pollDelayMs);
    }
    throw new Error("2.4 GHz dongle timed out waiting for dongle send readiness");
  }

  async receiveFeature(): Promise<Uint8Array> {
    await this.waitFor((s) => s.replyReady, "relayed keyboard reply");
    await this.inner.sendFeature(PKT_RELEASE_REPLY);
    if (this.stepDelayMs > 0) await sleep(this.stepDelayMs);
    return this.inner.receiveFeature();
  }
}
