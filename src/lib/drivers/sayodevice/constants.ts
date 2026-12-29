// Constants, bounds validation, and unit helpers for SayoDevice v2 drivers.
// See docs/protocols/sayodevice.md for wire units and observed vendor limits.

import type { TravelLimits } from "../../types.ts";

export { checkedUm, requireFinite, round3 } from "../shared.ts";

export const REPLY_TIMEOUT_MS = 1500;
/** How long a cancelled in-flight SayoDevice exchange stays on the wire queue to drain a late reply. */
export const DRAIN_TIMEOUT_MS = 250;

export function actuationRange(travel: TravelLimits): [number, number] {
  return [travel.min, travel.max];
}

export function rtRange(travel: TravelLimits): [number, number] {
  return [travel.rtMin, travel.rtMax];
}
