// RY5088 2.4 GHz wireless dongle wrapper (supports both SPI-forward 0x3151:0x5038
// and 0xF6-relay 0x39AB:0x9019 receivers).
//
// In "spi" mode (0x3151:0x5038, standard RongYuan 2.4G Wireless Keyboard receiver):
//   - Commands outside 0xF0..0xFE are forwarded directly to the keyboard over SPI/RF.
//   - Forwarding a new command automatically clears the dongle's 1-slot response cache.
//   - To read a reply, poll 0xF7 (GET_DONGLE_STATUS) until reply[0] != 0 (has_response),
//     then send 0xFC (GET_CACHED_RESPONSE) and read the 64-byte feature report.
//   - 0xF7 layout (64-byte payload, Report ID stripped):
//       [0] has_response, [1] battery (0..100), [2] reserved, [3] kb_charging (0/1),
//       [4] online/alive (1), [5] rf_ready (0/1), [6] dongle_alive (1).
//
// In "relay" mode (0x39AB:0x9019):
//   1. Poll 0xF7 until reply[5] == 1 (canSend) and verify reply[3] == 0 (online).
//   2. Send 0xF6 (sub=10) to select the keyboard target, then send the payload.
//   3. Poll 0xF7 until reply[0] == 1 (replyReady), send 0xFC, then read the report.
//
// Framework-free and Node-compatible.

import { sleep } from "../async.ts";
import type { FeatureReportTransport, WirelessFeatureTransport, WirelessTransportStatus } from "./types.ts";

const REPORT_SIZE = 64;
const CMD_SELECT_KB = 0xf6;
const CMD_STATUS = 0xf7;
const CMD_RELEASE_REPLY = 0xfc;
const TARGET_KEYBOARD = 10;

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

export type DongleMode = "spi" | "relay";

export interface DongleStatus extends WirelessTransportStatus {
  replyReady: boolean;
  canSend: boolean;
}

export interface EpomakerDongleOptions {
  /** Dongle wire protocol: "spi" (0x3151:0x5038) or "relay" (0x39AB:0x9019, default). */
  mode?: DongleMode;
  /** Delay between 0xF7 status polls in ms (default 15 for spi, 20 for relay). */
  pollDelayMs?: number;
  /** Maximum 0xF7 poll attempts before timing out (default 120 for spi, 60 for relay). */
  maxPolls?: number;
  /** Delay after sending 0xF6 / 0xFC before the next USB transfer (default 5 for spi, 10 for relay). */
  stepDelayMs?: number;
}

export class EpomakerDongleTransport implements WirelessFeatureTransport {
  private readonly inner: FeatureReportTransport & { open?: () => Promise<void> };
  private readonly mode: DongleMode;
  private readonly pollDelayMs: number;
  private readonly maxPolls: number;
  private readonly stepDelayMs: number;
  private lastStatus: DongleStatus = {
    online: true,
    battery: null,
    charging: false,
    replyReady: false,
    canSend: true,
  };

  constructor(inner: FeatureReportTransport & { open?: () => Promise<void> }, opts: EpomakerDongleOptions = {}) {
    this.inner = inner;
    this.mode = opts.mode ?? "relay";
    this.pollDelayMs = opts.pollDelayMs ?? (this.mode === "spi" ? 15 : 20);
    this.maxPolls = opts.maxPolls ?? (this.mode === "spi" ? 120 : 60);
    this.stepDelayMs = opts.stepDelayMs ?? (this.mode === "spi" ? 5 : 10);
  }

  get status(): DongleStatus {
    return { ...this.lastStatus };
  }

  /** Poll dongle-local 0xF7 status (no RF traffic to keyboard) to refresh battery & charging state. */
  async refreshStatus(signal?: AbortSignal): Promise<DongleStatus> {
    return this.pollStatus(signal);
  }

  // A delayed poll must not issue another USB transfer after the driver retires.
  private send(packet: Uint8Array, signal?: AbortSignal) {
    signal?.throwIfAborted();
    return this.inner.sendFeature(packet, signal);
  }

  private receive(signal?: AbortSignal) {
    signal?.throwIfAborted();
    return this.inner.receiveFeature(signal);
  }

