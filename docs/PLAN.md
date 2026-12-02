# PLAN — milestones, stack, coordination

## Stack

| Concern | Choice | Why |
|---|---|---|
| Language | TypeScript (strict) everywhere — runtime **and** ML/RL training; no Python | one numerical core runs in Worker, browser and Node; owner: all on Cloudflare |
| Monorepo | pnpm workspaces | |
| Lint/format | Biome | single fast tool |
| Tests | **black-box integration only** (no unit tests): Vitest driving the CLI/HTTP API of running processes, Playwright for UI | user requirement |
| Web | React 19 + Vite 8 + Tailwind v4 + TanStack Query + React Router; ECharts for charts (M4) | heatmaps, line/bar, field maps |
| Server | Cloudflare Worker (Hono + Zod), built with `@cloudflare/vite-plugin` 2.0 RC (one Worker serves SPA assets + `/api/*`; since M5 the Worker runs first for every request — it handles `/api/*` and passes the rest to the `ASSETS` binding — so both get the security headers) | |
| Storage | D1 (Drizzle ORM + SQL migrations), R2 | thesis used SQLite |
| Run coordination | Durable Object per run (state machine + WebSocket progress); edge fan-out for parallel subtasks | |
| Browser compute | Web Worker pool (Comlink or plain messages) | real CPU threads on the client |
| ML/RL training | **on Cloudflare**: hand-written TS trainer in `@ams/core` (MLP + backprop + Adam, PPO actor-critic with GAE), run as a Cloudflare Workflow with rollouts fanned out to parallel Worker invocations; datasets from real solver runs + knowledge base; weights in R2, registry in D1 `models` | owner decision: all Cloudflare |
| ML inference | hand-written TS MLP forward pass from JSON weights | sub-ms, no Workers AI needed |
| CI | GitHub Actions (`ubuntu-latest`): install, biome, typecheck, build, integration tests, e2e | |
| Cloudflare tooling | new `cf` CLI (`1.0.0-rc.7`, pinned) + typed `apps/web/cloudflare.config.ts` + `@cloudflare/vite-plugin` (`2.0.0-rc.8`, pinned); single environment (production only); no wrangler files | user preference |
| Deploy | `cf deploy` by the coordinator to the one Worker `ams`, served only on the custom domain `https://ams.sands.red` (workers.dev and preview URLs off) (D1 `ams-production`, R2 `ams-production`) | only production is needed; the zone adds a WAF Managed Challenge with a header bypass for automation ([`PRODUCTION.md`](PRODUCTION.md)) |

## Repository layout (as built in M1)

```
apps/web/            React SPA + Worker
  cloudflare.config.ts   typed Cloudflare config (Worker `ams`, D1, R2, DO, SPA assets)
  src/                   client (React, i18n dictionary, pages)
  worker/                server (Hono routes, RunCoordinator DO, db/schema.ts — Drizzle)
  shared/                wire types shared by client and Worker
  migrations/            SQL migrations (drizzle-kit generate → cf d1 migrations apply)
packages/core/       @ams/core: domain types + Zod schemas, module interfaces, catalogs (src/);
                     `ams` CLI (cli/, bundled with esbuild to dist/, launched by bin/ams.mjs).
                     Later: solvers, intelligence, ML/RL inference, virtual cluster
tests/               Vitest black-box integration tests (spawn `ams`, call the HTTP API)
e2e/                 Playwright tests (local `cf dev` by default; any URL via E2E_BASE_URL)
docs/                SPEC.md, PLAN.md, DEVIATIONS.md, thesis/
```

## Local workflow (M1)

| Task | Command |
|---|---|
| Install | `pnpm install --frozen-lockfile` |
| Lint / format | `pnpm check` (fix: `pnpm check:fix`) |
| Typecheck | `pnpm typecheck` (runs `cf workers types` first) |
| Build | `pnpm build` (core CLI bundle, then `cf build`) |
| Dev server | `pnpm --filter @ams/web db:migrate:local && pnpm dev` (local D1/R2/DO state in `apps/web/.cloudflare/state`) |
| Integration tests | `pnpm test:int` (starts its own `cf dev` unless `E2E_BASE_URL` is set) |
| E2E | `pnpm e2e` (same; `E2E_BASE_URL=https://… pnpm e2e` targets a deployed URL) |
| Deploy check | `pnpm deploy:dry-run` (`cf deploy --dry-run`, no credentials) |
| Remote migrations (coordinator) | `pnpm --filter @ams/web db:migrate:remote` |
| New migration | edit `apps/web/worker/db/schema.ts`, then `pnpm --filter @ams/web db:generate` |

