# ML / RL on Cloudflare (M3b)

Everything is TypeScript: the MLP/Adam and PPO trainers (`packages/core/src/ml`), the data generation
(real solver runs), the training Workflow, the registry and the inference wrappers. No Python, no
Workers AI.

## Components

| What | Where |
|---|---|
| MLP (forward/backward), Adam, MSE/Huber, early stopping, chunked trainer | `packages/core/src/ml/mlp.ts`, `mlp-trainer.ts` |
| PPO actor-critic (KL-regularised), GAE, rollouts in the production P3 solver, BC warm start | `ppo.ts`, `ppo-env.ts`, `policy.ts` |
| Policy losses and their output gradients (PPO actor and critic, BC / DAgger cross-entropy) | `losses.ts` |
| Gradient check, pinned training trace for a reference-library replay (M3g) | `gradcheck.ts`, `trace.ts` |
| Held-out P3 evaluation harness (splits, scores, paired 95 % CIs) | `rl-eval.ts` |
| Privileged oracle teacher, DAgger distillation | `oracle.ts`, `dagger.ts` |
| PPO training recipe as resumable stages (checkpoint selection, residual margin, held-out report) | `ppo-train.ts` |
| Datasets (predictor / scheduler / knowledge base → samples) | `datasets.ts`, `dataset.ts` |
| Model file `ams-model` v1 (float32 base64, preprocessing inside) | `model.ts` |
| Inference: `MLPredictorModel`, `PPOPolicyController`, `MLCostModel` | `predictor.ts`, `policy.ts`, `cost.ts` |
| Bundled smoke models (< 100 KB each) | `packages/core/src/ml/bundled/*.json` |
| CLI | `ams train`, `ams predict`, `ams rl-eval`, `ams experiment t4.3 --controller rl`, `ams experiment depth-sweep`, `ams scaling … --cost-model`, `ams gradcheck`, `ams train-trace` |
| Training Workflow, registry, API | `apps/web/worker/training/*`, `apps/web/worker/routes/models.ts` |

## Models in the run path (M3a ↔ M3b)

`RunCoordinator` calls `runModels(env, …)` (`worker/training/run-models.ts`) when a run starts and wires the result into `runAdaptive`:

| Learned model | Where it plugs in | Default |
|---|---|---|
| ML Predictor (`MLPredictorModel`) | `runAdaptive({ ml })` → Decision Engine forecasts (FDM/AdaptiveFDM/FDTD; other methods, FEM/AdaptiveFEM included, fall back to the heuristic) | active R2 version, else the bundled smoke model, else the heuristic |
| scheduler cost model (`MLCostModel`) | `runAdaptive({ costModel })` → `dynamic-ml` scheduling / U′ corrections | same chain |
| PPO policy (`PPOPolicyController`) | the P3 adaptive Δx controller of the edge subtasks (`SolveContext.dxController`, shipped to `SubtaskRunner` as model JSON) | **heuristic**; the policy is used only if a policy version is *explicitly active in the registry* (not the bundled one), the problem is P3, execution is `edge` and the solver is `real` |

* The chosen versions are stored in the coordinator's SQLite, so a resumed run (after an eviction) reloads exactly the same versions.
* Provenance: every iteration row (`GET /api/runs/:id/iterations`, field `models`) and the KB record (`result.models`) carry `predictor`, `costModel`, `controller` as `kind@version` or `heuristic`. `controller` names the active policy only on rows with an AdaptiveFDM subtask (the only method it steers); every other row records `heuristic`.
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
| `POST` | `/api/models/train` `{model: predictor\|ppo\|cost\|depth-sweep\|all, profile: smoke\|full, seed, source: synthetic\|kb\|both, activate, confirmTasks?}` → 202 `{runId}` | `Authorization: Bearer $ADMIN_TOKEN` |
| `GET` | `/api/training/:runId` Workflow status + progress (curves while running) | public |
| `GET` | `/api/models`, `/api/models/active`, `/api/models/:id` | public |
| `POST` | `/api/models/:id/activate` `{force?: true}` — refuses (409 `not_beating_heuristic`) a `rl-policy` whose `metrics.beatsHeuristic` is not 1 unless `force` | admin |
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
3. Smoke check, then the full run (all four kinds; ≈ 16 CPU-minutes with the M3e PPO, see "Cost" below; a few tens of minutes of Workflow wall time). To retrain only the Δx policy with the M3e recipe, and decide on its activation, see "M3e → Coordinator" at the end of this file:
   ```bash
   T=$(cat admin-token.txt); U=https://ams.sands.red
   curl -s -X POST $U/api/models/train -H "authorization: Bearer $T" -H 'content-type: application/json' \
     -d '{"model":"all","profile":"full","seed":1,"source":"synthetic","activate":false}'
   curl -s $U/api/training/<runId>            # poll: status, progress.stage, curves
   ```
4. Inspect `GET /api/models` / `/api/models/:id` (metrics, curves, depth sweep), then activate each version you accept:
   `curl -X POST $U/api/models/<id>/activate -H "authorization: Bearer $T"`.
   (`activate: true` — the default — activates automatically, except a Δx policy, which is activated only if it beat the
   heuristic on the held-out confirm split; the Worker then serves the new versions within a few seconds, no deploy needed.) Retrain from the knowledge base with `"source":"kb"` or `"both"`.

