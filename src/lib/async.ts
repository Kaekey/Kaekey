// Framework-neutral async helpers shared across drivers, catalog loading, and tests.

/** Cache an async loader once resolved; clear the cached promise on failure so the next call retries. */
export function lazyAsync<T>(load: () => Promise<T>): () => Promise<T> {
  let pending: Promise<T> | null = null;
  return () => (pending ??= load().catch((e) => { pending = null; throw e; }));
}
