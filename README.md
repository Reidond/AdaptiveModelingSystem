# Adaptive Modeling System (AMS)

Web implementation of the dissertation *"Інтелектуальна система адаптивного чисельного моделювання"*:
multi-level decomposition of computational tasks, integral complexity estimation, hybrid ML + RL
strategy selection, parallel execution and a knowledge base — on Cloudflare.

- What it does: [`docs/SPEC.md`](docs/SPEC.md)
- How it is built and milestones: [`docs/PLAN.md`](docs/PLAN.md)
- Deviations from the thesis: [`docs/DEVIATIONS.md`](docs/DEVIATIONS.md)
- Thesis text: [`docs/thesis/thesis.md`](docs/thesis/thesis.md)

## Quick start

```sh
pnpm install --frozen-lockfile
pnpm --filter @ams/web db:migrate:local   # local D1 schema (cf d1 migrations apply --local)
pnpm dev                                  # cf dev → http://localhost:5173
pnpm --filter @ams/core build && node packages/core/bin/ams.mjs catalog problems
```

Checks before a PR: `pnpm check && pnpm typecheck && pnpm build && pnpm test:int && pnpm e2e`.
Details and layout: [`docs/PLAN.md`](docs/PLAN.md).
