// Where HID devices come from: WebHID in the browser, the Rust side in the desktop app.
//
// Drivers never see this; they get a ReportTransport or FeatureReportTransport. The device glue
// (drivers/hid-devices.ts) is written once against HidBackend, so every keyboard family works the
// same in the browser and in the desktop app. Framework-free and Node-compatible.

import type { FeatureReportTransport, ReportTransport } from "./types.ts";

export interface HidCollection {
  usagePage: number;
  usage: number;
}

/** What the glue needs to know about a device before opening it. WebHID's HIDDevice already fits. */
export interface HidDeviceRef {
  readonly vendorId: number;
  readonly productId: number;
  readonly productName: string;
  readonly collections: readonly HidCollection[];
}

export interface HidFilter {
  vendorId: number;
  productId: number;
  usagePage?: number;
  usage?: number;
}

export interface ReportOpenOptions {
  /** HID Report ID for numbered report descriptors (default 0 = unnumbered).
   *  When non-zero, writes use this report id and incoming input reports are filtered
   *  to this id with the leading report id byte stripped. */
  reportId?: number;
}

export interface OpenableFeatureTransport extends FeatureReportTransport {
  open(): Promise<void>;
}

export interface HidBackend {
  /** Part of the driver entry id, e.g. "aula-webhid". Stored in settings, so keep it stable. */
  readonly id: string;
  /** True when each device must be granted through a picker first (browsers). */
  readonly needsPicker: boolean;
  supported(): boolean;
  /** Browser: show the picker (needs a click). Desktop: the matching devices that are plugged in. */
  request(filters: HidFilter[]): Promise<HidDeviceRef[]>;
  /** Devices usable without a prompt: granted earlier (browser) or plugged in (desktop). */
  available(filters: HidFilter[]): Promise<HidDeviceRef[]>;
  /** Open for output reports + input reports (AULA / numbered-report style). */
  openReports(device: HidDeviceRef, options?: ReportOpenOptions): Promise<ReportTransport>;
  /** A feature-report transport, not yet opened (Epomaker style). */
  featureTransport(device: HidDeviceRef): OpenableFeatureTransport;
  /** Call `onLost` once if the device goes away. Returns a function that stops watching. */
  watchDisconnect(device: HidDeviceRef, onLost: () => void): () => void;
  /** Call `onConnect` when a device is plugged in (browser: only ones granted before). `filters`
   *  is read on every check, so it can change (e.g. once definitions load). Returns a stop function. */
  watchConnect(filters: () => HidFilter[], onConnect: () => void): () => void;
}
