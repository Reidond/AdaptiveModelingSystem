# Adaptive Modeling System (AMS)

**Production: <https://ams.sands.red>** — health: [`/api/health`](https://ams.sands.red/api/health) ·
user guide: [`docs/USER_GUIDE.md`](docs/USER_GUIDE.md) (Українська / English)

Web implementation of the dissertation *"Інтелектуальна система адаптивного чисельного моделювання"* (an
intelligent adaptive numerical modeling system), running entirely on Cloudflare.

## What it does

You describe a numerical task (one of the problems P1–P6: 1D diffusion, adaptive-mesh diffusion, heat in a
heterogeneous medium, 2D waves, multilayer optics, parallel-performance scenarios) and your priorities (error, time,
resources). The system then closes the loop of the thesis:

1. **Problem Analyzer** extracts the features **X** of the task; **Complexity Estimator** computes the integral
   complexity **C(X)** and the tier (base / adaptive / intelligent);
2. **Decision Engine** (with the **ML Predictor** and the **RL Controller**) chooses the strategy **S** (method,
   mesh, time step, decomposition) from a catalogue of candidates, with the reasons for rejecting the others;
3. **Scheduler** distributes the sub-domains over the resources — on Cloudflare Workers ("edge") or in the browser's
   Web Workers — and **Execution Engine** / **Resource Manager** run them with real numerical solvers;
4. **Result Aggregator** and **System Monitor** compare the observed error/time with the forecast; when the
   efficiency leaves the admissible region the strategy is corrected (E → S′) or a local correction is applied
   (E → U′), up to the iteration limit;
5. every run is stored in the **Knowledge Base** (k-NN over past tasks) and can be retrained into the models.

The UI (Ukrainian by default, English secondary; light/dark) shows all of this live: dashboard, new task with a
live preview of the decision, run page with decomposition/monitoring/history, the thesis experiments, the knowledge
base and the ML/RL registry. Numbers on screen are computed by the system; thesis values appear only in labelled
"reported in thesis" cells, and simulated numbers (demo solver, virtual cluster) are always badged as simulated.

## Documentation

- What it does, in detail: [`docs/SPEC.md`](docs/SPEC.md) · how it is built and the milestones: [`docs/PLAN.md`](docs/PLAN.md)
- User guide: [`docs/USER_GUIDE.md`](docs/USER_GUIDE.md)
- Runs API, coordinator, execution, limits: [`docs/PLATFORM.md`](docs/PLATFORM.md) · production, WAF challenge, secret rotation: [`docs/PRODUCTION.md`](docs/PRODUCTION.md)
- Intelligence modules: [`docs/INTELLIGENCE.md`](docs/INTELLIGENCE.md) · ML/RL and the production training results: [`docs/ML.md`](docs/ML.md)
- User interface, security headers, bundle budgets: [`docs/UI.md`](docs/UI.md)
- Deviations from the thesis: [`docs/DEVIATIONS.md`](docs/DEVIATIONS.md) · thesis text: [`docs/thesis/thesis.md`](docs/thesis/thesis.md)

## Repository

| Path | What |
|---|---|
| `packages/core` | `@ams/core`: pure TypeScript (no DOM, no Node built-ins, no Cloudflare APIs) — domain types, solvers P1–P5, intelligence modules, ML/RL (MLP, PPO), the `ams` CLI |
| `apps/web` | React 19 + Vite + Tailwind SPA and the Hono Worker (D1, R2, Durable Object `RunCoordinator`, `SubtaskRunner` fan-out, training Workflow); `cloudflare.config.ts` is the typed `cf` configuration |
| `tests` | Vitest black-box integration tests (spawn the `ams` CLI, call the HTTP API) |
| `e2e` | Playwright black-box UI tests (functional, accessibility, security headers, bundle budgets, production smoke) |

## Run locally

Node ≥ 22 and pnpm 10.

```sh
pnpm install --frozen-lockfile
pnpm --filter @ams/web db:migrate:local   # local D1 schema (cf d1 migrations apply --local)
pnpm dev                                  # cf dev → http://localhost:5173 (Worker + SPA, local D1/R2/Durable Objects)
```