  private async pollStatus(signal?: AbortSignal): Promise<DongleStatus> {
    await this.send(PKT_STATUS, signal);
    if (this.stepDelayMs > 0) await sleep(this.stepDelayMs, signal);
    const reply = await this.receive(signal);
    signal?.throwIfAborted();
    const rawBat = reply[1] ?? 0xff;
    const status: DongleStatus = this.mode === "spi"
      ? {
          replyReady: (reply[0] ?? 0) !== 0,
          // After power-up the dongle reports 0 until the keyboard sends its first RF battery packet.
          battery: rawBat > 0 && rawBat <= 100 ? rawBat : null,
          charging: (reply[3] ?? 0) !== 0,
          online: (reply[4] ?? 1) !== 0,
          canSend: (reply[5] ?? 1) !== 0,
        }
      : {
          replyReady: (reply[0] ?? 0) === 1,
          battery: rawBat <= 100 ? rawBat : null,
          charging: (reply[2] ?? 0) === 1,
          online: (reply[3] ?? 1) === 0,
          canSend: (reply[5] ?? 0) === 1,
        };
    this.lastStatus = status;
    return status;
  }

  private static readonly ERR_OFFLINE = "2.4 GHz keyboard is asleep or out of range. Press a key to wake it and try again.";

  private async waitFor(predicate: (s: DongleStatus) => boolean, what: string, signal?: AbortSignal): Promise<DongleStatus> {
    for (let attempt = 0; attempt < this.maxPolls; attempt++) {
      const s = await this.pollStatus(signal);
      if (!s.online) {
        throw new Error(EpomakerDongleTransport.ERR_OFFLINE);
      }
      if (predicate(s)) return s;
      if (this.pollDelayMs > 0) await sleep(this.pollDelayMs, signal);
    }
    throw new Error(`2.4 GHz dongle timed out waiting for ${what}`);
  }

  async open(): Promise<void> {
    await this.inner.open?.();
    try {
      if (this.mode === "spi") {
        // Verify the dongle responds locally to 0xF7 and seed battery/charging status.
        await this.pollStatus();
      } else {
        await this.waitFor((s) => s.canSend || s.replyReady || s.online, "dongle ready");
      }
    } catch (e) {
      await this.inner.close().catch(() => {});
      throw e;
    }
  }

  async close(): Promise<void> {
    await this.inner.close();
  }

  private async drainStaleReply(signal?: AbortSignal): Promise<void> {
    await this.send(PKT_RELEASE_REPLY, signal);
    if (this.stepDelayMs > 0) await sleep(this.stepDelayMs, signal);
    await this.receive(signal).catch(() => undefined);
  }

  async sendFeature(report: Uint8Array, signal?: AbortSignal): Promise<void> {
    if (this.mode === "spi") {
      // 0x3151:0x5038 forwards non-0xF0..0xFE reports directly over SPI/RF and clears the cache.
      await this.send(report, signal);
      return;
    }

    let drained = 0;
    for (let attempt = 0; attempt < this.maxPolls; attempt++) {
      const s = await this.pollStatus(signal);
      if (!s.online) {
        throw new Error(EpomakerDongleTransport.ERR_OFFLINE);
      }
      if (s.canSend) {
        await this.send(PKT_SELECT_KB, signal);
        if (this.stepDelayMs > 0) await sleep(this.stepDelayMs, signal);
        await this.send(report, signal);
        return;
      }
      // If a previous command left an unread reply in the dongle buffer, drain it so canSend unblocks.
      if (s.replyReady && drained < 2) {
        drained += 1;
        await this.drainStaleReply(signal);
        if (this.pollDelayMs > 0) await sleep(this.pollDelayMs, signal);
        continue;
      }
      if (this.pollDelayMs > 0) await sleep(this.pollDelayMs, signal);
    }
    throw new Error("2.4 GHz dongle timed out waiting for dongle send readiness");
  }

  async receiveFeature(signal?: AbortSignal): Promise<Uint8Array> {
    if (this.mode === "spi") {
      for (let attempt = 0; attempt < this.maxPolls; attempt++) {
        const s = await this.pollStatus(signal);
        if (s.replyReady) {
          await this.send(PKT_RELEASE_REPLY, signal);
          if (this.stepDelayMs > 0) await sleep(this.stepDelayMs, signal);
          const reply = await this.receive(signal);
          // If the dongle echoed 0xFC itself, the cached reply wasn't ready yet — keep polling.
          if (reply[0] !== CMD_RELEASE_REPLY) return reply;
        }
        if (this.pollDelayMs > 0) await sleep(this.pollDelayMs, signal);
      }
      throw new Error("2.4 GHz keyboard didn't reply. Press a key to wake it and try again.");
    }

    await this.waitFor((s) => s.replyReady, "relayed keyboard reply", signal);
    await this.send(PKT_RELEASE_REPLY, signal);
    if (this.stepDelayMs > 0) await sleep(this.stepDelayMs, signal);
    return this.receive(signal);
  }
}
