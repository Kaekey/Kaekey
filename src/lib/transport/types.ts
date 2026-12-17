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
