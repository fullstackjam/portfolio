import { describe, it, expect, vi, afterEach } from 'vitest';
import { aggregateLanguages, getGitHubData, GITHUB_CACHE_TTL_SECONDS } from '../src/lib/github';

afterEach(() => {
  vi.restoreAllMocks();
});

describe('aggregateLanguages', () => {
  it('counts languages across repos and returns sorted percentages', () => {
    const repos = [
      { language: 'Go' }, { language: 'Go' }, { language: 'TypeScript' }, { language: null },
    ] as any;
    const out = aggregateLanguages(repos);
    expect(out[0]).toEqual({ name: 'Go', pct: 67 });
    expect(out[1]).toEqual({ name: 'TypeScript', pct: 33 });
    expect(out).toHaveLength(2);
  });
});

describe('getGitHubData', () => {
  it('uses at least a 1-hour soft cache TTL', () => {
    expect(GITHUB_CACHE_TTL_SECONDS).toBeGreaterThanOrEqual(3600);
  });

  it('serves stale KV entry via waitUntil without blocking SSR on GitHub fetch', async () => {
    const staleData = {
      profile: { name: 'Jam', location: 'Remote', avatarUrl: 'https://example.com/a.png' },
      languages: [{ name: 'Go', pct: 100 }],
      latestCommits: {},
    };
    const kv = {
      get: vi.fn(async () => ({ data: staleData, exp: 1 })),
      put: vi.fn(async () => {}),
    } as any;
    const bg: Promise<unknown>[] = [];
    const fetchSpy = vi.spyOn(globalThis, 'fetch').mockImplementation(async () => {
      throw new Error('network error');
    });

    const result = await getGitHubData({ GITHUB_CACHE: kv }, (p) => bg.push(p));

    expect(result).toEqual(staleData);
    expect(bg).toHaveLength(1);
    await Promise.all(bg);
    expect(fetchSpy).toHaveBeenCalled();
  });
});