## Cost of the `full` profile (measured)

Measured with the CLI trainers (same code as the Workflow steps) on a Linux x64 sandbox, Node 24, six
jobs sharing 8 vCPUs, so these are upper bounds of single-thread CPU time:

| Part | CPU time | What it does |
|---|---|---|
| Predictor data (100 batches × 40 randomised tasks → 27.9k samples) | ≈ 140 s | real P1–P4 solver runs |
| Predictor MLP (5×64, early stop at epoch 87) | ≈ 100 s | |
| Scheduler cost model (6000 sub-domain runs + 167 epochs) | ≈ 21 s | |
| Depth sweep, depths 1–10 (width 32, ≤ 120 epochs, shared dataset) | ≈ 300 s | |
| PPO, M3b recipe (100 iterations × 12 tasks × 2 episodes = 2400 episodes, 136 M cell-decisions) | ≈ 810 s | production P3 as environment |
| PPO, M3e recipe (BC + 3 DAgger rounds + 20 KL-PPO iterations + validation/test evaluation; measured with `ams train ppo --profile full`, five seeds, one Node process) | ≈ 300–420 s | see "M3e" below |
| **Total (`model: "all"`)** | **≈ 23 CPU-min ≈ 1.4 M CPU-ms** with the M3b PPO row (≈ 16 CPU-min with the M3e PPO) | |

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

### PPO policy — `ppo-full` (trained, **not activated**; the M3b recipe — superseded by "M3e" below)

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

## M3e — an RL Δx policy that beats the heuristic (held-out evaluation)

**Result.** The production-trained `ppo-full` of M3b lost to the heuristic. With the M3e recipe — behaviour-cloned start, **DAgger distillation of a privileged oracle**, KL-regularised PPO, best-checkpoint selection on a validation split — the learned policy beats the heuristic Δx controller on held-out P3 tasks it never trained on, for every one of five seeds: mean reward −0.01267 (heuristic) → −0.01031…−0.01037 on the 48-task test split (paired Δ +0.0023…+0.0024; each 95 % CI ≈ [+0.0020, +0.0027], above 0; the policy is better on every task), and −0.01287 → −0.01024…−0.01033 on the untouched 48-task `confirm` split (Δ +0.00254…+0.00263, each CI above +0.0022; this is the activation gate and it is passed by all five seeds) — an 18–20 % better reward. Every number below is computed by `ams rl-eval` / `ams train ppo` in this repository (CPU, Node, Boat sandbox) and can be re-run; none is copied from the thesis. The final production training (Cloudflare Workflow, `full` profile) is run and judged by the coordinator, see "Coordinator" below.

**What the win is.** The reward is the owner's (SPEC §5.2, unchanged): `r = −(α·L2 + β·cost)`, α = 1, β = 0.1, cost = node-steps / reference node-steps. For the heuristic, 93 % of the (negative) reward is the cost term: the policy wins by spending ≈ 27 % fewer node-steps and accepting a larger — still small — error (L2 0.076 % → 0.15–0.18 %). A user who weighs error more heavily than β = 0.1 would see a different trade-off; the policy is trained and judged on this reward only.

### Evaluation harness (`ams rl-eval`, `ml/rl-eval.ts`)

* **Splits** — disjoint by construction: training tasks use seeds 1…100 000; `validation` (16 tasks, checkpoint/margin selection) and `test` (48 tasks, reported by every training run) use seeds above 100 000 / 200 000 and different contrast grids; `confirm` (48 tasks, seeds above 300 000) was not looked at while the recipe was developed: it is scored once per training run, for the shipped policy only, and is the **activation gate** (`metrics.beatsHeuristic`); no choice (checkpoint, residual margin, recipe) is made on it. Each split is profiles A–D × material contrasts × noise seeds (any prefix is balanced over the profiles); the other k(x) parameters are drawn in the training ranges, so the tasks are in-distribution. All are evaluated in the production geometry (4096-cell reference, 256 base cells, 3 levels, N_t = 1000).
* **Scores per task and controller** — reward (final-time L2, as `ams experiment t4.3`), time-averaged-L2 reward (what the trainer maximises), L2 error, node-step ratio (reference ÷ method node-steps), mean node count. Report: mean ± 95 % Student-t CI over tasks, and the **paired** difference to the heuristic (mean, CI, win rate, "CI above 0"). The paired CI is the criterion for "beats the heuristic".
* `ams rl-eval --split test --model a.json,b.json --margins 0.4 --oracle '{"refineTol":2e-7}' --tuned-heuristic 0.12:0.01 [--per-task] [--out file]` evaluates policies (as shipped, and with residual margins), the privileged oracle and threshold-tuned heuristics on one split and prints one JSON report. `ams train ppo` runs the same scoring for every checkpoint and writes the test report into the model file (`metrics.heldOut*`, `preprocessing.extra.heldOut`, `.checkpoints`).

### Findings (validation sweeps, then test)

