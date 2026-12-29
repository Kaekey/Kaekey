// Framework-neutral async helpers shared across drivers, catalog loading, and tests.

/** Cache an async loader once resolved; clear the cached promise on failure so the next call retries. */
export function lazyAsync<T>(load: () => Promise<T>): () => Promise<T> {
  let pending: Promise<T> | null = null;
  return () => (pending ??= load().catch((e) => { pending = null; throw e; }));
}

/** Stop waiting for an operation that the host may not be able to interrupt. */
export async function abortable<T>(work: Promise<T>, signal?: AbortSignal): Promise<T> {
  if (!signal) return work;
  let cancel!: () => void;
  const cancelled = new Promise<never>((_, reject) => {
    cancel = () => reject(signal.reason);
    if (signal.aborted) cancel();
    else signal.addEventListener("abort", cancel, { once: true });
  });
  try {
    return await Promise.race([work, cancelled]);
  } finally {
    signal.removeEventListener("abort", cancel);
  }
}

export async function sleep(ms: number, signal?: AbortSignal): Promise<void> {
  signal?.throwIfAborted();
  if (ms <= 0) return;
  let timer: ReturnType<typeof setTimeout>;
  const elapsed = new Promise<void>(resolve => { timer = setTimeout(resolve, ms); });
  try {
    await abortable(elapsed, signal);
  } finally {
    clearTimeout(timer!);
  }
}
