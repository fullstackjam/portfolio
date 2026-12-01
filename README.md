# fullstackjam — personal site

A design-forward personal site with a **Terminal × Brutalist Editorial**
aesthetic. Server-rendered on Cloudflare Workers, with live data from GitHub
and an embedded AI console.
→ [fullstackjam.com](https://fullstackjam.com)

## Stack

- [Astro](https://astro.build) (SSR) + React 19 islands
- Tailwind CSS v4 + [Motion](https://motion.dev) animations + [Lenis](https://lenis.darkroom.engineering) smooth scroll
- Cloudflare Workers + Workers KV (GitHub response cache + daily rate limiting)
- GitHub REST API (profile, language mix, latest commits, AI console tools)
- DeepSeek (`deepseek-flash`, thinking disabled) for `/api/chat`

## Routes & how it works

- **`/`** ([`src/pages/index.astro`](src/pages/index.astro)) — `Hero` · `About` · `Work` (curated case cards in [`src/data/profile.ts`](src/data/profile.ts) with live latest-commit footnotes) · `Contact`.
- **`/resume`** ([`src/pages/resume.astro`](src/pages/resume.astro)) — SRE / Platform résumé driven by [`src/data/resume.ts`](src/data/resume.ts) with downloadable Chinese PDF (`/resume/Jam-Ma-resume-cn.pdf`).
- **`/api/chat`** ([`src/pages/api/chat.ts`](src/pages/api/chat.ts)) — Two-phase DeepSeek streaming endpoint powering the floating `Console` island, with GitHub tools (`list_repos`, `get_commits`, `search_repos` including featured external org repos), same-origin checks, 500-char input limit, 15s upstream timeout, and 20 req/IP/day UTC rate limiting via KV.
- **`/sitemap.xml`** ([`src/pages/sitemap.xml.ts`](src/pages/sitemap.xml.ts)) — Canonical XML sitemap referenced in [`public/robots.txt`](public/robots.txt).
- **Security headers** ([`src/middleware.ts`](src/middleware.ts)) — Applies standard response headers (`HSTS`, `X-Content-Type-Options`, `X-Frame-Options`, `Referrer-Policy`, `Permissions-Policy`, `CSP` framing/base/object guard).

### GitHub data strategy

On each request to `/`, [`src/lib/github.ts`](src/lib/github.ts) resolves GitHub data through three tiers:

1. **KV cache** — Read-through cache over Workers KV ([`src/lib/cache.ts`](src/lib/cache.ts), 15-min TTL, *stale-on-error*).
2. **GitHub REST API** — Profile, non-fork language mix, and latest commit for projects opting into `latestCommit`.
3. **Snapshot fallback** — With no KV binding (e.g. `astro dev`) or on hard failure, [`src/data/github-snapshot.json`](src/data/github-snapshot.json) keeps the site populated.

## Develop

```bash
npm install
npm run dev        # http://localhost:4321 (snapshot fallback — no KV locally)
npm test           # Vitest unit tests
npm run typecheck  # TypeScript check (tsc --noEmit)
npm run preview    # astro build + wrangler dev — full Worker runtime with KV
```

## Deploy

Pushes to `master` deploy automatically via GitHub Actions ([`.github/workflows/deploy.yml`](.github/workflows/deploy.yml)). To deploy manually:

```bash
npm run deploy     # build + wrangler deploy
```

**Secrets**

| Where | Name | Purpose |
| --- | --- | --- |
| GitHub repo secrets | `CLOUDFLARE_API_TOKEN`, `CLOUDFLARE_ACCOUNT_ID`, `DEEPSEEK_API_KEY` | CI deploy & syncing Worker secret |
| Worker secrets | `DEEPSEEK_API_KEY`, `GITHUB_TOKEN` | Chat LLM auth & GitHub API auth (`wrangler secret put`) |

The KV namespace is bound as `GITHUB_CACHE` in [`wrangler.jsonc`](wrangler.jsonc).

## Customize

- [`src/data/profile.ts`](src/data/profile.ts) — `GITHUB_USER`, `OVERRIDES.availableForWork`, `POSITIONING`, `ABOUT`, `PROJECTS`, `SOCIAL_LINKS`
- [`src/data/resume.ts`](src/data/resume.ts) — `RESUME`, `METRICS`, `EXPERIENCE`, `SKILLS`, `EDUCATION`
