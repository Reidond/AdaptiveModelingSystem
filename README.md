# Adaptive Modeling System (AMS)

Web implementation of the dissertation *"Інтелектуальна система адаптивного чисельного моделювання"*:
multi-level decomposition of computational tasks, integral complexity estimation, hybrid ML + RL
strategy selection, parallel execution and a knowledge base — on Cloudflare.

- What it does: [`docs/SPEC.md`](docs/SPEC.md)
- How it is built and milestones: [`docs/PLAN.md`](docs/PLAN.md)
- Runs API, coordinator, execution, limits (M3a): [`docs/PLATFORM.md`](docs/PLATFORM.md)
- User interface, screens, live runs, polish (M4): [`docs/UI.md`](docs/UI.md)
- Deviations from the thesis: [`docs/DEVIATIONS.md`](docs/DEVIATIONS.md)
- Thesis text: [`docs/thesis/thesis.md`](docs/thesis/thesis.md)

## Quick start

```sh
pnpm install --frozen-lockfile
pnpm --filter @ams/web db:migrate:local   # local D1 schema (cf d1 migrations apply --local)
pnpm dev                                  # cf dev → http://localhost:5173
pnpm --filter @ams/core build && node packages/core/bin/ams.mjs catalog problems
```

### Numerical solvers (M2a)

```sh
node packages/core/bin/ams.mjs solve P3 --variant adaptive --summary      # P1…P5; variants reference|uniform|coarse|adaptive
node packages/core/bin/ams.mjs experiment t4.3                            # t4.1 t4.2 t4.3 t4.4 t4.6 optics (tables, with reportedInThesis)
node packages/core/bin/ams.mjs metrics '{"num":[1,2,3],"ref":[1,2,4]}'    # SPEC §3.9 metrics
pnpm --filter @ams/core golden                                            # regenerate packages/core/golden/ (Python parity data)
```

### Platform (M3a)

```sh
curl -s localhost:5173/api/analyze -H 'content-type: application/json' -d '{"problem":"P3"}'
curl -s localhost:5173/api/runs -H 'content-type: application/json' -d '{"spec":{"problem":"P1"},"options":{"execution":"edge"}}'
# → { "id": … }; then GET /api/runs/:id, /iterations, /result, and a WebSocket on /api/runs/:id/ws
# UI debug page (browser-pool runs): http://localhost:5173/debug/run
```

Checks before a PR: `pnpm check && pnpm typecheck && pnpm build && pnpm test:int && pnpm e2e`.
Details and layout: [`docs/PLAN.md`](docs/PLAN.md).
