import type { LangStat, GitHubData, ProfileData, CommitInfo } from './types';
import { cached, type WaitUntilFn } from './cache';
import { GITHUB_USER, PROJECTS } from '../data/profile';
import snapshot from '../data/github-snapshot.json';

export const GITHUB_CACHE_TTL_SECONDS = 3600;

interface RawUser {
  login: string;
  name: string | null;
  location: string | null;
  avatar_url: string;
}

interface RawRepo {
  language: string | null;
  fork: boolean;
}

export function aggregateLanguages(repos: { language: string | null }[]): LangStat[] {
  const counts = new Map<string, number>();
  let total = 0;
  for (const { language } of repos) {
    if (!language) continue;
    counts.set(language, (counts.get(language) ?? 0) + 1);
    total++;
  }
  return [...counts.entries()]
    .map(([name, n]) => ({ name, pct: Math.round((n / total) * 100) }))
    .sort((a, b) => b.pct - a.pct);
}

const API = 'https://api.github.com';

function headers(token?: string): Record<string, string> {
  const h: Record<string, string> = {
    'User-Agent': 'fullstackjam-site',
    Accept: 'application/vnd.github+json',
  };
  if (token) h.Authorization = `Bearer ${token}`;
  return h;
}

async function ghJson(url: string, token?: string): Promise<any> {
  const res = await fetch(url, { headers: headers(token) });
  if (!res.ok) throw new Error(`GitHub ${res.status} for ${url}`);
  return res.json();
}

/** Latest commit on a repo's default branch. Tolerant: returns null on failure
 *  (so one unreachable repo never sinks the whole data fetch). */
async function fetchLatestCommit(owner: string, repo: string, token?: string): Promise<CommitInfo | null> {
  try {
    const arr = (await ghJson(`${API}/repos/${owner}/${repo}/commits?per_page=1`, token)) as any[];
    const c = arr?.[0];
    if (!c) return null;
    return {
      message: String(c.commit?.message ?? '').split('\n')[0],
      sha: String(c.sha ?? '').slice(0, 7),
      url: c.html_url,
      date: c.commit?.author?.date ?? '',
    };
  } catch (err) {
    console.warn(`GitHub latest commit ${owner}/${repo} unavailable:`, err instanceof Error ? err.message : err);
    return null;
  }
}

async function fetchAll(token?: string): Promise<GitHubData> {
  const commitProjects = PROJECTS.filter((p) => p.latestCommit);
  const [user, rawRepos, commitResults] = await Promise.all([
    ghJson(`${API}/users/${GITHUB_USER}`, token) as Promise<RawUser>,
    ghJson(`${API}/users/${GITHUB_USER}/repos?per_page=100&sort=updated`, token) as Promise<RawRepo[]>,
    Promise.all(
      commitProjects.map(async (p) => {
        const { owner, repo } = p.latestCommit!;
        const info = await fetchLatestCommit(owner, repo, token);
        return { key: `${owner}/${repo}`, info };
      }),
    ),
  ]);

  if (!user || typeof user.login !== 'string') throw new Error('GitHub: unexpected user payload');

  const profile: ProfileData = {
    name: user.name || user.login,
    location: user.location || 'Remote',
    avatarUrl: user.avatar_url,
  };

  // Exclude forks so the language mix reflects work actually authored here.
  const languages: LangStat[] = aggregateLanguages(rawRepos.filter((r) => !r.fork));

  const latestCommits: Record<string, CommitInfo> = {};
  for (const { key, info } of commitResults) {
    if (info) latestCommits[key] = info;
  }

  return { profile, languages, latestCommits };
}

/** Orchestrator: cached live data, snapshot fallback so the site is never empty. */
export async function getGitHubData(
  env: { GITHUB_CACHE: KVNamespace; GITHUB_TOKEN?: string },
  waitUntil?: WaitUntilFn,
): Promise<GitHubData> {
  try {
    return await cached(
      env.GITHUB_CACHE,
      `gh:${GITHUB_USER}`,
      GITHUB_CACHE_TTL_SECONDS,
      () => fetchAll(env.GITHUB_TOKEN),
      Date.now,
      waitUntil,
    );
  } catch {
    return snapshot as GitHubData;
  }
}
