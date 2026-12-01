# ML / RL on Cloudflare (M3b)

Everything is TypeScript: the MLP/Adam and PPO trainers (`packages/core/src/ml`), the data generation
(real solver runs), the training Workflow, the registry and the inference wrappers. No Python, no
Workers AI.

## Components

| What | Where |
|---|---|
| MLP (forward/backward), Adam, MSE/Huber, early stopping, chunked trainer | `packages/core/src/ml/mlp.ts`, `mlp-trainer.ts` |
| PPO actor-critic, GAE, rollouts in the production P3 solver, BC warm start | `ppo.ts`, `ppo-env.ts`, `policy.ts` |
| Datasets (predictor / scheduler / knowledge base → samples) | `datasets.ts`, `dataset.ts` |
| Model file `ams-model` v1 (float32 base64, preprocessing inside) | `model.ts` |
| Inference: `MLPredictorModel`, `PPOPolicyController`, `MLCostModel` | `predictor.ts`, `policy.ts`, `cost.ts` |
| Bundled smoke models (< 100 KB each) | `packages/core/src/ml/bundled/*.json` |
| CLI | `ams train`, `ams predict`, `ams experiment t4.3 --controller rl`, `ams experiment depth-sweep`, `ams scaling … --cost-model` |
| Training Workflow, registry, API | `apps/web/worker/training/*`, `apps/web/worker/routes/models.ts` |

## Models in the run path (M3a ↔ M3b)

`RunCoordinator` calls `runModels(env, …)` (`worker/training/run-models.ts`) when a run starts and wires the result into `runAdaptive`:

| Learned model | Where it plugs in | Default |
|---|---|---|
| ML Predictor (`MLPredictorModel`) | `runAdaptive({ ml })` → Decision Engine forecasts (FDM/AdaptiveFDM; other methods fall back to the heuristic) | active R2 version, else the bundled smoke model, else the heuristic |
| scheduler cost model (`MLCostModel`) | `runAdaptive({ costModel })` → `dynamic-ml` scheduling / U′ corrections | same chain |
| PPO policy (`PPOPolicyController`) | the P3 adaptive Δx controller of the edge subtasks (`SolveContext.dxController`, shipped to `SubtaskRunner` as model JSON) | **heuristic**; the policy is used only if a policy version is *explicitly active in the registry* (not the bundled one), the problem is P3, execution is `edge` and the solver is `real` |

* The chosen versions are stored in the coordinator's SQLite, so a resumed run (after an eviction) reloads exactly the same versions.
* Provenance: every iteration row (`GET /api/runs/:id/iterations`, field `models`) and the KB record (`result.models`) carry `predictor`, `costModel`, `controller` as `kind@version` or `heuristic`.
* **Policy guard.** The shipped policies are trained on 256 base cells / 3 levels. On a very different base mesh (e.g. a 32-cell sub-domain base) the unguarded policy under-refines (measured error 0.78 vs 0.027 for the heuristic), so `PPOPolicyController` hands states outside 0.5×–2× of the trained base-cell count (or a different level count) to the heuristic (`outOfRangeCalls` counts them).
* CLI equivalents: `ams run <spec> --predictor|--cost-model|--policy <file|bundled>` (rows carry `models`), `ams subtask <req> --policy <file|bundled>`.
* KB retraining: `POST /api/models/train {"model":"predictor","source":"kb"|"both"}` reads D1 `kb_records` (the records the runs wrote); K is normalised to the predictor's conventions (step-specific N, sequential time), see DEVIATIONS.md.

```ts
// Elsewhere in the Worker (e.g. a new endpoint): the active models, with fallbacks and warnings.
import { loadActiveModels } from "./training/active-models.ts";
const { predictor, policy, costModel } = await loadActiveModels(env);
```
Every wrapper degrades to the heuristic and exposes `.warning` instead of throwing.

## API