1. **A privileged oracle is a much better controller than the heuristic.** `OracleDxController` (training only: it reads the 4096-cell reference solution) refines a cell where the squared error against the reference — the interpolation error of the next reference snapshot (`rep`), the true error of the current solution (`err`), or the larger (`both`) — exceeds `refineTol`·‖u_ref‖², and coarsens a sibling pair whose merged cell is `coarsenRatio`× below that. A sweep of 218 configurations on the *validation* split (3 signals × tolerance 10⁻¹¹…3·10⁻⁵ × ratio × look-ahead, and 30 threshold pairs for the plain heuristic) gives a broad optimum at `refineTol` 1–4·10⁻⁷, not an edge of the grid, and all three signals reach the same reward:

   | Validation split (16 tasks) | Reward | Δ vs heuristic [95 % CI] | L2 % | Mean nodes | Win rate |
   |---|---|---|---|---|---|
   | Heuristic Δx (η_th 0.05, η_low 0.01) | −0.01296 | — | 0.069 | 502.9 | — |
   | Heuristic with the best thresholds found (0.12 / 0.01) | −0.01269 | +0.00027 [+0.00019, +0.00036] | 0.118 | 471.6 | 0.94 |
   | Oracle, `err` (tol 10⁻⁷, ratio 64) | −0.01029 | +0.00268 [+0.00219, +0.00316] | 0.162 | 355.2 | 1.00 |
   | Oracle, `both` (tol 10⁻⁷, ratio 256) | −0.01029 | +0.00267 [+0.00219, +0.00315] | 0.152 | 359.5 | 1.00 |
   | Oracle, `rep` (tol 2·10⁻⁷, ratio 1024, look-ahead 1) | −0.01029 | +0.00268 [+0.00220, +0.00315] | 0.195 | 341.6 | 1.00 |

   Re-tuning the heuristic's two thresholds buys a tenth of that. Our reading: the oracle's rule depends on the *absolute* error, which the normalised indicators of the heuristic cannot express (they stay "large" while the solution decays). The recipe uses `rep` (it needs no solution state, only the reference) with tol 2·10⁻⁷ and ratio 256.
2. **The student — production features only — reproduces the oracle.** DAgger labels are 98.5–99.8 % predictable from the 16 features (fit accuracy of the last epoch). On the *test* split the students (−0.01031…−0.01037) are slightly better than their own teacher (−0.01047), probably because a smooth classifier averages the teacher's hard thresholds. Variants of the distillation, DAgger only, validation Δ vs the heuristic (mean over seeds 1–3; the test Δ is in the last column):

   | Variant | Validation Δ | Test Δ |
   |---|---|---|
   | 3 rounds, class weights ∝ count^½, oracle tol 2·10⁻⁷ (**chosen**) | +0.00270 | +0.00234 |
   | 2 rounds | +0.00244 | +0.00208 |
   | 1 round (teacher rollouts only) | +0.00225 | +0.00184 |
   | class weights ∝ count⁰ (unweighted) | +0.00256 | +0.00226 |
   | class weights ∝ count¹ (balanced) | +0.00236 | +0.00200 |
   | oracle tol 10⁻⁷ | +0.00268 | +0.00226 |
   | oracle tol 4·10⁻⁷ | +0.00258 | +0.00217 |

   More DAgger rounds help (the student learns on its own states); nothing is fragile. (The variants other than the chosen row were run as `ams train ppo --config …` with `iterations: 0`.)
3. **PPO adds nothing measurable — before or after.**
   * BC → PPO (the M3b recipe), with checkpoint selection: +0.00006…+0.00019 on the test split (best checkpoint after 10–15 iterations; seed 2 keeps the BC start), and it degrades afterwards (a 60-iteration run: validation Δ +0.00001). BC → *KL-regularised* PPO: +0.00006…+0.00014. Both are CI-backed but ≈ 1 % of the reward — "parity" in practice.
   * PPO on top of the distilled student; validation Δ vs the heuristic of the checkpoint at iteration *n* (seed 1, 40 iterations):

     | PPO iteration | KL 0 | KL 0.1 | KL 1 (chosen) |
     |---|---|---|---|
     | DAgger #3 (start) | +2.72·10⁻³ | +2.72·10⁻³ | +2.72·10⁻³ |
     | 5 | +1.87·10⁻³ | +2.62·10⁻³ | +2.71·10⁻³ |
     | 10 | +1.0·10⁻³ | +2.61·10⁻³ | +2.72·10⁻³ |
     | 20 | +3.6·10⁻⁴ | +2.66·10⁻³ | +2.72·10⁻³ |
     | 30 | +2.0·10⁻⁴ | +2.55·10⁻³ | +2.73·10⁻³ |
     | 40 | +1.3·10⁻⁴ | +2.55·10⁻³ | +2.70·10⁻³ |

     Without the KL term PPO walks back to the heuristic's level; with KL 0.1 it drifts down by ≈ 10⁻⁴; with KL 1 it stays at the start (±3·10⁻⁵). The best KL-1 checkpoint of the 40-iteration run (iteration 15, validation +0.00274, test +0.00242) is 6·10⁻⁵ above the DAgger checkpoint (+0.00236): ≈ 2.5 % of the improvement, which we do not claim as a gain. The KL leash and the checkpoint selection make PPO *safe*, they do not make it *better*. Reward scaling (1 vs 10⁵), a constant learning rate and an actor learning rate of 10⁻³ changed nothing (test Δ +0.00234…+0.00241 in all of them, two seeds each); 24 instead of 12 tasks per iteration neither (+0.00233…+0.00239).
   * **Why PPO cannot help here (our reading, not a proof).** The per-cell advantages come from distributing a global error over cells by their share of the squared error, so a refine/coarsen decision gets a very noisy credit; the policy-gradient signal is small compared with its noise, whereas the oracle's labels are exact and cheap. Fitted with label smoothing, the start policy also samples ≈ 10 % random actions (train return −0.030 vs −0.010 for its greedy version), so PPO first optimised the noise: hence the logit sharpening (×3) before PPO.
