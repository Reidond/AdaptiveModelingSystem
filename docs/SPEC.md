# SPEC — Intelligent Adaptive Numerical Modeling System (AMS)

Source of truth: the dissertation in [`docs/thesis/thesis.md`](thesis/thesis.md) (Ukrainian; figures in
`docs/thesis/figures/`). Formulas in the thesis are WMF images that could not be extracted; the
definitions below are reconstructed from the surrounding text and checked against the thesis'
numeric examples where possible. When this file and the thesis disagree, this file wins for
implementation; note the deviation in code comments.

Product name (UI, uk): **Інтелектуальна система адаптивного чисельного моделювання**.
English: *Intelligent Adaptive Numerical Modeling System*. Short code: **AMS**.

## 1. What the product does

A web application that takes a physical/numerical modeling task, analyzes it, estimates its
integral complexity, chooses a computation strategy (numerical method, discretization parameters,
decomposition level, resources) with a hybrid ML + RL decision engine, decomposes the task into
a DAG of subtasks, schedules and runs them in parallel, monitors error/time/resources, adapts the
strategy in a closed loop until the quality criteria are met, and stores everything in a knowledge
base used for later decisions. It also reproduces the thesis' experiments (chapter 4) with real,
live-computed numbers.

Main pipeline (thesis 2.40 / 3.33 / 3.37):

```
X → C(X) → S = {m, Θ, L, R} → U → (R, Z) → E → K
                 ↑______ E → U' (local, scheduler) / E → S' (strategy change) ______|
```

## 2. Notation and domain objects

