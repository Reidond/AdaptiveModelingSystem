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

Plug-in points for M3: `deps.solvers` (a `SolverRegistry`; the `SyntheticSolver` registers exactly like
a real solver), `deps.ml` (`MLPredictor`), `deps.rl` (`RLController`), `SchedulerOptions.costModel`
(`CostModel`, SPEC §5.3), `deps.kb` (`KnowledgeBase`; `InMemoryKnowledgeBase` has the sync `query`).

Spec extension: `featureOverrides` (optional partial `TaskFeatures`) replaces derived features; P6 got
`mesh`. Named fixtures: `ams fixtures` (`thesis-dashboard-example`, …).