4. **Residual policy.** Selected on validation in 2 of the 5 frozen-recipe seeds (margin 0.2: override the heuristic only where the policy's probability for its action exceeds the heuristic's action by at least the margin); it moves the validation reward by ≤ 3·10⁻⁵, i.e. it is a tie-breaker, not a source of gain. Margins ≥ 0.6 slide toward the heuristic (margin 0.8: −0.01038…−0.01308 on validation depending on the seed, the heuristic is −0.01296; ∞ ≡ the heuristic exactly); the margin ∞ was never selected.

### Recipe (`defaultPpoConfig`, `ppo-train.ts`)

All stages run in the TypeScript trainer (`ppo-train.ts`); the in-process driver (`ams train ppo`) and the Cloudflare TrainingWorkflow execute the same stage functions, the Workflow fanning the rollout/evaluation jobs out to separate Worker invocations and checkpointing the state in R2.

1. **BC start = checkpoint 0.** Behaviour cloning to the heuristic on the production features (16 tasks, accuracy ≈ 0.99).
2. **DAgger against the oracle, 3 rounds × 16 tasks.** Round 0 rolls out the teacher, round 1 mixes teacher and student 50/50 per decision, round 2 rolls out the student; the teacher labels 20 random cells per decision; the student is re-fitted on the aggregate (15 epochs, Adam 3·10⁻³ → 3·10⁻⁴ cosine, label smoothing 0.1, class weights ∝ (n/3·count)^½). The teacher is `OracleDxController` with signal `rep`, `refineTol = 2·10⁻⁷`, `coarsenRatio = 256`, look-ahead 1 snapshot — fixed on the validation split. After each round the student is scored on the 16 validation tasks (a checkpoint).
3. **KL-regularised PPO, 20 iterations × 12 tasks × 2 episodes.** Starts from the best checkpoint so far with its logits ×3 (`sharpen`), KL coefficient 1 to that start policy, per-cell rewards × 10⁵ before GAE, actor learning rate 3·10⁻⁴ on a cosine schedule to 10 % over the iterations that update the actor, 4 critic-only warm-up iterations of 8 epochs, γ 0.97, λ 0.95, clip 0.2. Every 5 iterations the actor is a checkpoint.
4. **Selection.** The checkpoint with the best mean validation reward (ties keep the earlier one) is shipped; then the residual margin ∈ {none, 0.2, 0.4, 0.6, 0.8, ∞ (= heuristic)} with the best validation reward (a margin must be strictly better than the plain policy to be used). The test split (48 tasks) and the confirm split (48 tasks) are each scored once for the shipped policy and written into the model file; `metrics.beatsHeuristic = 1` iff the 95 % CI of the paired reward difference **on the confirm split** lies above 0 (`testBeatsHeuristic` is the same for the test split). The shipped controller is named for what it is — `selected.label`, e.g. "DAgger student (distilled from a privileged oracle)", "…fine-tuned with KL-regularised PPO", "…as a residual over the heuristic (override margin m)" — not "a PPO policy".
5. **Activation is enforced in code.** The Workflow registers a Δx policy with `activate` only if `beatsHeuristic = 1`; `POST /api/models/:id/activate` answers 409 `not_beating_heuristic` for any `rl-policy` row without `beatsHeuristic = 1` (older policies have no such metric) unless the admin sends `{"force": true}`. `confirmTasks` (0–48; default 48, smoke 4) can shrink the gate for tests: one task has no CI, so such a run never activates.
6. **Same computation in both runners.** The Workflow runs each DAgger fit as one step with one Adam over all 15 epochs (≈ 99k rows × 15 epochs of a 1.7k-parameter MLP: seconds of CPU), and every fan-out job reads its configuration from the trainer state, so a Workflow run and `ams train ppo` with the same seed and profile give the same model; `tests/models.int.test.ts` runs a smoke Workflow and the CLI and compares metrics and curves to 5·10⁻⁹.

### Results

Test split (48 held-out tasks, paired with the heuristic). The five models are the frozen recipe, seeds 1–5, `ams rl-eval --split test --model …`:

