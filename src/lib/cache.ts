interface Entry<T> { data: T; exp: number; }

const MIN_KV_RETENTION_SECONDS = 7 * 24 * 60 * 60; // keep stale entries for 7d so SWR survives quiet periods

export type WaitUntilFn = (promise: Promise<unknown>) => void;

/**
 * Read-through cache over Workers KV with stale-on-error and optional
 * stale-while-revalidate (when `waitUntil` is provided).
 * `now` is injectable for testing.
 */
export async function cached<T>(
  kv: KVNamespace,
  key: string,
  ttlSeconds: number,
  fetcher: () => Promise<T>,
  now: () => number = Date.now,
  waitUntil?: WaitUntilFn,
): Promise<T> {
  const t = now();
  const entry = (await kv.get(key, 'json')) as Entry<T> | null;

  if (entry && entry.exp > t) return entry.data;

  const kvTtl = Math.max(ttlSeconds * 8, MIN_KV_RETENTION_SECONDS);

  if (entry && waitUntil) {
    const refresh = (async () => {
      try {
        const data = await fetcher();
        const next: Entry<T> = { data, exp: t + ttlSeconds * 1000 };
        await kv.put(key, JSON.stringify(next), { expirationTtl: kvTtl });
      } catch {
        // Keep stale entry in KV so a subsequent request can retry
      }
    })();
    waitUntil(refresh);
    return entry.data;
  }

  try {
    const data = await fetcher();
    const next: Entry<T> = { data, exp: t + ttlSeconds * 1000 };
    await kv.put(key, JSON.stringify(next), { expirationTtl: kvTtl });
    return data;
  } catch (err) {
    if (entry) return entry.data; // stale-on-error
    throw err;
  }
}
