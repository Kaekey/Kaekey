// Moves raw HID reports. Drivers depend on this interface only, so the same driver
// runs over WebHID in the browser and over other transports in tests or a desktop app.

export interface ReportTransport {
  /** Send one output report (using the report id configured when opened; default 0). */
  send(report: Uint8Array): Promise<void>;
  /** Subscribe to input reports for the configured report id (report id stripped). Returns an unsubscribe function. */
  onReport(listener: (data: Uint8Array) => void): () => void;
  close(): Promise<void>;
}

export interface FeatureReportTransport {
  /** Send one 64-byte feature report (report id 0). */
  sendFeature(report: Uint8Array): Promise<void>;
  /** Receive one 64-byte feature report (report id 0, report id stripped). */
  receiveFeature(): Promise<Uint8Array>;
  close(): Promise<void>;
}

/** Link & power snapshot reported locally by a wireless receiver (e.g. 2.4 GHz dongle). */
export interface WirelessTransportStatus {
  readonly online: boolean;
  readonly battery: number | null;
  readonly charging: boolean;
}

/** Feature-report transport backed by a wireless receiver that exposes local status polling. */
export interface WirelessFeatureTransport extends FeatureReportTransport {
  readonly status: WirelessTransportStatus;
  refreshStatus(): Promise<WirelessTransportStatus>;
}

export function isWirelessFeatureTransport(
  transport: FeatureReportTransport,
): transport is WirelessFeatureTransport {
  const candidate = transport as Partial<WirelessFeatureTransport>;
  return typeof candidate.refreshStatus === "function"
    && candidate.status != null
    && typeof candidate.status === "object";
}

/** Race `promise` against a deadline, clearing the timer on settle so no timer leaks. */
export function withTimeout<T>(promise: Promise<T>, ms: number, what: string): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(`${what} timed out after ${ms} ms`)), ms);
    promise.then(
      (v) => { clearTimeout(timer); resolve(v); },
      (e) => { clearTimeout(timer); reject(e); },
    );
  });
}