| Controller | Reward (mean ± 95 % CI half-width) | Δ reward vs heuristic [95 % CI] | Win rate | L2 error % | Node-step ratio | Mean nodes |
|---|---|---|---|---|---|---|
| heuristic | -0.01267 ± 0.00035 | — | — | 0.076 | 8.46× | 487.7 |
| Frozen recipe, seed 1 | -0.01031 ± 0.00013 | +0.00236 [+0.00204, +0.00268] ✓ | 1.00 | 0.166 | 11.57× | 354.4 |
| Frozen recipe, seed 2 | -0.01032 ± 0.00012 | +0.00235 [+0.00204, +0.00266] ✓ | 1.00 | 0.173 | 11.64× | 352.0 |
| Frozen recipe, seed 3 | -0.01032 ± 0.00013 | +0.00234 [+0.00204, +0.00265] ✓ | 1.00 | 0.159 | 11.45× | 357.9 |
| Frozen recipe, seed 4 | -0.01034 ± 0.00013 | +0.00233 [+0.00202, +0.00264] ✓ | 1.00 | 0.162 | 11.47× | 357.4 |
| Frozen recipe, seed 5 | -0.01037 ± 0.00014 | +0.00229 [+0.00196, +0.00263] ✓ | 1.00 | 0.158 | 11.40× | 360.1 |
| oracle[rep,tol=2.0e-7,ratio=256,look=1] | -0.01047 ± 0.00012 | +0.00220 [+0.00186, +0.00254] ✓ | 1.00 | 0.206 | 11.89× | 344.6 |
| heuristic[split=0.12,merge=0.01] | -0.01238 ± 0.00026 | +0.00029 [+0.00017, +0.00040] ✓ | 0.77 | 0.131 | 9.08× | 453.5 |
| heuristic[split=0.08,merge=0.01] | -0.01246 ± 0.00030 | +0.00021 [+0.00015, +0.00027] ✓ | 0.96 | 0.098 | 8.76× | 470.4 |
| Coarse uniform mesh (256 cells) | -0.03042 ± 0.00300 | -0.01775 [-0.02093, -0.01456] | 0.00 | 2.414 | 15.94× | 257.0 |

`confirm` split (48 tasks, seeds above 300 000, contrasts 3.5–28; the activation gate; not looked at during development; the same five models). `metrics.beatsHeuristic = 1` for all five:

| Controller | Reward (mean ± 95 % CI half-width) | Δ reward vs heuristic [95 % CI] | Win rate | L2 error % | Node-step ratio | Mean nodes |
|---|---|---|---|---|---|---|
| heuristic | -0.01287 ± 0.00032 | — | — | 0.072 | 8.28× | 497.5 |
| Frozen recipe, seed 1 | -0.01024 ± 0.00013 | +0.00263 [+0.00235, +0.00290] ✓ | 1.00 | 0.165 | 11.65× | 351.9 |
| Frozen recipe, seed 2 | -0.01027 ± 0.00013 | +0.00260 [+0.00233, +0.00288] ✓ | 1.00 | 0.169 | 11.66× | 351.4 |
| Frozen recipe, seed 3 | -0.01027 ± 0.00013 | +0.00260 [+0.00233, +0.00287] ✓ | 1.00 | 0.152 | 11.43× | 358.6 |
| Frozen recipe, seed 4 | -0.01029 ± 0.00013 | +0.00258 [+0.00232, +0.00285] ✓ | 1.00 | 0.157 | 11.48× | 357.0 |
| Frozen recipe, seed 5 | -0.01033 ± 0.00014 | +0.00254 [+0.00226, +0.00282] ✓ | 1.00 | 0.160 | 11.47× | 357.5 |
| oracle[rep,tol=2.0e-7,ratio=256,look=1] | -0.01031 ± 0.00013 | +0.00255 [+0.00226, +0.00284] ✓ | 1.00 | 0.199 | 12.02× | 340.9 |
| heuristic[split=0.12,merge=0.01] | -0.01256 ± 0.00026 | +0.00031 [+0.00022, +0.00039] ✓ | 0.90 | 0.123 | 8.86× | 464.2 |
| heuristic[split=0.08,merge=0.01] | -0.01264 ± 0.00029 | +0.00023 [+0.00018, +0.00027] ✓ | 1.00 | 0.092 | 8.57× | 480.3 |
| Coarse uniform mesh (256 cells) | -0.02847 ± 0.00229 | -0.01560 [-0.01803, -0.01317] | 0.00 | 2.220 | 15.94× | 257.0 |

Thesis profiles A–D at default k parameters (as the M3b table; the registry card `policyMeanReward`), frozen recipe, seeds 1–5: policy −0.01035 … −0.01043 (L2 0.159–0.176 %) vs heuristic −0.01216 (L2 0.086 %); uniform coarse mesh −0.03448.

Recipe ablations, test split, every seed (the variants differ only by `--config`; the heuristic and the tasks are the same for all):

