import { describe, it, expect, vi, beforeEach } from 'vitest';
import type { KVNamespace } from '@cloudflare/workers-types';
import { TOOLS, executeTool } from '../src/lib/github-tools';

function mockKv(): KVNamespace {
  const store = new Map<string, string>();
  return {
    get: vi.fn(async (key: string, type?: string) => {
      const v = store.get(key);
      if (v === undefined) return null;
      return type === 'json' ? JSON.parse(v) : v;
    }),
    put: vi.fn(async (key: string, value: string) => { store.set(key, value); }),
  } as unknown as KVNamespace;
}

function mockFetch(payload: unknown, status = 200) {
  return vi.fn(async () => ({
    ok: status >= 200 && status < 300,
    status,
    json: async () => payload,
  })) as unknown as typeof fetch;
}

describe('TOOLS schema', () => {
  it('exposes three function tools', () => {
    expect(TOOLS).toHaveLength(3);
    const names = TOOLS.map(t => t.function.name);
    expect(names).toEqual(['list_repos', 'get_commits', 'search_repos']);
  });

  it('every tool has type=function and required parameters object', () => {
    for (const t of TOOLS) {
      expect(t.type).toBe('function');
      expect(t.function.parameters.type).toBe('object');
    }
  });
});

describe('executeTool: list_repos', () => {
  beforeEach(() => { vi.restoreAllMocks(); });

  it('returns formatted lines for each repo', async () => {
    const repos = [
      { name: 'cloudlab', language: 'Python', stargazers_count: 12, updated_at: '2026-06-10T08:00:00Z' },
      { name: 'k8s-gitops', language: 'Python', stargazers_count: 5, updated_at: '2026-05-01T00:00:00Z' },
    ];
    globalThis.fetch = mockFetch(repos);
    const out = await executeTool('list_repos', {}, mockKv());
    expect(out).toContain('cloudlab · Python · ⭐12 · updated 2026-06-10');
    expect(out).toContain('k8s-gitops · Python · ⭐5 · updated 2026-05-01');
  });

  it('merges featured external org repos (e.g. openbootdotdev/openboot) sorted by recency', async () => {
    globalThis.fetch = vi.fn(async (url: string | URL) => {
      const s = String(url);
      if (s.includes('/users/fullstackjam/repos')) {
        return {
          ok: true,
          status: 200,
          json: async () => [
            { name: 'cloudlab', full_name: 'fullstackjam/cloudlab', language: 'Python', stargazers_count: 0, updated_at: '2026-11-30T10:00:00Z' },
          ],
        };
      }
      if (s.includes('/repos/openbootdotdev/openboot')) {
        return {
          ok: true,
          status: 200,
          json: async () => ({
            name: 'openboot',
            full_name: 'openbootdotdev/openboot',
            language: 'Go',
            stargazers_count: 280,
            updated_at: '2026-12-01T14:00:00Z',
            description: 'Mac dev environment setup',
            topics: ['cli', 'macos'],
          }),
        };
      }
      return { ok: false, status: 404, json: async () => ({}) };
    }) as unknown as typeof fetch;

    const out = await executeTool('list_repos', {}, mockKv());
    const lines = out.split('\n');
    expect(lines[0]).toBe('openbootdotdev/openboot · Go · ⭐280 · updated 2026-12-01');
    expect(lines[1]).toBe('cloudlab · Python · ⭐0 · updated 2026-11-30');
  });

  it('caps at 20 lines', async () => {
    const repos = Array.from({ length: 30 }, (_, i) => ({
      name: `r${i}`, language: 'TS', stargazers_count: 0, updated_at: '2026-01-01T00:00:00Z',
    }));
    globalThis.fetch = mockFetch(repos);
    const out = await executeTool('list_repos', {}, mockKv());
    expect(out.split('\n')).toHaveLength(20);
  });

  it('uses em-dash for null language', async () => {
    globalThis.fetch = mockFetch([{ name: 'x', language: null, stargazers_count: 0, updated_at: '2026-01-01T00:00:00Z' }]);
    const out = await executeTool('list_repos', {}, mockKv());
    expect(out).toContain('x · — · ⭐0 · updated 2026-01-01');
  });

  it('returns error string on fetch failure', async () => {
    globalThis.fetch = mockFetch({}, 500);
    const out = await executeTool('list_repos', {}, mockKv());
    expect(out).toBe('error fetching repos');
  });

  it('caches the repos response across calls', async () => {
    const repos = [{ name: 'a', language: 'Go', stargazers_count: 1, updated_at: '2026-01-01T00:00:00Z' }];
    const fetchSpy = mockFetch(repos);
    globalThis.fetch = fetchSpy;
    const kv = mockKv();
    await executeTool('list_repos', {}, kv);
    const callsAfterFirst = (fetchSpy as ReturnType<typeof vi.fn>).mock.calls.length;
    await executeTool('list_repos', {}, kv);
    expect(fetchSpy).toHaveBeenCalledTimes(callsAfterFirst);
  });
});