| Method | Path | Auth |
|---|---|---|
| `POST` | `/api/models/train` `{model: predictor\|ppo\|cost\|depth-sweep\|all, profile: smoke\|full, seed, source: synthetic\|kb\|both, activate}` → 202 `{runId}` | `Authorization: Bearer $ADMIN_TOKEN` |
| `GET` | `/api/training/:runId` Workflow status + progress (curves while running) | public |
| `GET` | `/api/models`, `/api/models/active`, `/api/models/:id` | public |
| `POST` | `/api/models/:id/activate` | admin |
| `POST` | `/api/models/predict` `{spec, strategy}` — forecast with the active predictor | public |

Registry: D1 `models` (id, kind, version, status, metrics, curves summary, active flag, training run) +
R2 `models/{kind}/{version}.json`; run scratch data in R2 `training/{runId}/…`.

## Running the full training in production (coordinator)

1. Apply migrations (adds `models.status/curves/training_run_id`): `pnpm --filter @ams/web db:migrate:remote`.
2. Create the secret once and deploy:
   ```bash
   openssl rand -hex 24 > admin-token.txt            # keep it out of git
   echo "{\"ADMIN_TOKEN\": \"$(cat admin-token.txt)\"}" > secrets.json
   cf deploy --secrets-file secrets.json && rm secrets.json
   ```
3. Smoke check, then the full run (all four kinds; ≈ 23 CPU-minutes, see "Cost" below; a few tens of minutes of Workflow wall time):
   ```bash
   T=$(cat admin-token.txt); U=https://ams.andrii-shafar.workers.dev
   curl -s -X POST $U/api/models/train -H "authorization: Bearer $T" -H 'content-type: application/json' \
     -d '{"model":"all","profile":"full","seed":1,"source":"synthetic","activate":false}'
   curl -s $U/api/training/<runId>            # poll: status, progress.stage, curves
   ```
4. Inspect `GET /api/models` / `/api/models/:id` (metrics, curves, depth sweep), then activate each version you accept:
   `curl -X POST $U/api/models/<id>/activate -H "authorization: Bearer $T"`.
   (`activate: true` — the default — activates automatically; the Worker then serves the new versions
   within a few seconds, no deploy needed.) Retrain from the knowledge base with `"source":"kb"` or `"both"`.

## Cost of the `full` profile (measured)

Measured with the CLI trainers (same code as the Workflow steps) on a Linux x64 sandbox, Node 24, six
jobs sharing 8 vCPUs, so these are upper bounds of single-thread CPU time:

| Part | CPU time | What it does |
|---|---|---|
| Predictor data (100 batches × 40 randomised tasks → 27.9k samples) | ≈ 140 s | real P1–P4 solver runs |
| Predictor MLP (5×64, early stop at epoch 87) | ≈ 100 s | |
| Scheduler cost model (6000 sub-domain runs + 167 epochs) | ≈ 21 s | |
| Depth sweep, depths 1–10 (width 32, ≤ 120 epochs, shared dataset) | ≈ 300 s | |
| PPO (100 iterations × 12 tasks × 2 episodes = 2400 episodes, 136 M cell-decisions) | ≈ 810 s | production P3 as environment |
| **Total (`model: "all"`)** | **≈ 23 CPU-min ≈ 1.4 M CPU-ms** | |

Workers bill CPU time: ≈ 1.4 M CPU-ms is inside the ≈ 30 M CPU-ms/month included in the paid plan
(beyond it ≈ $0.02 per million, i.e. ≈ $0.03 for a full run); R2/D1 traffic is a few thousand small
operations. Each Workflow step stays well below 30 s of CPU (the config raises `limits.cpuMs` to
300 000 as headroom): a data batch ≈ 1.4 s, a PPO rollout group ≈ 3 s, a PPO update ≈ 2 s, an MLP chunk
≤ 10 s. Fan-out jobs (data batches, PPO rollouts) run in their own Worker invocations (the Workflow calls
the Worker's own entrypoint), so they use separate CPU budgets and may run on different isolates.
The `smoke` profile (what the tests run) needs ≈ 40 s of CPU in total.
