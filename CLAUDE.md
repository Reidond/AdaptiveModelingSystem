# AMS — rules for agents

Read first: `docs/SPEC.md` (what to build), `docs/PLAN.md` (stack, layout, milestones).
The thesis text is `docs/thesis/thesis.md` (Ukrainian) — consult it for details, but `docs/SPEC.md`
wins where they differ.

## Conventions
- pnpm workspaces; Node ≥ 22. TypeScript `strict`, no `any` without a comment explaining why.
- Biome for lint + format (`pnpm check`). Vitest for tests (`pnpm test`). `pnpm typecheck`.
- `packages/core` is pure TS: no DOM, no Node built-ins, no Cloudflare APIs. It must run in a
  Worker, a browser Web Worker and Node.
- Keep the module names from the thesis (Problem Analyzer, Complexity Estimator, ML Predictor,
  Decision Engine, RL Controller, Scheduler, Execution Engine, Resource Manager, Result
  Aggregator, System Monitor, Knowledge Base) and symbol names from `docs/SPEC.md` §2 in types
  and docs comments.
- Numbers shown to users are computed, never copied from the thesis (see SPEC §9). Thesis values
  may appear only as a labelled "reported in thesis" reference.
- Deviations from the thesis go to `docs/DEVIATIONS.md` (one bullet each, with reason).
- UI strings: Ukrainian default, English secondary, via the i18n dictionary — no hardcoded
  user-facing strings in components.

## Workflow (sub-sessions)
- Work only on your assigned branch; open one PR against the base you were given. PR title starts
  with the milestone tag, e.g. `[M2a] Numerical solvers P1–P5`.
- Before saying you are done: `pnpm install --frozen-lockfile && pnpm check && pnpm typecheck &&
  pnpm test && pnpm build` all pass, and you have exercised the feature by hand (run the CLI /
  start `pnpm dev` and hit the endpoints or pages). Paste the commands and key output into the PR
  description under "How I tested".
- Never deploy to Cloudflare, never merge PRs, never force-push `main`.
- Never commit secrets, `.dev.vars`, screenshots, or large generated data (> 1 MB) — generated
  datasets go to R2 / are reproducible via scripts. Model weight JSON for small models is fine.
- Small, reviewable commits with clear messages.