function mockFetchStatus(payload: unknown, status: number) {
  return vi.fn(async () => ({
    ok: status >= 200 && status < 300,
    status,
    json: async () => payload,
  })) as unknown as typeof fetch;
}

describe('executeTool: get_commits', () => {
  beforeEach(() => { vi.restoreAllMocks(); });

  it('returns formatted commit lines', async () => {
    const commits = [
      { sha: 'abcdef1234567', commit: { message: 'feat: add x\n\nbody', author: { date: '2026-06-15T10:00:00Z' } } },
      { sha: '0123456789ab0', commit: { message: 'fix: y', author: { date: '2026-06-14T09:00:00Z' } } },
    ];
    globalThis.fetch = mockFetch(commits);
    const out = await executeTool('get_commits', { repo: 'cloudlab', limit: 2 }, mockKv());
    expect(out).toContain('[abcdef1] 2026-06-15: feat: add x');
    expect(out).toContain('[0123456] 2026-06-14: fix: y');
  });

  it('resolves featured external repo short name openboot to openbootdotdev/openboot', async () => {
    const fetchSpy = mockFetch([]);
    globalThis.fetch = fetchSpy;
    await executeTool('get_commits', { repo: 'openboot', limit: 3 }, mockKv());
    const url = (fetchSpy as unknown as { mock: { calls: [string][] } }).mock.calls[0][0];
    expect(url).toContain('/repos/openbootdotdev/openboot/commits?per_page=3');
  });

  it('supports explicit owner/repo slug', async () => {
    const fetchSpy = mockFetch([]);
    globalThis.fetch = fetchSpy;
    await executeTool('get_commits', { repo: 'openbootdotdev/openboot', limit: 2 }, mockKv());
    const url = (fetchSpy as unknown as { mock: { calls: [string][] } }).mock.calls[0][0];
    expect(url).toContain('/repos/openbootdotdev/openboot/commits?per_page=2');
  });

  it('rejects invalid repo slugs', async () => {
    const fetchSpy = mockFetch([]);
    globalThis.fetch = fetchSpy;
    const out = await executeTool('get_commits', { repo: '../evil/path' }, mockKv());
    expect(out).toBe('invalid repo');
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it('defaults limit to 5 when omitted', async () => {
    const fetchSpy = mockFetch([]);
    globalThis.fetch = fetchSpy;
    await executeTool('get_commits', { repo: 'cloudlab' }, mockKv());
    const url = (fetchSpy as unknown as { mock: { calls: [string][] } }).mock.calls[0][0];
    expect(url).toContain('per_page=5');
  });

  it('clamps limit to 10', async () => {
    const fetchSpy = mockFetch([]);
    globalThis.fetch = fetchSpy;
    await executeTool('get_commits', { repo: 'cloudlab', limit: 50 }, mockKv());
    const url = (fetchSpy as unknown as { mock: { calls: [string][] } }).mock.calls[0][0];
    expect(url).toContain('per_page=10');
  });

  it('clamps limit to minimum 1', async () => {
    const fetchSpy = mockFetch([]);
    globalThis.fetch = fetchSpy;
    await executeTool('get_commits', { repo: 'cloudlab', limit: 0 }, mockKv());
    const url = (fetchSpy as unknown as { mock: { calls: [string][] } }).mock.calls[0][0];
    expect(url).toContain('per_page=1');
  });

  it('returns repo not found on 404', async () => {
    globalThis.fetch = mockFetchStatus({}, 404);
    const out = await executeTool('get_commits', { repo: 'nope' }, mockKv());
    expect(out).toBe('repo not found');
  });

  it('returns rate limit string on 403', async () => {
    globalThis.fetch = mockFetchStatus({}, 403);
    const out = await executeTool('get_commits', { repo: 'cloudlab' }, mockKv());
    expect(out).toBe('GitHub rate limit hit — try again shortly');
  });
});

describe('executeTool: unknown tool', () => {
  it('returns unknown tool string', async () => {
    const out = await executeTool('nonsense', {}, mockKv());
    expect(out).toBe('unknown tool');
  });
});

describe('executeTool: search_repos', () => {
  beforeEach(() => { vi.restoreAllMocks(); });

  it('filters by language case-insensitively', async () => {
    const repos = [
      { name: 'a', language: 'Go', stargazers_count: 1, updated_at: '2026-01-01T00:00:00Z', description: null, topics: [] },
      { name: 'b', language: 'TypeScript', stargazers_count: 2, updated_at: '2026-01-01T00:00:00Z', description: null, topics: [] },
    ];
    globalThis.fetch = mockFetch(repos);
    const out = await executeTool('search_repos', { query: 'go' }, mockKv());
    expect(out).toContain('a · Go');
    expect(out).not.toContain('b · TypeScript');
  });

  it('finds external featured org repo by name or topic', async () => {
    globalThis.fetch = vi.fn(async (url: string | URL) => {
      const s = String(url);
      if (s.includes('/users/fullstackjam/repos')) {
        return { ok: true, status: 200, json: async () => [] };
      }
      if (s.includes('/repos/openbootdotdev/openboot')) {
        return {
          ok: true,
          status: 200,
          json: async () => ({
            name: 'openboot',
            full_name: 'openbootdotdev/openboot',
            language: 'Go',
            stargazers_count: 280,
            updated_at: '2026-12-01T14:00:00Z',
            description: 'Set up your Mac dev environment',
            topics: ['cli', 'macos'],
          }),
        };
      }
      return { ok: false, status: 404, json: async () => ({}) };
    }) as unknown as typeof fetch;

    const out = await executeTool('search_repos', { query: 'macos' }, mockKv());
    expect(out).toContain('openbootdotdev/openboot · Go · ⭐280');
  });

  it('filters by topic', async () => {
    const repos = [
      { name: 'r1', language: 'Py', stargazers_count: 0, updated_at: '2026-01-01T00:00:00Z', description: '', topics: ['kubernetes', 'gitops'] },
      { name: 'r2', language: 'Py', stargazers_count: 0, updated_at: '2026-01-01T00:00:00Z', description: '', topics: ['cli'] },
    ];
    globalThis.fetch = mockFetch(repos);
    const out = await executeTool('search_repos', { query: 'kubernetes' }, mockKv());
    expect(out).toContain('r1');
    expect(out).not.toContain('r2');
  });

  it('filters by description', async () => {
    const repos = [
      { name: 'r1', language: 'Py', stargazers_count: 0, updated_at: '2026-01-01T00:00:00Z', description: 'a homelab cluster', topics: [] },
      { name: 'r2', language: 'Py', stargazers_count: 0, updated_at: '2026-01-01T00:00:00Z', description: 'a chatbot', topics: [] },
    ];
    globalThis.fetch = mockFetch(repos);
    const out = await executeTool('search_repos', { query: 'homelab' }, mockKv());
    expect(out).toContain('r1');
    expect(out).not.toContain('r2');
  });

  it('returns no matching repos when nothing matches', async () => {
    globalThis.fetch = mockFetch([
      { name: 'x', language: 'Go', stargazers_count: 0, updated_at: '2026-01-01T00:00:00Z', description: '', topics: [] },
    ]);
    const out = await executeTool('search_repos', { query: 'rust' }, mockKv());
    expect(out).toBe('no matching repos');
  });

  it('returns missing query when query is empty', async () => {
    const out = await executeTool('search_repos', { query: '' }, mockKv());
    expect(out).toBe('missing query');
  });
});
