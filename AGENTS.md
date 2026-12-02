# AGENTS.md

Personal portfolio and resume site (`https://fullstackjam.com`), built with Astro 7, React 19, Tailwind CSS v4, TypeScript, and Cloudflare Workers (`@astrojs/cloudflare` + KV `GITHUB_CACHE`). See [README.md](README.md) for product overview.

## Commands

Requires Node.js 24 (`npm` with `package-lock.json`).

```bash
npm ci                                  # Install dependencies
npm run dev                             # Local dev (http://localhost:4321, uses snapshot fallback)
npm run typecheck                       # astro sync && tsc --noEmit
npm test                                # Run all Vitest tests
npx vitest run test/chat-agent.test.ts  # Run a single test file
npm run build                           # Production Astro + Worker build
npm run preview                         # astro build && astro preview (Worker runtime with KV)
npm run cf-typegen                      # Regenerate worker-configuration.d.ts via wrangler types
```

## Layout

| Path | Purpose |
| --- | --- |
| `src/pages/` | Routes (`index.astro`, `resume.astro`, `sitemap.xml.ts`) and API (`api/chat.ts`) |
| `src/components/` | Astro/React UI components and page `sections/` |
| `src/data/` | `profile.ts`, `resume.ts`, and `github-snapshot.json` fallback data |
| `src/lib/` | KV SWR `cache.ts`, `github.ts`, `github-tools.ts`, `chat-agent.ts`, `chat-guard.ts`, `chat-prompt.ts`, `security-headers.ts` |
| `src/middleware.ts` | Global middleware and security headers |
| `public/` | Static assets (`robots.txt`, `og.png`, `resume/Jam-Ma-resume-cn.pdf`) |
| `test/` | Vitest unit tests mirroring `src/lib/` and site metadata |

## Conventions & invariants

- **Generated types**: Never hand-edit `worker-configuration.d.ts`; update `wrangler.jsonc` and run `npm run cf-typegen`.
- **Caching & fallback**: Preserve the KV SWR cache (`GITHUB_CACHE`) and `src/data/github-snapshot.json` fallback so local `astro dev` and GitHub API failures degrade cleanly.
- **Chat safety**: Preserve prompt guardrails, tool-call handling (no raw DSML leakage), and global rate limiting in `src/lib/chat-guard.ts` and `src/pages/api/chat.ts`.
- **Language**: Write code, comments, and commits in English; keep `src/data/` copy aligned with each page's language.

## CI/CD & boundaries

- Every push to `master` runs `.github/workflows/deploy.yml` (`typecheck` -> `test` -> `build`) and **automatically deploys** to Cloudflare Workers (`fullstackjam.com`).
- **Ask first**: Pushing directly to `master`, running `npm run deploy`, or syncing/updating Worker secrets (`DEEPSEEK_API_KEY`, `GITHUB_TOKEN`).
- **Never**: Commit `.dev.vars` or real API keys; weaken security headers or bypass `chat-guard.ts`.

## Verification

Match CI before committing:

```bash
npm run typecheck
npm test
npm run build
```
