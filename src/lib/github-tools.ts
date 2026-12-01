import type { KVNamespace } from '@cloudflare/workers-types';
import { GITHUB_USER, PROJECTS } from '../data/profile';
import { cached } from './cache';

export interface DeepSeekTool {
  type: 'function';
  function: {
    name: string;
    description: string;
    parameters: {
      type: 'object';
      properties: Record<string, { type: string; description?: string; default?: unknown }>;
      required: string[];
    };
  };
}

export const TOOLS: DeepSeekTool[] = [
  {
    type: 'function',
    function: {
      name: 'list_repos',
      description: "List the site owner's public GitHub repositories (including featured org repos), sorted by most recently updated.",
      parameters: { type: 'object', properties: {}, required: [] },
    },
  },
  {
    type: 'function',
    function: {
      name: 'get_commits',
      description: "Get the most recent commits for a specific repository (accepts repo name or owner/repo slug).",
      parameters: {
        type: 'object',
        properties: {
          repo: { type: 'string', description: 'Repository name (e.g. cloudlab, openboot) or owner/repo slug' },
          limit: { type: 'number', description: 'Number of commits to return (1-10)', default: 5 },
        },
        required: ['repo'],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'search_repos',
      description: "Search the site owner's public repos (including featured org repos) by name, description, language, or topic.",
      parameters: {
        type: 'object',
        properties: {
          query: { type: 'string', description: 'Search keyword (case-insensitive)' },
        },
        required: ['query'],
      },
    },
  },
];

const API = 'https://api.github.com';
const TTL = 900;
const SEGMENT_RE = /^[A-Za-z0-9_.-]+$/;

function parseGitHubRepoUrl(url: string): { owner: string; repo: string } | null {
  const m = url.match(/^https?:\/\/github\.com\/([^/]+)\/([^/#?]+)/i);
  if (!m) return null;
  return { owner: m[1], repo: m[2].replace(/\.git$/i, '') };
}

const FEATURED_REPOS = PROJECTS
  .map(p => ({ alias: p.name.toLowerCase(), parsed: parseGitHubRepoUrl(p.url) }))
  .filter((x): x is { alias: string; parsed: { owner: string; repo: string } } => x.parsed !== null);

const EXTERNAL_REPOS = Array.from(
  new Map(
    FEATURED_REPOS
      .filter(({ parsed }) => parsed.owner.toLowerCase() !== GITHUB_USER.toLowerCase())
      .map(({ parsed }) => [`${parsed.owner}/${parsed.repo}`.toLowerCase(), parsed]),
  ).values(),
);

const FEATURED_SLUG_BY_SHORT_NAME = new Map<string, string>();
for (const { alias, parsed } of FEATURED_REPOS) {
  const slug = `${parsed.owner}/${parsed.repo}`;
  FEATURED_SLUG_BY_SHORT_NAME.set(alias, slug);
  FEATURED_SLUG_BY_SHORT_NAME.set(parsed.repo.toLowerCase(), slug);
}

function isValidSegment(s: string): boolean {
  return SEGMENT_RE.test(s) && s !== '.' && s !== '..';
}

function resolveRepoSlug(raw: string): string | null {
  const trimmed = raw.trim();
  if (!trimmed) return null;
  const parts = trimmed.split('/');
  if (parts.length === 2) {
    const [owner, repo] = parts;
    return isValidSegment(owner) && isValidSegment(repo) ? `${owner}/${repo}` : null;
  }
  if (parts.length === 1 && isValidSegment(trimmed)) {
    return FEATURED_SLUG_BY_SHORT_NAME.get(trimmed.toLowerCase()) ?? `${GITHUB_USER}/${trimmed}`;
  }
  return null;
}

function headers(token?: string): Record<string, string> {
  const h: Record<string, string> = {
    'User-Agent': 'fullstackjam-site',
    Accept: 'application/vnd.github+json',
  };
  if (token) h.Authorization = `Bearer ${token}`;
  return h;
}

interface RawRepo {
  name: string;
  full_name?: string;
  language: string | null;
  stargazers_count: number;
  updated_at: string;
  description?: string | null;
  topics?: string[];
}

interface RepoLine {
  name: string;
  slug: string;
  language: string | null;
  stars: number;
  updated: string;
  updatedAt: string;
  description: string;
  topics: string[];
}

function toRepoLine(r: RawRepo, externalOwner?: string): RepoLine {
  const slug = (r.full_name ?? `${externalOwner ?? GITHUB_USER}/${r.name}`).toLowerCase();
  const displayName = externalOwner ? (r.full_name ?? `${externalOwner}/${r.name}`) : r.name;
  return {
    name: displayName,
    slug,
    language: r.language ?? null,
    stars: r.stargazers_count ?? 0,
    updated: r.updated_at.slice(0, 10),
    updatedAt: r.updated_at,
    description: r.description ?? '',
    topics: r.topics ?? [],
  };
}

async function fetchExternalRepo(
  owner: string,
  repo: string,
  token?: string,
): Promise<RepoLine | null> {
  try {
    const res = await fetch(`${API}/repos/${owner}/${repo}`, { headers: headers(token) });
    if (!res.ok) return null;
    const raw = (await res.json()) as RawRepo | unknown;
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
    const r = raw as RawRepo;
    if (typeof r.name !== 'string' || typeof r.updated_at !== 'string') return null;
    return toRepoLine(r, owner);
  } catch {
    return null;
  }
}

async function fetchRepos(kv: KVNamespace, token?: string): Promise<RepoLine[]> {
  return cached(kv, `gh:repos:${GITHUB_USER}:v2`, TTL, async () => {
    const [userRes, ...externalLines] = await Promise.all([
      fetch(`${API}/users/${GITHUB_USER}/repos?sort=updated&per_page=30&type=public`, {
        headers: headers(token),
      }),
      ...EXTERNAL_REPOS.map(({ owner, repo }) => fetchExternalRepo(owner, repo, token)),
    ]);
    if (!userRes.ok) throw new Error(`github ${userRes.status}`);
    const raw = (await userRes.json()) as RawRepo[];
    const bySlug = new Map<string, RepoLine>();
    for (const r of raw) {
      const line = toRepoLine(r);
      bySlug.set(line.slug, line);
    }
    for (const ext of externalLines) {
      if (ext && !bySlug.has(ext.slug)) {
        bySlug.set(ext.slug, ext);
      }
    }
    return [...bySlug.values()].sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
  });
}

function formatRepos(repos: RepoLine[]): string {
  return repos
    .slice(0, 20)
    .map(r => `${r.name} · ${r.language ?? '—'} · ⭐${r.stars} · updated ${r.updated}`)
    .join('\n');
}

async function listReposTool(kv: KVNamespace, token?: string): Promise<string> {
  try {
    return formatRepos(await fetchRepos(kv, token));
  } catch {
    return 'error fetching repos';
  }
}

interface RawCommit {
  sha: string;
  commit: { message: string; author: { date: string } };
}

async function getCommitsTool(
  repo: string,
  rawLimit: number,
  kv: KVNamespace,
  token?: string,
): Promise<string> {
  const slug = resolveRepoSlug(repo);
  if (!slug) return 'invalid repo';
  const limit = Math.max(1, Math.min(10, Math.floor(rawLimit)));
  const key = `gh:commits:${slug}:${limit}`;
  try {
    const lines = await cached<string[]>(kv, key, TTL, async () => {
      const res = await fetch(`${API}/repos/${slug}/commits?per_page=${limit}`, {
        headers: headers(token),
      });
      if (res.status === 404) throw new Error('not_found');
      if (res.status === 403) throw new Error('rate_limit');
      if (!res.ok) throw new Error('fetch_failed');
      const raw = (await res.json()) as RawCommit[];
      return raw.map(c => {
        const sha7 = c.sha.slice(0, 7);
        const date = c.commit.author.date.slice(0, 10);
        const firstLine = c.commit.message.split('\n')[0];
        return `[${sha7}] ${date}: ${firstLine}`;
      });
    });
    return lines.join('\n');
  } catch (err) {
    const msg = (err as Error).message;
    if (msg === 'not_found') return 'repo not found';
    if (msg === 'rate_limit') return 'GitHub rate limit hit — try again shortly';
    return 'error fetching commits';
  }
}

async function searchReposTool(
  query: string,
  kv: KVNamespace,
  token?: string,
): Promise<string> {
  if (!query.trim()) return 'missing query';
  let repos: RepoLine[];
  try {
    repos = await fetchRepos(kv, token);
  } catch {
    return 'error fetching repos';
  }
  const q = query.toLowerCase();
  const matches = repos.filter(r =>
    r.name.toLowerCase().includes(q) ||
    (r.language?.toLowerCase().includes(q) ?? false) ||
    r.description.toLowerCase().includes(q) ||
    r.topics.some(t => t.toLowerCase().includes(q))
  );
  if (matches.length === 0) return 'no matching repos';
  return formatRepos(matches);
}

export async function executeTool(
  name: string,
  args: Record<string, unknown>,
  kv: KVNamespace,
  token?: string,
): Promise<string> {
  if (name === 'list_repos') return listReposTool(kv, token);
  if (name === 'get_commits') {
    const repo = String(args.repo ?? '');
    const limit = typeof args.limit === 'number' ? args.limit : 5;
    if (!repo) return 'missing repo';
    return getCommitsTool(repo, limit, kv, token);
  }
  if (name === 'search_repos') {
    const query = String(args.query ?? '');
    return searchReposTool(query, kv, token);
  }
  return 'unknown tool';
}