`GET /api/health` is the liveness contract: it exercises D1 (`SELECT 1` + migrated-tables check),
R2 (put + head) and the Durable Object (RPC ping against SQLite storage) and reports each as
`ok` or the error. The SPA's header status popover renders the same data.

## Milestones

Each milestone ends with a check by the user. Every sub-session works on its own branch, opens
its own PR, and is reviewed + manually tested by the coordinator before merge.

| # | Scope | Branch(es) | Depends on | Check deliverable |
|---|---|---|---|---|
| M0 | Spec, plan, thesis text, agent rules | `claude/dissertation-cloudflare-program-*` | — | this PR |
| M1 | Foundation: monorepo, CI, core domain types/interfaces, Worker+SPA shell, D1/R2 schema, first deploy | `m1/foundation` | M0 | production URL with shell + `/api/health` |
| M2a | Numerical solvers P1–P5 + metrics + CLI + golden outputs | `m2/solvers` | M1 | test report, CLI outputs |
| M2b | Intelligence: analyzer, complexity, decomposition, method selection, decision engine, scheduler (static/dynamic), monitor/feedback loop, KB kNN, virtual cluster | `m2/intelligence` | M1 | test report, scenario traces |
| M3a | Platform: API, D1 KB persistence, R2, run DO + WebSocket, edge fan-out, browser worker pool, end-to-end adaptive loop | `m3/platform` | M2a, M2b | URL: create + run tasks via API |
| M3b | ML/RL on Cloudflare: TS trainer (MLP/Adam, PPO), datasets from solvers + KB, training Workflow, model registry (D1/R2), TS inference, retrain from KB | `m3/ml` | M2a (+ M2b interfaces) | training report + model cards |
| M4 | UI (UI SDK `@ui-sdk/react` headless primitives + Tailwind + ECharts; polish pass with the `/better-ui` and `/emil-design-eng` skills): dashboard, decomposition, monitoring, history, new task, experiments, KB, ML/RL pages, uk/en | `m4/ui` (stacked on M3a) | M3a, M3b | URL, full UI |
| M5 | Hardening: Playwright e2e vs the deployed URL, perf, a11y, docs, final deploy | `m5/release` | M4 | **production URL** |

M2a ∥ M2b and M3a ∥ M3b run in parallel. Dependent chains are managed as `gh stack` stacks;
parallel siblings branch from `main`.

## Coordination protocol

- Sub-sessions are linked Claude Code sessions on the owner's Mac (Sonnet 5.5, reasoning `xhigh`), each
  in its own git worktree + branch, running heavy commands (builds, tests, dev servers) in its own Boat
  sandbox. Each commits, pushes, opens a PR against its base, and reports. The coordinator (this session) reviews, tests manually, requests fixes, merges,
  deploys to production after each milestone is merged.
- Sub-sessions never deploy to Cloudflare and never merge.
- ML/RL training runs on Cloudflare (training Workflow); the coordinator triggers the full training run in
  production after deploy. Sub-sessions ship code + a small local smoke run via the CLI.

## ML training cost estimate (on Cloudflare)

Models are tiny (MLPs < 1M params). Cost is dominated by *running solvers* to make data and RL
episodes — CPU work, which Workers bill as CPU time.

| Item | Estimate |
|---|---|
| Predictor dataset | 10k–50k solver runs (ms–s each), fanned out over Worker invocations |
| MLP predictor + depth sweep (fig 4.5) | minutes of CPU |
| PPO Δx agent | 1–5 M env steps → ≈1–5 CPU-hours total, parallel rollouts across invocations |
| Scheduler cost model | minutes of CPU |
| Workers CPU billing | Standard plan includes ~30 M CPU-ms/month (~8 CPU-hours), then ~$0.02 per extra million CPU-ms (verify current pricing) → a full training run ≈ $0–$0.10 |
| Storage | weights/curves in R2 + D1: negligible |
| Inference | in-Worker / in-browser TS forward pass, no Workers AI charges |

**Measured in M3b** (see `docs/ML.md`): the whole `full` training (all four model kinds) is ≈ 23 CPU-minutes ≈ 1.4 M CPU-ms — far below the 1–5 CPU-hour estimate above, because the models and the P3 environment are small — i.e. ≈ $0–$0.03.