| Variant | Seed | Policy reward | Heuristic reward | Δ reward [95 % CI] | Win rate | L2 error % (policy / heuristic) | Node-step ratio (policy / heuristic) | Shipped checkpoint | CPU s |
|---|---|---|---|---|---|---|---|---|---|
| A-bc-ppo | 1 | -0.01248 | -0.01267 | +0.00019 [+0.00014, +0.00023] ✓ | 0.98 | 0.099 / 0.076 | 8.76× / 8.46× | ppo #15 | 586 |
| A-bc-ppo | 2 | -0.01254 | -0.01267 | +0.00013 [+0.00010, +0.00016] ✓ | 0.94 | 0.091 / 0.076 | 8.66× / 8.46× | bc #0 | 823 |
| A-bc-ppo | 3 | -0.01260 | -0.01267 | +0.00006 [+0.00003, +0.00010] ✓ | 0.67 | 0.095 / 0.076 | 8.64× / 8.46× | ppo #10 | 587 |
| B-bc-klppo | 1 | -0.01252 | -0.01267 | +0.00015 [+0.00012, +0.00018] ✓ | 0.98 | 0.089 / 0.076 | 8.65× / 8.46× | ppo #10 | 374 |
| B-bc-klppo | 2 | -0.01253 | -0.01267 | +0.00013 [+0.00010, +0.00017] ✓ | 0.94 | 0.092 / 0.076 | 8.66× / 8.46× | ppo #5 | 369 |
| B-bc-klppo | 3 | -0.01260 | -0.01267 | +0.00006 [+0.00003, +0.00010] ✓ | 0.71 | 0.091 / 0.076 | 8.61× / 8.46× | ppo #5 | 370 |
| C-dagger | 1 | -0.01031 | -0.01267 | +0.00236 [+0.00205, +0.00267] ✓ | 1.00 | 0.167 / 0.076 | 11.58× / 8.46× | dagger #3 + residual 0.2 | 82 |
| C-dagger | 2 | -0.01034 | -0.01267 | +0.00232 [+0.00202, +0.00263] ✓ | 1.00 | 0.173 / 0.076 | 11.62× / 8.46× | dagger #3 + residual 0.2 | 81 |
| C-dagger | 3 | -0.01032 | -0.01267 | +0.00234 [+0.00204, +0.00265] ✓ | 1.00 | 0.159 / 0.076 | 11.45× / 8.46× | dagger #3 + residual 0.2 | 93 |
| D0-kl0 | 1 | -0.01031 | -0.01267 | +0.00236 [+0.00205, +0.00267] ✓ | 1.00 | 0.167 / 0.076 | 11.58× / 8.46× | dagger #3 + residual 0.2 | 380 |
| D0-kl0 | 2 | -0.01034 | -0.01267 | +0.00232 [+0.00202, +0.00263] ✓ | 1.00 | 0.173 / 0.076 | 11.62× / 8.46× | dagger #3 + residual 0.2 | 350 |
| D0-kl0 | 3 | -0.01032 | -0.01267 | +0.00234 [+0.00204, +0.00265] ✓ | 1.00 | 0.159 / 0.076 | 11.45× / 8.46× | dagger #3 + residual 0.2 | 370 |
| D1-kl0.1 | 1 | -0.01031 | -0.01267 | +0.00236 [+0.00205, +0.00267] ✓ | 1.00 | 0.167 / 0.076 | 11.58× / 8.46× | dagger #3 + residual 0.2 | 361 |
| D1-kl0.1 | 2 | -0.01041 | -0.01267 | +0.00226 [+0.00192, +0.00260] ✓ | 1.00 | 0.156 / 0.076 | 11.31× / 8.46× | ppo #15 | 352 |
| D1-kl0.1 | 3 | -0.01032 | -0.01267 | +0.00234 [+0.00204, +0.00265] ✓ | 1.00 | 0.159 / 0.076 | 11.45× / 8.46× | dagger #3 + residual 0.2 | 365 |
| D2-kl1 | 1 | -0.01031 | -0.01267 | +0.00236 [+0.00204, +0.00268] ✓ | 1.00 | 0.166 / 0.076 | 11.57× / 8.46× | ppo #15 | 353 |
| D2-kl1 | 2 | -0.01032 | -0.01267 | +0.00235 [+0.00204, +0.00266] ✓ | 1.00 | 0.173 / 0.076 | 11.64× / 8.46× | ppo #15 | 346 |
| D2-kl1 | 3 | -0.01032 | -0.01267 | +0.00234 [+0.00204, +0.00265] ✓ | 1.00 | 0.159 / 0.076 | 11.45× / 8.46× | dagger #3 + residual 0.2 | 353 |
| D2-kl1 | 4 | -0.01034 | -0.01267 | +0.00233 [+0.00202, +0.00264] ✓ | 1.00 | 0.162 / 0.076 | 11.47× / 8.46× | ppo #20 + residual 0.2 | 283 |
| D2-kl1 | 5 | -0.01037 | -0.01267 | +0.00229 [+0.00196, +0.00263] ✓ | 1.00 | 0.158 / 0.076 | 11.40× / 8.46× | ppo #5 | 280 |
| D3-kl1-big | 1 | -0.01028 | -0.01267 | +0.00239 [+0.00208, +0.00270] ✓ | 1.00 | 0.169 / 0.076 | 11.65× / 8.46× | ppo #20 | 532 |
| D3-kl1-big | 2 | -0.01034 | -0.01267 | +0.00233 [+0.00202, +0.00264] ✓ | 1.00 | 0.179 / 0.076 | 11.70× / 8.46× | ppo #5 | 532 |
| D3-kl1-big | 3 | -0.01031 | -0.01267 | +0.00235 [+0.00205, +0.00266] ✓ | 1.00 | 0.159 / 0.076 | 11.47× / 8.46× | ppo #20 + residual 0.2 | 538 |

| Variant | Seeds | Mean Δ reward over seeds | min … max | CI-backed wins |
|---|---|---|---|---|
| A-bc-ppo | 3 | +0.00013 | +0.00006 … +0.00019 | 3 / 3 |
| B-bc-klppo | 3 | +0.00011 | +0.00006 … +0.00015 | 3 / 3 |
| C-dagger | 3 | +0.00234 | +0.00232 … +0.00236 | 3 / 3 |
| D0-kl0 | 3 | +0.00234 | +0.00232 … +0.00236 | 3 / 3 |
| D1-kl0.1 | 3 | +0.00232 | +0.00226 … +0.00236 | 3 / 3 |
| D2-kl1 | 5 | +0.00233 | +0.00229 … +0.00236 | 5 / 5 |
| D3-kl1-big | 3 | +0.00236 | +0.00233 … +0.00239 | 3 / 3 |

