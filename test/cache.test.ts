import { describe, it, expect, vi } from 'vitest';
import { cached } from '../src/lib/cache';

function mockKV(initial: Record<string, string> = {}) {
  const store = new Map(Object.entries(initial));
  return {
    get: vi.fn(async (k: string, _t?: string) => {
      const v = store.get(k);
      return v ? JSON.parse(v) : null;
    }),
    put: vi.fn(async (k: string, v: string) => { store.set(k, v); }),
  } as any;
}

describe('cached', () => {
  it('fetches and stores on miss', async () => {
    const kv = mockKV();
    const fetcher = vi.fn(async () => ({ n: 1 }));
    const out = await cached(kv, 'k', 60, fetcher, () => 1000);
    expect(out).toEqual({ n: 1 });
    expect(fetcher).toHaveBeenCalledOnce();
    expect(kv.put).toHaveBeenCalledOnce();
  });

  it('returns fresh cached value without calling fetcher', async () => {
    const kv = mockKV({ k: JSON.stringify({ data: { n: 2 }, exp: 5000 }) });
    const fetcher = vi.fn(async () => ({ n: 99 }));
    const out = await cached(kv, 'k', 60, fetcher, () => 1000);
    expect(out).toEqual({ n: 2 });
    expect(fetcher).not.toHaveBeenCalled();
  });

  it('refetches when cached value is expired', async () => {
    const kv = mockKV({ k: JSON.stringify({ data: { n: 2 }, exp: 500 }) });
    const fetcher = vi.fn(async () => ({ n: 3 }));
    const out = await cached(kv, 'k', 60, fetcher, () => 1000);
    expect(out).toEqual({ n: 3 });
    expect(fetcher).toHaveBeenCalledOnce();
  });

  it('serves stale value when fetcher throws', async () => {
    const kv = mockKV({ k: JSON.stringify({ data: { n: 2 }, exp: 500 }) });
    const fetcher = vi.fn(async () => { throw new Error('upstream'); });
    const out = await cached(kv, 'k', 60, fetcher, () => 1000);
    expect(out).toEqual({ n: 2 });
  });

  it('rethrows when fetcher fails and no cache exists', async () => {
    const kv = mockKV();
    const fetcher = vi.fn(async () => { throw new Error('upstream'); });
    await expect(cached(kv, 'k', 60, fetcher, () => 1000)).rejects.toThrow('upstream');
  });

  it('returns stale value immediately and refreshes in background when waitUntil is provided', async () => {
    const kv = mockKV({ k: JSON.stringify({ data: { n: 2 }, exp: 500 }) });
    const bg: Promise<unknown>[] = [];
    const fetcher = vi.fn(async () => ({ n: 3 }));

    const out = await cached(kv, 'k', 60, fetcher, () => 1000, (p) => bg.push(p));

    expect(out).toEqual({ n: 2 });
    expect(bg).toHaveLength(1);
    await Promise.all(bg);
    expect(fetcher).toHaveBeenCalledOnce();
    expect(kv.put).toHaveBeenCalledWith(
      'k',
      JSON.stringify({ data: { n: 3 }, exp: 61_000 }),
      { expirationTtl: 604_800 },
    );
  });

  it('swallows background refresh errors without rejecting waitUntil promise', async () => {
    const kv = mockKV({ k: JSON.stringify({ data: { n: 2 }, exp: 500 }) });
    const bg: Promise<unknown>[] = [];
    const fetcher = vi.fn(async () => { throw new Error('github down'); });

    const out = await cached(kv, 'k', 60, fetcher, () => 1000, (p) => bg.push(p));

    expect(out).toEqual({ n: 2 });
    expect(bg).toHaveLength(1);
    await expect(Promise.all(bg)).resolves.toBeDefined();
    expect(kv.put).not.toHaveBeenCalled();
  });
});
