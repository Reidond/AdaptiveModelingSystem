# AMS — rules for agents

Read first: `docs/SPEC.md` (what to build), `docs/PLAN.md` (stack, layout, milestones).
The thesis text is `docs/thesis/thesis.md` (Ukrainian) — consult it for details, but `docs/SPEC.md`
wins where they differ.

## Execution: Boat sandboxes ONLY (owner's hard rule)
Nothing runs on the owner's Mac. Locally you may only edit files and run `git`, `gh` and `boat`. Every other
command — pnpm/npm/npx (including `pnpm install` for the lockfile), node, tsc, biome, vitest, playwright,
`cf`/wrangler, esbuild, dev servers, the `ams` CLI, training or benchmark scripts — runs in your Boat sandbox:
`boat push <id> . --to /home/user/ams`, then `boat exec <id> --cwd /home/user/ams --timeout 0 "…"` (or `boat ssh`).
Bring generated files back (e.g. `pnpm-lock.yaml`) with `boat scp`. No exceptions, not even "quick" checks.

## Conventions
- pnpm workspaces; Node ≥ 22. TypeScript `strict`, no `any` without a comment explaining why.
- Biome for lint + format (`pnpm check`). `pnpm typecheck`.
- Cloudflare tooling is the new `cf` CLI (pinned devDependency) with a typed `cloudflare.config.ts`
  and `@cloudflare/vite-plugin` — not wrangler config files. Discover commands with
  `cf cli search "<task>"` and docs with `cf docs search "<question>"`.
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
  user-facing strings in components. Ukrainian text follows `docs/GLOSSARY.md` (terms and style).

## Testing — black-box integration tests ONLY
- **Unit tests are not allowed.** No test may import internal modules/functions to call them
  directly. Tests treat the system as a black box and exercise only public surfaces:
  - the HTTP API of the running Worker (local `cf dev` or a deployed URL),
  - the `ams` CLI of `packages/core` (spawned as a process; assert on its JSON output),
  - the UI in a real browser (Playwright).
- Numerical correctness is checked the same way: run a problem through the CLI/API and compare the
  output with analytic or reference solutions within tolerances.
- Test runner: Vitest (`pnpm test:int`, against processes/servers it starts) and Playwright
  (`pnpm e2e`). Both accept a base URL (`E2E_BASE_URL`) to run against the deployed URL.

## Workflow (sub-sessions)
- Work only on your assigned branch; open one PR against the base you were given. PR title starts
  with the milestone tag, e.g. `[M2a] Numerical solvers P1–P5`.
- Before saying you are done: `pnpm install --frozen-lockfile && pnpm check && pnpm typecheck &&
  pnpm build && pnpm test:int && pnpm e2e` all pass, and you have exercised the feature by hand (run the CLI /
  start `pnpm dev` and hit the endpoints or pages). Paste the commands and key output into the PR
  description under "How I tested".
- Never deploy to Cloudflare, never merge PRs, never force-push `main`.
- Never commit secrets, `.dev.vars`, screenshots, or large generated data (> 1 MB) — generated
  datasets go to R2 / are reproducible via scripts. Model weight JSON for small models is fine.
- Small, reviewable commits with clear messages.