* `A` BC → PPO, M3b settings (no KL, constant LR, no reward scaling, 40 iterations) plus checkpoint selection; `B` BC → KL-PPO (KL 1, sharpened), no teacher; `C` BC → DAgger only; `D0/D1/D2/D3` DAgger → PPO with KL 0 / 0.1 / 1 (the **frozen recipe**, 20 iterations) / KL 1 with 24 tasks per iteration. The PPO stage is selected (`ppo #n`) in some seeds with a gain of ≤ 6·10⁻⁵ over the DAgger checkpoint — noise. (`A`, `C` and the DAgger variants were measured before the last review round; the later changes — one-step DAgger fit, activation gate, LR schedule over the actor-updating iterations — do not touch their code path.)
* **What this does *not* show.** The held-out tasks are in-distribution (same profile families, parameter ranges and geometry as training); every score runs the production P3 solver's `adaptive` variant (method AdaptiveFDM — the only method the policy steers; subtasks of AdaptiveFEM, M2c, keep the heuristic and are recorded as `models.controller = heuristic`), and after rebasing on M2c the heuristic and policy scores are bit-identical to those before; nothing here says how the policy behaves on other geometries — `PPOPolicyController` hands meshes outside 0.5×–2× of the trained base-cell count to the heuristic. The comparison is about *this* reward: the policy's error is ≈ 2.2× the heuristic's (0.15–0.18 % vs 0.076 %). All of this ran on Node (CPU); the Cloudflare Workflow runs the same stage functions and its smoke run is covered by the integration tests, but the `full` run on Cloudflare has not been executed (coordinator).
* **Cost** of the frozen recipe, one Node process (`ams train ppo --profile full`, includes the validation and test evaluations): 280–352 CPU-s in the last five runs (RSS ≈ 650 MB, because the 96 reference solutions of the test and confirm splits are cached), against ≈ 810 CPU-s for the M3b PPO; DAgger only (3 rounds, 16 tasks, no PPO): 81–93 CPU-s. Measured on Node: an evaluation job of 12 test tasks (reference + policy + heuristic + coarse mesh) ≈ 2.2 s, of 4 validation tasks ≈ 1.2 s. The Workflow's per-step CPU on Cloudflare is not measured yet.

### Reproducing and running it

```bash
pnpm --filter @ams/core build                         # → packages/core/dist/ams.mjs (bin: ams)
# held-out comparison of any model(s) with the heuristic, the oracle and tuned thresholds
ams rl-eval --split test --model policy.json,other.json --margins 0.2,0.4 \
  --oracle '{"refineTol":2e-7,"coarsenRatio":256}' --tuned-heuristic 0.12:0.01 --out report.json
# the frozen recipe, locally (≈ 5 CPU-min); `--config` deep-merges a JSON patch into the PpoConfig
ams train ppo --profile full --seed 1 --out out
ams train ppo --profile full --seed 1 --config '{"klCoef":0.1,"iterations":40}' --out out-sweep
ams train ppo --profile smoke --out out-smoke         # what the integration tests run
```

**Coordinator — the final production training** (nothing was deployed or run on production by this change). After deploying this branch, start a PPO-only `full` run *without* activating it:

```bash
T=$(cat admin-token.txt); U=https://ams.sands.red
curl -s -X POST $U/api/models/train -H "authorization: Bearer $T" -H 'content-type: application/json' \
  -d '{"model":"ppo","profile":"full","seed":1,"source":"synthetic","activate":false}'
curl -s $U/api/training/<runId>      # stage ppo:dagger / ppo:checkpoint / ppo, curves incl. valReward, valDelta, klRef
curl -s $U/api/models/<id>           # metrics.heldOut*, metrics.beatsHeuristic; card.notes states the verdict
```

Activate (`POST $U/api/models/<id>/activate`) — the server refuses with 409 unless `metrics.beatsHeuristic == 1`, i.e. the 95 % CI of the paired reward difference on the untouched 48-task **confirm** split (seeds 300 001–300 048) lies above 0 (`metrics.confirmDeltaCiLo > 0`; the test split is reported next to it as `heldOut*`). Otherwise keep the heuristic (the model stays registered as `ready`; `{"force": true}` overrides, for experiments only). Cross-check with `ams rl-eval --split confirm --model <policy>.json` on the model JSON (`GET /api/models/<id>` for the card; the model file is the R2 blob `models/rl-policy/<version>.json`). Expect `confirmDeltaReward ≈ +0.0026` and `heldOutDeltaReward ≈ +0.0023` (CI ≈ ±0.0003). Look at the Workflow's per-step CPU in the first production run (see "Cost").

## M3g — gradient and reference checks of the TS trainer

The trainer is hand-written (no autodiff library), so two independent checks back it. Both run through the CLI
and are asserted by `tests/gradcheck.int.test.ts`.

### Gradient check (`ams gradcheck`, `ml/gradcheck.ts`)

