# Intelligence core (M2b)

Pure TypeScript in `packages/core/src/{intelligence,scheduler,cluster,kb}`; CLI in
`packages/core/cli/intelligence/` (JSON on stdout, the black-box surface of the tests).

| Thesis module | Code | CLI |
|---|---|---|
| Problem Analyzer | `intelligence/analyzer.ts` (`ProblemAnalyzerImpl`, feature table per P1–P6) | `ams analyze` |
| Complexity Estimator | `intelligence/complexity.ts`, `config.ts` — `C(X)=clamp(w₁Ñ+w₂G̃+w₃H̃+w₄ν̃−w₅R̃)`, C₁=0.35, C₂=0.65, matrix **C** | `ams analyze` |
| Multi-level decomposition L₁–L₅ | `intelligence/decomposition.ts` → subtasks + DAG | `ams decompose` |
| Method selection `F(m)` | `intelligence/methods.ts` | `ams decide` (`methodScores`) |
| ML Predictor (fallback) | `intelligence/predictor.ts` — `HeuristicMLPredictor`, `CalibratedPredictor` | |
| Decision Engine | `intelligence/decision.ts` — StateProcessor, StrategyGenerator, ConstraintChecker χ, StrategyEvaluator `Q`, DecisionSelector, CommandGenerator `Γ`, FeedbackProcessor | `ams decide` |
| RL Controller (fallback) | `intelligence/rl.ts` — `ThresholdRLController` | `ams run --rl threshold` |
| Scheduler / Resource Manager | `scheduler/` — static / dynamic / dynamic-ml, ρⱼ, rebalancing | `ams schedule` |
| Virtual cluster | `cluster/` — discrete-event simulation, P6 scenario generators | `ams scaling` |
| System Monitor, adaptive loop | `intelligence/monitor.ts`, `adaptive.ts` — `runAdaptive(spec, deps)` | `ams run` |
| Knowledge Base | `kb/memory.ts` — in-memory kNN (D1 in M3a) | `ams kb demo` |

Plug-in points for M3: `deps.solvers` (a `SolverRegistry`; `createRegistry({ mode: "real" | "demo" })`, default
`real` = the M2a numerical solvers behind the per-subtask interface, `demo` = the `SyntheticSolver`), `deps.ml` (`MLPredictor`), `deps.rl` (`RLController`), `SchedulerOptions.costModel`
(`CostModel`, SPEC §5.3), `deps.kb` (`KnowledgeBase`; `InMemoryKnowledgeBase` has the sync `query`).

Spec extension: `featureOverrides` (optional partial `TaskFeatures`) replaces derived features; P6 got
`mesh`. Named fixtures: `ams fixtures` (`thesis-dashboard-example`, …).

M2c (FEM / AdaptiveFEM, `solvers/fem/`, `solvers/subtask/fem.ts`): `FEM` and `AdaptiveFEM` are executable for P1–P4 in the
real registry (`executable: true` in the method catalog), so the Decision Engine chooses among FDM, AdaptiveFDM, FEM,
AdaptiveFEM, FDTD and TMM; FVM, BEM and RCWA stay catalog-only with the reason in the catalog text. Their F(m) inputs
(`METHOD_PROFILES`: accuracy, penalty, time, resource, stability, plus the 2D cost `nodeStepMs2d` and error factor
`errorFactor2d`) are read off measured runs — see `docs/DEVIATIONS.md` "M2c". `ams subtask --method FEM|AdaptiveFEM`
runs one subtask (`--params '{"h":…,"tau":…,"mass":"lumped","scheme":"leapfrog"}'`); `ams decide` / `ams decompose` show
the candidates and the per-subdomain method mix (FEM in smooth subdomains, AdaptiveFEM near interfaces at L5);
`ams predict` forecasts them with the heuristic (the ML predictor is trained on FDM/AdaptiveFDM/FDTD only).

M3a (real per-subtask solvers, `solvers/real.ts`, `solvers/subtask/`): with `ctx.subtask` a solver solves only that
subdomain with the subtask's own h/τ, taking Dirichlet interface data from the reference solution (analytic / spectral /
fine-grid / dense-scan; one-way, no halo exchange) and returns `scalars.error` = its share of the global relative L2
error, `area`, `nodes`, `steps`, `nodeSteps`, `memoryMB`, `meshHMin/Max` with `simulated: false` and measured
`wallTimeMs`. `ams run` defaults to `--solver real` (demo = synthetic, needed for P6); `ams subtask <request.json>`
runs one subtask (`{spec, method, params, subtask}` → `ModelResult`), the contract a platform mirrors over HTTP. Loop
tests (`tests/real-solvers.int.test.ts`) use small specs: P1 ε = 0.05 (`uniform {h 0.02, dt 0.002}`), P2 ε = 0.01
(`hMin 0.02`, `uniformSteps [0.02, 0.05]`), P3 ε = 0.05 (`referenceNodes 512`, `coarseNodes 64`, `steps 100`), P4 ε = 1e-3
(`grid 24`), P5 ε = 5e-4 (`samples 101`, `referenceSamples 801`, uniform sampling) — each converges in 2–4 iterations.
