import type { Rgb } from "./types";

/** Per-key decoration a page puts on the keyboard view. */
export interface KeyOverlay {
  /** Small value text in the key's corner (e.g. "1.60"). */
  sub?: string;
  /** Background colour (e.g. live lighting). */
  bg?: Rgb;
  /** 0..1 travel bar drawn from the bottom of the key. */
  fill?: number;
  /** Small accent dot (e.g. rapid trigger on). */
  dot?: boolean;
}

export type OverlayFn = (keyId: string) => KeyOverlay;