```sh
pnpm build                                # core CLI bundle, then `cf build` (client + Worker)
pnpm check && pnpm typecheck              # Biome, tsc
pnpm test:int                             # integration tests (start their own `cf dev`; or E2E_BASE_URL=… for a running server)
pnpm e2e                                  # Playwright (starts its own `cf dev`)
pnpm deploy:dry-run                       # `cf deploy --dry-run`, no credentials
```

Secrets for the admin endpoints (retraining) go to `apps/web/.dev.vars` locally (`ADMIN_TOKEN=…`, git-ignored) and
are set at deploy time in production; see [`docs/ML.md`](docs/ML.md). Only the coordinator deploys.

## Test against production

`pnpm e2e` accepts `E2E_BASE_URL` (the same variable the integration tests use):

```sh
E2E_BASE_URL=https://ams.sands.red pnpm e2e:smoke   # the light smoke suite (≈ 1–2 min)
E2E_BASE_URL=https://ams.sands.red pnpm e2e         # everything that is safe on production
```

| Spec | Against a non-local URL |
|---|---|
| `smoke` | runs: `/api/health`; every page renders in Ukrainian and English without console errors; **one real P1 run** (from the form) and **one demo run** (dashboard button) to completion; the experiments list; the ML/RL registry |
| `a11y` | runs (read-only): axe (WCAG 2.0/2.1 A + AA, no serious/critical violations) on every main page, both languages and colour schemes, and the run tabs; keyboard-only journeys through the navigation, the New-task form and the run tabs |
| `security` | runs (read-only): security headers on the SPA and the API; no CSP violation or console error on any page |
| `perf` | runs (read-only): first-load bundle budgets (cold cache; the chart library is lazy) |
| every other spec (functional journeys, experiments, knowledge base, ML/RL retrain dialog, debug page, regressions) | **skips itself**: they seed data, start many runs, compute experiments or use development hooks |

Production sits behind a Cloudflare WAF Managed Challenge: the suite passes it with `AMS_WAF_BYPASS` (set in the deploy
environment; every request then carries `x-ams-bypass`, never logged) — see [`docs/PRODUCTION.md`](docs/PRODUCTION.md).
Production is rate limited (`RL_COMPUTE` 60/min, `RL_HEAVY` 12/min and `RL_LIVE` 120/min — the knowledge base's
polling probe — per client IP, at most 2 active runs per client): the smoke suite starts exactly two small runs one after the other, never starts training and never
recomputes an experiment; against a non-local URL Playwright uses 2 workers. `security` and `perf` assert what
this repository ships, so they pass on production once the build with those changes is deployed.
A local URL (`localhost`, `127.0.0.1`) always runs everything; for a throw-away server reached through a tunnel (for
instance a Boat sandbox) set `AMS_E2E_FULL=1` to run the heavy specs too.

## Command-line tools

```sh
pnpm --filter @ams/core build
node packages/core/bin/ams.mjs catalog problems
node packages/core/bin/ams.mjs solve P3 --variant adaptive --summary      # P1…P5; variants reference|uniform|coarse|adaptive
node packages/core/bin/ams.mjs experiment t4.3                            # t4.1 t4.2 t4.3 t4.4 t4.6 optics (tables, with reportedInThesis)
node packages/core/bin/ams.mjs metrics '{"num":[1,2,3],"ref":[1,2,4]}'    # SPEC §3.9 metrics
pnpm --filter @ams/core golden                                            # regenerate packages/core/golden/ (Python parity data)
```

```sh
curl -s localhost:5173/api/analyze -H 'content-type: application/json' -d '{"problem":"P3"}'
curl -s localhost:5173/api/runs -H 'content-type: application/json' -d '{"spec":{"problem":"P1"},"options":{"execution":"edge"}}'
# → { "id": … }; then GET /api/runs/:id, /iterations, /result, and a WebSocket on /api/runs/:id/ws
# UI debug page (browser-pool runs): http://localhost:5173/debug/run
```

## Before a pull request

```sh
pnpm install --frozen-lockfile && pnpm check && pnpm typecheck && pnpm build && pnpm test:int && pnpm e2e
```

Rules for contributors and agents (black-box tests only, module and symbol names from the thesis, UI strings through
the i18n dictionary) are in [`CLAUDE.md`](CLAUDE.md).