The analytic gradient — `Mlp.backward` fed with the output gradient of a training loss — is compared with central
finite differences of the *same* forward code on seeded random networks and data, for every parameter, in float64.
The loss functions are the ones the trainers call: `lossAndGrad` (MSE, Huber) of the MLP trainer, and
`actorLossAndGrad`, `criticLossAndGrad`, `classifierLossAndGrad` (`losses.ts`), extracted from `ppo.ts` and
`dagger.ts` for this purpose (same arithmetic: a PPO smoke training gives bit-identical weights before and after the
extraction).

| Group | Checks | What |
|---|---|---|
| MLP regressors | 26 | MSE and Huber (δ = 1) × tanh, relu, silu, identity × 1, 3, 5 hidden layers, plus the linear model (13 → 3) |
| PPO actor | 4 | clipped surrogate (ε = 0.2), entropy bonus, KL(π ‖ π_ref) — each alone, then together with the `defaultPpoConfig` coefficients (0.001, 1); production shape 16 → 32 → 32 → 3 |
| PPO critic | 1 | Huber (δ = 1) value loss, 16 → 32 → 32 → 1 |
| Policy classifier | 2 | class-weighted, label-smoothed cross-entropy of the DAgger fit (smoothing 0.1, weights^0.5) and the BC start (0.2, balanced) |

* **Method.** 4-point central stencil `[8(f(θ+h) − f(θ−h)) − (f(θ+2h) − f(θ−2h))] / 12h`, h = 10⁻³. The objectives
  have kinks (ReLU at 0, Huber at |e| = δ, the clip at r = 1 ± ε): inputs and targets are resampled until each kink is
  ≥ 0.05 from the base point, and every perturbed evaluation is compared with the base point's branch pattern
  (`kinkCrossings`, must be 0). Both sides of every kink are exercised (e.g. 10–15 of 32 PPO samples clipped, Huber
  quadratic and linear elements in every Huber check).
* **Metric.** Per parameter tensor (W₁, b₁, …): max_i |g_i − ĝ_i| / max(|g_i|, |ĝ_i|, 10⁻⁴·max_j |ĝ_j|) — relative,
  except for entries 10⁴× below the check's largest gradient, which are judged by absolute error. Tolerance 10⁻⁶.
* **Result (seed 1, 37 903 parameters).** Worst error 4.5·10⁻⁸ (`classifier/dagger`), median over the checks 4.9·10⁻⁹;
  per group: MLP 2.5·10⁻⁸, PPO actor 1.6·10⁻⁸, critic 8.7·10⁻⁹. Seeds 1–8: worst ≤ 4.5·10⁻⁸. ≈ 5 s on one core.
* **Controls.** A backward pass with the silu derivative on a tanh network gives an error of 2.0, a correct gradient
  scaled by 1 + 10⁻⁵ gives 1.0·10⁻⁵: both fail the check, so it sees errors ten times smaller than its tolerance.

### Reference library: TensorFlow.js (`ams train-trace`, `ml/trace.ts`)

`ams train-trace` runs the production MLP trainer (`createMlpTrainer` + `trainMlpChunk`) on a fixed regression problem
(4 → 16 → 16 → 2, 205 training and 51 validation rows, standardised) with everything pinned down: full-batch Adam
(lr 3·10⁻³, so the shuffling order does not matter), no early stop or learning-rate halving, initial weights rounded to
float32. The test replays it in TensorFlow.js 4.22 (`@tensorflow/tfjs-core` + cpu backend, a devDependency of the tests
only; its autodiff and `tf.train.adam`, `tf.losses.huberLoss` / `meanSquaredError`) from the same weights and compares
the per-epoch losses over 300 epochs:

| Activation + loss | Max relative difference, train / validation curve | Final weights (max \|Δw\| / max \|w\|) | Same with lr × 1.1 (control) |
|---|---|---|---|
| tanh + Huber | 1.5·10⁻⁵ / 1.5·10⁻⁵ | 4.3·10⁻⁶ | 0.19 |
| relu + MSE | 4.3·10⁻⁵ / 8.6·10⁻⁴ | 3.7·10⁻⁴ | 0.14 |
| silu + Huber | 1.8·10⁻⁵ / 1.4·10⁻⁵ | 3.6·10⁻⁶ | 0.22 |

TensorFlow.js computes in float32, so agreement to ≈ 10⁻⁵ is the limit; with ReLU a few units sit close enough to the
kink that float32 rounding switches them, and the paths drift a little more. The asserted tolerances are 10⁻⁴ (smooth)
and 5·10⁻³ (ReLU); a 10 % different learning rate moves the curves by 0.14–0.22, ≥ 28× the loosest tolerance.

### Findings

No gradient bug. One inconsistency, fixed: the PPO critic has always minimised a **Huber (δ = 1)** loss of the
normalised value error (its gradient is clipped to ±1), but the logged `valueLoss` curve was ½e². The curve now logs the
Huber objective (`criticLossAndGrad`). Training is unchanged — weights, rewards and every other curve of a PPO training
are bit-identical — only `valueLoss` reads lower where |e| > 1 (PPO smoke, seed 1, iteration 2: 1.28 before, 0.20 now).
Model files trained before this change keep the ½e² curve; nothing compares the two.

```bash
ams gradcheck --summary                    # exit 1 if a check fails or a control goes unseen; --seed, --h, --margin, --batch, --floor
ams train-trace --activation relu --loss mse --epochs 300 > trace.json
```