| Symbol | Meaning | Code type |
|---|---|---|
| X = {x₁..xₙ} | task characteristics (features) | `TaskFeatures` |
| Ω ⊂ ℝᵈ, d∈{1,2,3} | modeling domain | `Domain` |
| A(u,X)=f, B(u)=g | operator equation + boundary/initial conditions | `ProblemSpec` |
| D(Ω,h) | discrete model | `Discretization` |
| M = {FDM, FEM, FVM, BEM, FDTD, TMM, …} | numerical method catalog | `MethodId` |
| Θ = {h, τ, ε, r} | method params: space step, time step, tolerance, resource need | `MethodParams` |
| L = {L₁..L₅} | decomposition levels: physical, math model, method, spatial, resources | `DecompositionLevel` |
| R = {CPU, GPU, Cluster} | resource kinds (see §7 for Cloudflare mapping) | `Resource` |
| S = {m, Θ, L, R} | computation strategy | `Strategy` |
| C(X) ∈ [0,1] | integral complexity | `number` |
| **C** (N×K) | complexity matrix: N subtasks × K criteria | `ComplexityMatrix` |
| G = (V, E) | subtask DAG | `TaskGraph` |
| z_t = (X, C(X), Y, E, L, **C**, R)_t | controller state | `ControlState` |
| Y = f_ML(X') | ML forecast of execution (time, error, memory) | `ExecutionForecast` |
| U | control decision (launch order, params, resource assignment) | `ControlDecision` |
| Π | execution plan (task→resource, order) | `ExecutionPlan` |
| Z | modeling result (fields, spectra, scalars) | `ModelResult` |
| E | efficiency vector (time, utilization, memory, accuracy, criteria met) | `EfficiencyVector` |
| K_i = (X_i, S_i, Z_i, E_i) | knowledge base record | `KnowledgeRecord` |

## 3. Methods and formulas

### 3.1 Objective (2.9) and reward (2.34)
`J = αE + βT + γQ` — minimize (error, time, resource cost; weights α,β,γ ≥ 0, user-adjustable
priorities). Step reward for adaptation: `r = α·ΔE + β·ΔT + γ·ΔQ` where Δ is the *improvement*
(previous − current), so positive = better. RL reward used in training: see §5.2.

### 3.2 Multi-level decomposition (2.11–2.19)
Five levels, each producing alternatives A_i and choosing one:
1. **L₁ physical**: process type, time dependence, nonlinearity, multiphysics, accuracy target → X.
2. **L₂ math model**: candidate models P_i scored `Q(P_i)=f(E_i,T_i,R_i)`, choose argmin.
3. **L₃ method**: score methods (3.3), choose best.
4. **L₄ spatial**: split Ω into subdomains Ω_i with own h_i, τ_i; refine where gradients/complexity
   are high, coarsen where homogeneous. Produces subtasks.
5. **L₅ resources**: per subtask memory, processors, parallelizability, communication intensity →
   resource assignment. Output: DAG G of subtasks with data/time dependencies.

Re-decomposition happens when any level is corrected by the feedback loop (2.41).

### 3.3 Adaptive method selection (2.16, 2.20–2.22)
`F(m) = w_A·A(m) − w_T·T̂(m) − w_R·R̂(m) + w_S·S(m)` (forecast accuracy, time, resource need,
stability; all normalized to [0,1]); choose `m* = argmax F(m)` among methods that are
*executable* for the problem. Re-evaluated after every adaptation step:
`Ψ: (X_t, C(X_t), R) → m_{t+1}`. Different subdomains may get different methods (e.g. FDM in
smooth regions, FEM/adaptive near singularities).

### 3.4 Integral complexity (2.23–2.28)
Features: x₁=N (discrete size), x₂=G (geometric complexity), x₃=H (heterogeneity of medium),
x₄=ν (nonlinearity), x₅=R (available resources). Optional extra features used by the dashboard:
coupling (зв'язність), dimension, multiphysics.

- Normalization: `x̃ᵢ = (xᵢ − xᵢ,min) / (xᵢ,max − xᵢ,min)` (bounds from the task population /
  config; clamp to [0,1]).
- `C(X) = w₁Ñ + w₂G̃ + w₃H̃ + w₄ν̃ − w₅R̃`, `Σwᵢ = 1`, `wᵢ ≥ 0`, clamp result to [0,1].
  (Resources enter with minus: more resources → lower effective complexity.)
- Thresholds (configurable defaults): **C₁ = 0.35, C₂ = 0.65**. The thesis dashboard example
  (nonlinearity 0.75, coupling 0.68, heterogeneity 0.72 → C=0.680 → multi-level, 81 subtasks,
  CPU+GPU) must land in the *intelligent* tier with defaults.
- Recomputed every adaptation iteration `C^(k+1) = F(X^(k+1))`; crossing a threshold switches
  strategy tier automatically.
- Complexity matrix **C** ∈ ℝ^{N×K}: per-subtask criteria values; used for ranking subtasks,
  execution order, and resource allocation.

Strategy tiers (table 2.1):

| Tier | Condition | Strategy |
|---|---|---|
| Low | C < C₁ | **Base**: uniform discretization, sequential execution, classic method, no local adaptation |
| Medium | C₁ ≤ C < C₂ | **Adaptive**: local mesh refinement, adaptive time step, more accurate method, local decomposition |
| High | C ≥ C₂ | **Intelligent**: full multi-level decomposition, parallel execution, subtask→resource distribution, automatic method choice, dynamic resource management |

### 3.5 Decision engine (3.12–3.20)
Stages: generate candidates `{S₁..S_k}` → admissibility `χ(S,z)∈{0,1}` (resources, method
applicability, decomposition limits, accuracy requirement) → pre-rank with ML forecast + KB
neighbours → score `Q(S,z) = Σⱼ wⱼ(z)·qⱼ(S,z)` (normalized criteria; state-dependent weights,
e.g. accuracy-first tasks weight error higher) → `S* = argmax Q` over admissible → `U = Γ(S*, R)`.
If an RL policy is available its proposal is the primary recommendation but still passes χ.
Components (keep these names in code): StateProcessor, StrategyGenerator, ConstraintChecker,
StrategyEvaluator, DecisionSelector, CommandGenerator, FeedbackProcessor.

Correction (3.18): `U_{t+1} = U_t + ΔU` only when criteria fail; ΔU may change m, L, Θ, resource
split.

### 3.6 Scheduler / parallel execution (3.21–3.27)
- DAG `G=(V,A)`; ready set `V_ready = {v : all predecessors done}`.
- Plan `Π = Schedule(G, S*, R)`: assign ready tasks to admissible resources considering expected
  cost (from complexity/ML), resource type and current load (list scheduling, e.g. HEFT-like).
- Utilization `ρⱼ = t_busy,j / T_avail`; rebalance when ρ deviates strongly (never breaking DAG order).
- Modes to compare (chapter 4.4): **static** (fixed partition), **dynamic** (work stealing /
  load-based), **dynamic + ML** (ML cost predictor drives assignment).
- Two-level adaptation (3.27): fast local plan fixes by scheduler (E → U'), strategy change by
  Decision Engine (E → S').

### 3.7 Monitoring and termination (3.31, 3.40)
Efficiency vector E = (time, per-resource utilization, memory, accuracy/error estimate,
convergence, criteria flags). Admissible region E_dop (error ≤ ε, time ≤ budget, memory ≤ limit).
If E ∈ E_dop → finish and store; else choose correction level (U' or S'). Errors never crash the
run: retry, change params, re-distribute resources, or re-decide strategy. Max iterations bound.

### 3.8 Knowledge base (3.34–3.36)
`K_i = (X_i, S_i, Z_i, E_i)` persisted. For a new task, find nearest neighbours in normalized
feature space (kNN, cosine/euclidean) and pass their strategies/outcomes to the Decision Engine as
priors. KB never changes methods by itself.

### 3.9 Metrics (4.1–4.4, 4.7)
- Relative point error `δ = |u_num − u_ref| / |u_ref| · 100%` (fallback to absolute/scaled when
  |u_ref| ≈ 0).
- Discrete L2: `‖e‖₂ = sqrt( (1/N) Σ (u_num − u_ref)² )` (also report relative L2 = ‖e‖₂/‖u_ref‖₂).
- Max error; node count; min/max step; wall time.
- Speedup `S_p = T₁/T_p`; parallel efficiency `E_p = S_p/p`.
- Integral efficiency `η = (E_base/E_adaptive)·(T_base/T_adaptive)` (verified: thesis heat 5.8/1.4 ×
  1/0.13 ≈ 31; wave 6.2/1.45 × 1/0.16 ≈ 26).

## 4. Numerical problem catalog (implement in `packages/core`)

All solvers: pure TypeScript, deterministic, no DOM/Node APIs, typed inputs/outputs, run in a
Worker, a browser Web Worker and Node. Each exposes analytic/reference where available.

Executable methods (the Decision Engine chooses only among these, §3.3; the rest of the catalog M is
listed in every decision report as rejected by χ, with the reason):

| Method | Problems | Notes |
|---|---|---|
| FDM, AdaptiveFDM | P1–P4 | conservative flux-form finite differences; adaptive = dyadic 2:1 mesh (P1–P3) / grid selection (P4) |
| FEM, AdaptiveFEM | P1–P4 | 1D linear Lagrange (P1–P3) and 2D bilinear Q1 (P4) elements, consistent mass (lumped optional), θ-scheme / Newmark; adaptive = h-refinement by an element residual / flux-jump indicator |
| FDTD | P4 | explicit leapfrog |
| TMM | P5 | RCWA reduces to TMM for planar stacks |
| FVM, BEM, RCWA | — | catalog only: the flux-form AdaptiveFDM is already finite-volume-like; BEM needs a Green's function (not for transient heterogeneous diffusion); RCWA = TMM here |

**P1 — 1D diffusion, analytic validation.** `u_t = D u_xx`, x∈[−1,1], u(x,0)=δ(x)
(start from the analytic solution at small t₀ to avoid the delta), D=0.01, report at
t=0.01, 0.05, 0.1 at x ∈ {−1,−0.5,0,0.5,1} + full profiles. Analytic:
`u = (4πDt)^{-1/2} exp(−x²/(4Dt))`. Compare uniform fine (h=0.01, Δt=0.001) vs adaptive.
(Thesis table 4.1 values are not consistent with its stated D; compute real values and show the
thesis' numbers only as "reported in thesis".)

**P2 — 1D diffusion with adaptive mesh (multi-level decomposition demo, 4.5).** Ω=[0,1],
u(0,t)=u(1,t)=0, smooth peaked initial profile (e.g. Gaussian bump centred 0.5), FDM with
adaptive cells: h_min=0.01, h_max=0.1, split threshold η_th=0.05, merge η_low=0.01 (indicator:
normalized local gradient/curvature). Compare uniform h=0.01, uniform h=0.05, adaptive:
nodes, time, max error (thesis table 4.6 shape: adaptive ≈ fine accuracy with 35–70 nodes).

**P3 — 1D heat in heterogeneous medium (RL testbed, 4.3).** `u_t = (k(x) u_x)_x`, L=1, T=1.
Profiles: A two-layer jump at x=0.5; B three-layer (2 interfaces); C `k=1+0.8 sin(6πx)`;
D correlated random noise (seeded). Methods: reference fine uniform (4096 nodes), coarse uniform
(256), adaptive (RL/heuristic Δx). Explicit scheme must respect `α Δt/Δx² ≤ 0.45`; provide an
implicit (Crank–Nicolson / backward Euler) variant so the 4096-node reference stays tractable.
Choose k scale/IC so runs finish in seconds; document choices. Report Nx (effective mean for
adaptive), Δx_min/max, N_t, time, L2 %, max %, speedup vs reference, mean reward.

**P4 — 2D wave in a rectangle, Dirichlet (4.3).** `u_tt + γ u_t = c² Δu`, harmonic pulse
initial condition (e.g. mode sin(πx)sin(πy)) so the analytic damped modal solution exists:
amplitude envelope `e^{−γt/2}`. Report amplitude analytic vs model at t=0.1..0.5 and relative
error (thesis table 4.4 shape).

**P5 — TE multilayer optics (4.2, 4.5).** Normal incidence (0°), λ∈[400,800] nm. Stack:
air n=1.0 → 1.5 (100 nm) → 2.0 (50 nm) → 1.7 (200 nm) → substrate 1.4 (editable). Transfer-matrix
method (TMM; thesis calls the spectral solver "RCWA" with 15 Fourier harmonics — for a planar stack
RCWA reduces to TMM; keep a `harmonics` param in Θ for compatibility). Outputs: T(λ), R(λ),
|E(z,λ)| map (100 depth points/layer configurable), n(z) profile. Adaptive spectral sampling
(refine λ grid near resonances) vs uniform grid comparison (fig 4.14). Rule-based optimization
recommendations JSON (quarter-wave thickness d≈λ/(4n), thicken high-index layer, intermediate
index-matching layer, broadband optimization) — schema as in the thesis example.

**P6 — Parallel performance scenarios (4.4).** Synthetic task graphs: (a) complex domains with
mesh density from h₀ to 0.01h₀ (hot spots), (b) multilayer systems 10–300 layers with parameter
contrasts up to 10⁶, (c) multiphysics (thermal+EM / thermo-mechanical) with heavy "GPU-like"
kernels. Compare static / dynamic / dynamic+ML for p = 1..32 (64): T(p), speedup, efficiency,
load balance, communication imbalance. Real runs on available parallel resources plus a
calibrated **virtual cluster** (discrete-event simulation using measured per-task costs and a
communication model) for p beyond the real resource count. Label simulated numbers as simulated.

## 5. ML / RL components

### 5.1 ML Predictor (3.4–3.5)
`X → preprocessing P → X' → Y = f_ML(X')`. Y = predicted {time, error, memory/nodes} for a
(task, strategy) pair. Model: MLP regressor (5–6 hidden layers is the thesis' sweet spot; fig 4.5
studies depth vs error/time — reproduce this sweep). Preprocessing params are saved with the
model. Trained **on Cloudflare** (TS trainer in a Workflow) on a dataset generated by running the
TS solvers over randomized tasks and strategies, plus knowledge-base records (retraining). Interface: `MLPredictor.predict(X) → Y`; inference in TypeScript from exported
JSON weights (no Python at runtime).

### 5.2 RL controller (3.6–3.11, 4.3)
PPO with MLP actor-critic (thesis: "PPO+MLP", Q/V/Advantage A=Q−V). Task: choose local Δx
(refine / keep / coarsen per cell or a discrete Δx level per region) during time integration of P3
(and optionally P4). State: local gradient/curvature indicators, current Δx, k(x) contrast,
global error estimate, cost so far. Reward: `r = −(α·err + β·cost)` with α=1, β=0.1
(thesis), err = relative L2 vs reference (or a posteriori estimate), cost = normalized node-steps.
Training on Cloudflare (TS PPO in a Workflow, rollouts in parallel Worker invocations, the env is the
production P3 solver itself); policy stored as JSON in R2; inference in TS.
`RLController.select_strategy(state) → strategy`. Decision Engine still validates.

### 5.3 ML scheduler cost model (4.4 "dynamic + ML")
Small regressor predicting subtask runtime from subtask features (size, complexity row of **C**,
method, resource kind) used by the scheduler in dynamic+ML mode.

### 5.4 Fallbacks
Every learned component has a deterministic heuristic fallback (rule-based method scores,
gradient-threshold refinement, load-based dynamic scheduling) so the system works before models
are trained and when a model is missing.

## 6. Architecture (thesis 3.5, mapped)

Layers `A = {L_UI, L_Core, L_AI, L_Compute, L_Storage}`; modules (keep names):
Problem Analyzer, Complexity Estimator, ML Predictor, Decision Engine (+ RL Controller),
Scheduler, Execution Engine, Resource Manager, Result Aggregator, System Monitor, Knowledge Base.

## 7. Cloudflare mapping

| Thesis | Implementation |
|---|---|
| L_UI (Streamlit) | React SPA served by the Worker (static assets) |
| L_Core, L_AI | `packages/core` (TS), running in the Worker and in the browser |
| L_Compute, "CPU" | in-Worker execution for small runs; **browser Web Worker pool** (real threads) |
| "Cluster" | **edge fan-out**: a Durable Object run coordinator dispatches subtasks to parallel Worker invocations; **virtual cluster** DES for large p |
| "GPU" | optional WebGPU kernels in the browser (stretch); otherwise reported as unavailable — never faked |
| L_Storage (SQLite) | **D1** (tasks, strategies, runs, iterations, metrics, KB), **R2** (large result arrays, model weights) |
| Run lifecycle | Durable Object per run (state machine, WebSocket progress) |
| ML/RL training | TS trainer in `@ams/core` run by a Cloudflare Workflow; models in R2, registry in D1 `models`; "retrain from knowledge base" |

## 8. UI requirements

Ukrainian by default, English toggle. Pages:
1. **Dashboard** (thesis fig. Д1): three cards — *Характеристики задачі* (type, dimension, mesh,
   nonlinearity, coupling, heterogeneity, C(X)), *Поточна стратегія* (method, h, τ, ε, level L,
   subtasks, resources, threads), *Результати моделювання* (error, time, convergence, CPU %, GPU %,
   memory %, status) + chart *Динаміка адаптивного обчислювального процесу* (error per iteration
   with tolerance line).
2. **Decomposition view** (Д2): subdomain heatmap with subtask ids and complexity values.
3. **Monitoring** (Д3, Д4): error and time per iteration; resource utilization per iteration.
4. **Adaptation history** (Д5): table iteration / method / h / level L / subtasks / resources /
   error / criteria met.
5. **New task**: choose problem P1–P6 + parameters, priorities α/β/γ, tolerance ε, time budget;
   shows X, C(X), tier and the chosen strategy before running; live progress.
6. **Experiments**: one page per thesis experiment (tables 4.1–4.7, figs 4.1–4.14) computed live,
   with a "reported in thesis" column for reference.
7. **Knowledge base**: browse/search records, neighbours of a task.
8. **ML/RL**: model cards, training curves, depth sweep (fig 4.5), RL mesh dynamics (fig 4.6).
9. **About**: thesis summary, architecture diagram.

## 9. Honesty rules
- Never hardcode thesis result numbers as outputs. Compute; show thesis values only as labelled
  reference.
- Simulated resources (virtual cluster) are labelled as simulated; unavailable GPU shows "n/a".
- Forecast provenance is labelled: `ml` (the trained model), `heuristic` (the deterministic fallback) and
  `anchored` (the fallback of FEM / AdaptiveFEM rescaled to the trained model's level through the FDM twin).
- Document every deviation from the thesis in `docs/DEVIATIONS.md`.
