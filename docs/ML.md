# ML / RL on Cloudflare (M3b)

Everything is TypeScript: the MLP/Adam and PPO trainers (`packages/core/src/ml`), the data generation
(real solver runs), the training Workflow, the registry and the inference wrappers. No Python, no
Workers AI.

## Components

| What | Where |
|---|---|
| MLP (forward/backward), Adam, MSE/Huber, early stopping, chunked trainer | `packages/core/src/ml/mlp.ts`, `mlp-trainer.ts` |
| PPO actor-critic (KL-regularised), GAE, rollouts in the production P3 solver, BC warm start | `ppo.ts`, `ppo-env.ts`, `policy.ts` |
| Held-out P3 evaluation harness (splits, scores, paired 95 % CIs) | `rl-eval.ts` |
| Privileged oracle teacher, DAgger distillation | `oracle.ts`, `dagger.ts` |
| PPO training recipe as resumable stages (checkpoint selection, residual margin, held-out report) | `ppo-train.ts` |
| Datasets (predictor / scheduler / knowledge base → samples) | `datasets.ts`, `dataset.ts` |
| Model file `ams-model` v1 (float32 base64, preprocessing inside) | `model.ts` |
| Inference: `MLPredictorModel`, `PPOPolicyController`, `MLCostModel` | `predictor.ts`, `policy.ts`, `cost.ts` |
| Bundled smoke models (< 100 KB each) | `packages/core/src/ml/bundled/*.json` |
| CLI | `ams train`, `ams predict`, `ams rl-eval`, `ams experiment t4.3 --controller rl`, `ams experiment depth-sweep`, `ams scaling … --cost-model` |
| Training Workflow, registry, API | `apps/web/worker/training/*`, `apps/web/worker/routes/models.ts` |

## Models in the run path (M3a ↔ M3b)

`RunCoordinator` calls `runModels(env, …)` (`worker/training/run-models.ts`) when a run starts and wires the result into `runAdaptive`:

| Learned model | Where it plugs in | Default |
|---|---|---|
| ML Predictor (`MLPredictorModel`) | `runAdaptive({ ml })` → Decision Engine forecasts (FDM/AdaptiveFDM/FDTD; other methods, FEM/AdaptiveFEM included, fall back to the heuristic) | active R2 version, else the bundled smoke model, else the heuristic |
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
   T=$(cat admin-token.txt); U=https://ams.sands.red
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

## Production training results (`full` profile, <https://ams.sands.red>)

Read from `GET https://ams.sands.red/api/models` and `GET /api/models/:id` on 2026-12-02 — the registry's own numbers,
computed by the training Workflow run `train-0e91e322-c2ff-49da-9201-3d66bca6c01c` (`model: "all"`, profile `full`,
seed 1, source `synthetic`; finished 2026-12-02 03:48 UTC, 530 fan-out invocations of the Worker). Nothing below is
copied from the thesis; each model's card and curves are on the ML/RL page.

**Registry state** (`GET /api/models/active`): the *full* **predictor**, **scheduler cost model** and **depth sweep** are
active and serve every new run; the **PPO policy is deliberately not active** (see below), so the P3 adaptive Δx
controller stays the heuristic. (A `smoke` training run from the same day, and the bundled smoke models, stay in the
registry as inactive versions.)

### ML Predictor — `predictor-full` (active)

MLP 13 → 5 × 64 (tanh) → 3, 17 731 weights (17 408 MACs per forecast), Huber loss, Adam (lr 2·10⁻³, batch 64), 29 764
samples of real P1–P4 solver runs, 96 epochs (early stop, best epoch 66), validation loss 0.0377. Test set: 4 464
samples, normalised loss 0.0358. Targets are log₁₀ of the work-based time, the relative L2 error and the node count;
RMSE is in log₁₀ units, the relative error is in the original units.

