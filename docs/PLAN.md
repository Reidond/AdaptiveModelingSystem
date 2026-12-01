# PLAN — milestones, stack, coordination

## Stack

| Concern | Choice | Why |
|---|---|---|
| Language | TypeScript (strict) everywhere at runtime; Python only offline for training | one numerical core runs in Worker, browser and Node |
| Monorepo | pnpm workspaces | |
| Lint/format | Biome | single fast tool |
| Tests | **black-box integration only** (no unit tests): Vitest driving the CLI/HTTP API of running processes, Playwright for UI | user requirement |
| Web | React 19 + Vite + Tailwind v4 + TanStack Query; ECharts for charts | heatmaps, line/bar, field maps |
| Server | Cloudflare Worker (Hono + Zod), built with `@cloudflare/vite-plugin` (one Worker serves SPA assets + `/api`) | |
| Storage | D1 (Drizzle ORM + SQL migrations), R2 | thesis used SQLite |
| Run coordination | Durable Object per run (state machine + WebSocket progress); edge fan-out for parallel subtasks | |
| Browser compute | Web Worker pool (Comlink or plain messages) | real CPU threads on the client |
| ML/RL training | Python 3.12 + uv + PyTorch (+ gymnasium); PPO; export weights to JSON | |
| ML inference | hand-written TS MLP forward pass from JSON weights | sub-ms, no Workers AI needed |
| CI | GitHub Actions (`ubuntu-latest`): install, biome, typecheck, build, integration tests, e2e | |
| Cloudflare tooling | new `cf` CLI (1.0 RC, pinned) + typed `cloudflare.config.ts` + `@cloudflare/vite-plugin` 2.x; single environment (production only) | user preference |
| Deploy | `cf deploy` by the coordinator to the one Worker `ams` → `https://ams.andrii-shafar.workers.dev` (D1 `ams-production`, R2 `ams-production`) | only production is needed |

## Repository layout

```
apps/web/            React SPA + Worker (src/ client, worker/ server, migrations/)
packages/core/       domain types, solvers, intelligence (analyzer, complexity, decision, scheduler,
                     monitor, KB interface), ML/RL inference, virtual cluster; CLI for runs/datasets
ml/                  Python training (dataset → MLP predictor, PPO agent, scheduler cost model)
e2e/                 Playwright tests (local + deployed URL)
docs/                SPEC.md, PLAN.md, DEVIATIONS.md, thesis/
```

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
| M3b | ML/RL: dataset generation, MLP predictor, PPO Δx agent, scheduler cost model, TS inference, exported weights | `m3/ml` | M2a (+ M2b interfaces) | training report + model cards |
| M4 | UI: dashboard, decomposition, monitoring, history, new task, experiments, KB, ML/RL pages, uk/en | `m4/ui` (stacked on M3a) | M3a, M3b | URL, full UI |
| M5 | Hardening: Playwright e2e vs the deployed URL, perf, a11y, docs, final deploy | `m5/release` | M4 | **production URL** |

M2a ∥ M2b and M3a ∥ M3b run in parallel. Dependent chains are managed as `gh stack` stacks;
parallel siblings branch from `main`.

## Coordination protocol

- Sub-sessions are Claude Code (Sonnet 5.5, reasoning `xhigh`) running inside Boat sandboxes
  (`boat prompt`). Each clones the repo, creates its branch, commits, pushes, opens a PR against its
  base, and reports. The coordinator (this session) reviews, tests manually, requests fixes, merges,
  deploys to production after each milestone is merged.
- Sub-sessions never deploy to Cloudflare and never merge.
- ML training heavy runs happen on `silverblue` (Ryzen 9 5900X 24 threads, 62 GB, RX 9070 XT with
  `/dev/kfd`) via the coordinator; sub-sessions ship code + a short CPU smoke run.

## ML training cost estimate

Models are tiny (MLPs < 1M params). Cost is dominated by *running solvers* to make data and RL
episodes, which is CPU work.

| Item | Estimate |
|---|---|
| Predictor dataset | 10k–50k solver runs (1D/2D/TMM, ms–s each) → 10–60 min on 24 threads |
| MLP predictor + depth sweep (fig 4.5) | minutes (CPU or GPU) |
| PPO Δx agent | 1–5 M env steps, env-bound → 1–4 h on 24 threads; GPU adds little |
| Scheduler cost model | minutes |
| **silverblue** | $0 marginal (≈1–2 kWh electricity) — recommended |
| Boat VM fallback (CPU) | VM-hour price from `boat limits` × multiplier (large = 2×); a few hours ≈ under $1 |
| Rented cloud GPU | unnecessary for these sizes |
| Cloudflare inference | in-Worker TS forward pass, no Workers AI charges |