| Target | RMSE (log₁₀) | R² | Mean relative error |
|---|---|---|---|
| time (`timeMs`, work-based model) | 0.253 | 0.923 | 42.8 % |
| error (relative L2) | 0.367 | 0.890 | 96.2 % |
| nodes | 0.173 | 0.953 | 19.7 % |

Reading: node counts are forecast well (R² 0.95); time is forecast to within ≈ 40 % and the error only to about a factor
of two on average — enough for the Decision Engine to rank candidates, not for quoting numbers. Methods outside FDM /
AdaptiveFDM / FDTD — FEM and AdaptiveFEM (M2c) and TMM — still use the heuristic predictor, labelled
`forecast.source: "heuristic"` (`ams predict`, `/api/models/predict`); inside the Decision Engine the FEM /
AdaptiveFEM heuristic is rescaled to the model's level through its FDM twin and labelled `"anchored"`
(`docs/DEVIATIONS.md`, M2c).

### Scheduler cost model — `cost-full` (active)

MLP 12 → 3 × 32 (tanh) → 1, 2 561 weights, 6 000 sub-domain samples, 161 epochs (best epoch 126), validation loss
0.00067. Test set: 900 samples, R² 0.9986, RMSE 0.0295 and mean relative error 3.7 % of the work-over-estimate ratio.

### Depth sweep — `depth-sweep-full` (active; fig. 4.5)

Width 32, depths 1–10, one training per depth on the same 29 764-sample dataset, split and seed. Test loss (normalised):

| Depth | 1 | 2 | 3 | 4 | 5 | 6 | 7 | 8 | 9 | 10 |
|---|---|---|---|---|---|---|---|---|---|---|
| Test loss | 0.03649 | 0.03623 | 0.03586 | 0.03547 | 0.03557 | 0.03570 | **0.03541** | 0.03564 | 0.03576 | 0.03563 |

The best depth is **7**, but the whole curve spans 3 % (0.0354–0.0365) with a single run per depth and no repetition over
seeds: the differences between neighbouring depths are within noise, and the honest reading is "depth beyond ≈ 3–4 does
not help this dataset" (the `smoke` sweep on 1 121 samples picked 6).

### PPO policy — `ppo-full` (trained, **not activated**)

Actor 16 → 2 × 32 → 3 (1 699 weights), critic 16 → 2 × 32 → 1 (1 633); behaviour-cloning warm start (accuracy 0.9925),
then PPO (γ 0.97, λ 0.95, clip 0.2, 4 epochs): 100 iterations × 12 tasks × 2 episodes = 2 400 episodes, 131 544 888
cell decisions in the production P3 solver (4 096-cell reference, 256 base cells, 3 levels, N_t = 1 000). Reward is
−(α·L² + β·cost) with α = 1, β = 0.1. Greedy evaluation on the thesis profiles A–D:

| Controller | Mean reward | L2 error | Node-step ratio (reference ÷ method) | Final nodes |
|---|---|---|---|---|
| **Heuristic Δx** | **−0.01216** | **0.086 %** | 8.87× | 461.9 |
| PPO policy (`ppo-full`) | −0.01394 | 0.257 % | 8.80× | 465.1 |
| Coarse uniform mesh | −0.03448 | 2.820 % | 15.94× | 256 |

The learned policy's mean reward is **below** the heuristic's (−0.01394 < −0.01216) and its error is three times
larger at the same cost, so it was not activated: the registry keeps it as a `ready` version (inspect it on the ML/RL
page, activate it with `POST /api/models/:id/activate` only to experiment), and runs keep the heuristic — the system
claims no RL advantage it does not have. The smoke policy trained earlier reached parity with the heuristic
(−0.01212 vs −0.01216, within noise), i.e. no measurable gain over the heuristic either.

To refresh these numbers after a new training run: `curl -s https://ams.sands.red/api/models | jq '.models[] | select(.active)'`
and the model's own endpoint (`/api/models/:id`) for the card and the curves.
