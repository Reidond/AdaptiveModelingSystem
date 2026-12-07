# Platform (M3a) — runs API, RunCoordinator, execution, knowledge base, limits

The closed loop `X → C(X) → S → U → (R, Z) → E → K` runs on Cloudflare, persisted and observable.
Code: `apps/web/worker/` (Hono routes, Durable Object, dispatchers), `apps/web/src/runtime/`
(browser pool + typed client), `apps/web/shared/` (wire types, solver registry shared by the Worker
and the browser). Numerics and intelligence stay in `@ams/core` (`runAdaptive`).

```
POST /api/runs ─► D1 (task, run row; slot check) ─► RunCoordinator DO (per run id)
                                                       │ alarm()  ─ drives runAdaptive ─┐
   WebSocket /api/runs/:id/ws ◄── events (seq) ◄───────┤                                │
                                                       │   per iteration: Decision Engine → decomposition → dispatch
   D1: iterations · strategies · metrics · kb_records  │       edge:    fan-out (SUBTASKS service binding → SubtaskRunner), timed by the awaited round trip
   R2: runs/{id}/result.json · trace.json              │       browser: `browser.work` events → Web Worker pool → POST /subtasks
                                                       └── checkpoint (SQLite) + watchdog alarm ⇒ resume after eviction
```

## HTTP API

All errors: `{ "error": { "code", "message", "issues?" } }`. Codes: `invalid_json`, `validation_error` (400),
`not_found` (404), `run_not_finished` (409), `ticket_expired` (410), `payload_too_large` (413),
`limit_exceeded` / `not_executable` (422),
`rate_limited` / `too_many_runs` (429, `Retry-After`), `coordinator_unavailable` (503).

| Endpoint | |
|---|---|
| `POST /api/analyze` | ProblemSpec (bare or `{spec}`; `?execution=browser&workers=8&solver=demo`) → X, C(X), tier, complexity matrix, decomposition preview (subdomains, levels), KB neighbours |
| `POST /api/decide` | `{spec, weights?, top?, execution?, solver?}` → S*, U (plan), every candidate with Q, criteria and χ rejections |
| `POST /api/runs` | `{spec, options?: {execution: edge\|browser, solver: real\|demo, maxIterations ≤ 12, weights, browserWorkers}, title?}` → `202 {id, links}` |
| `GET /api/runs`, `GET /api/runs/:id` | list; status, strategy, current iteration, E, task X/C(X)/tier, summary cards |
| `GET /api/runs/:id/iterations` | adaptation-history rows (`IterationRow`: method, h, L, subtasks, resources, error, time, `ratio` observed/forecast, correction `initial\|S'\|U'`, `execution` timings) |
| `GET /api/runs/:id/events?since=` | stored events (HTTP alternative to the socket) |
| `GET /api/runs/:id/result` | Z summary + E + links to R2 blobs (`/blobs/result.json`, `/blobs/trace.json`) |
| `POST /api/runs/:id/cancel` | cooperative cancel (`202`) |
| `GET /api/runs/:id/ws` | WebSocket; `?since=<seq>` replays history first |
| `POST /api/runs/:id/subtasks` | browser runs: a subtask result `{ticket, ok, result, wallMs, resource}` — own bound of 4 MiB (the client posts compact results: scalars, no fields/series, and retries/surfaces non-2xx; `error: "undeliverable"` makes the coordinator compute the task on the edge at once) |
| `GET /api/experiments`, `/:id` | `t4.1 t4.2 t4.3 t4.4 t4.6 optics scaling`; computed once, cached (D1 row + R2 payload) by id + params + code version; `?refresh=1`, `?full=1`, `?repeat=n` |
| `GET /api/kb`, `GET /api/kb/:id`, `POST /api/kb/neighbours` | paged records (`cursor`), one record, kNN for a spec or X |
| `GET /api/kb?after=<createdAt>:<id>` | **live probe** — only the records stored *after* that cursor (the newest record the caller knows; `0:` = all), newest first, in the usual `{records, total, nextCursor}` shape. `limit` is clamped like everywhere (1…100); `problem` filters; `total` still counts the whole (filtered) set, so a caller can check that nothing was missed; `nextCursor` continues below the page with `cursor`, still bounded by `after`. An indexed range scan on `created_at`, empty unless a run stored a record. A malformed cursor → `400 validation_error`. Public; rate limited by its own `RL_LIVE` budget (`429 rate_limited`) |

## Run state machine and events

`queued → running → iterating → succeeded | failed | cancelled`. A loop that ends without E ∈ E_dop after
`maxIterations` is `succeeded` with `outcome: "max-iterations"` (the documented reason); `converged` means
E ∈ E_dop; `failed` = no executable strategy left or repeated coordinator crashes.

Events (`seq` strictly increasing, stored; `hello` is sent first on the socket without `seq`):
`run.queued`, `run.started` | `run.resumed`, `iteration.start`, `subtask.start|end` (resource, executedOn,
wallMs), `iteration.end` (full row), `strategy.change` (E → S′), `local.correction` (E → U′), `browser.work`,
`run.done | run.failed | run.cancelled`.

**Resilience.** The loop runs inside `alarm()`; after every iteration the checkpoint
(`AdaptiveCheckpoint`: strategy, predictor calibration, trace, blocked methods …) is written to the DO's SQLite and a
watchdog alarm is re-armed. If the isolate is evicted/restarted, the alarm fires in the new instance and the loop
resumes at the next iteration (`run.resumed`); iteration rows are idempotent (`UNIQUE(run_id, k)`). Transient
D1/R2/DO errors are retried with back-off (`withRetry`); 3 coordinator crashes fail the run.

**Durable terminal state.** The terminal transition has two steps. `finish` first records the pending terminal state
(`finalizing`: status, outcome, summary …) in the DO's SQLite; `commitFinish` then writes it to D1 and **only after that
landed** sets the terminal status, deletes the alarm and broadcasts `run.done|failed|cancelled`. If the D1 write fails
(after `withRetry`), the alarm re-arms with exponential back-off (capped at 60 s) and retries *only the commit* —
`alarm()` checks `finalizing` before anything else, a finalization failure never counts towards the 3-crash limit, and
until it lands the run stays `iterating` with no result and no terminal event. **Run creation** is one D1 batch (task +
run inserted with the same capacity condition, `INSERT OR IGNORE`, an existing run id counts as success), so a refused
run leaves no orphan task and a retry after a lost response is harmless.

Development only (`cf dev`; ignored in production builds): `debug.iterationDelayMs`, `debug.failFinalizeTimes` (simulated
D1 outage on the terminal write), `debug.repeatCreate` (replays the creation) on `POST /api/runs`, and
`POST /api/runs/:id/debug/evict`.

## Execution and resources (SPEC §7)

| Resource | Implementation |
|---|---|
| `edge-cpu` | the demo (synthetic) solver's lone subtask runs inline in the coordinator; real subtasks never do (their time is only measurable around an RPC) |
| edge "cluster" | fan-out: one RPC per real subtask — a lone one too — to `SubtaskRunner` through the `SUBTASKS` service binding of the same Worker (separate invocations; ≤ 4 in flight; not reachable from the internet); the caller times the round trip (see "Timing honesty") |
| `browser-cpu` | Web Worker pool (`navigator.hardwareConcurrency`, ≤ 16) in `src/runtime/`; the coordinator publishes `browser.work`, validates every result (schema, problem, finite error) and re-computes every 3rd subtask on the edge (mismatch → edge result); a timeout falls back to the edge (`executedOn: "edge-fallback"`). A result is awaited 45 s. A task published while no socket is attached is given up after 3 s instead — unless a client attaches within those 3 s: the page that started the run attaches a second or two after its first task was published and gets it in the replay, and from then on that task waits like any other (its result is accepted, not answered `410 ticket_expired`) |
| `browser-gpu` | always unavailable — no WebGPU kernels, numbers are never faked |
| `virtual-cluster` | scaling studies only (`/api/experiments/scaling`), always labelled simulated |

### Timing honesty (M3c)

A Worker's clock (`Date.now()`/`performance.now()`) only advances at I/O boundaries in production, so CPU work *inside*
a Worker cannot be timed there (yielding to the event loop does not move it). What the system measures, and how every
number says where it comes from (`timing`, `core/src/timing.ts`):

| `timing` | Meaning | Where it appears |
|---|---|---|
| `edge-roundtrip` | the coordinator's clock around the awaited `SUBTASKS` RPC: solver CPU **plus dispatch overhead** (isolate start, serialization) — an upper bound of the solve, the only real duration a Worker can observe | real edge subtasks: `subtask.end.timing` / `wallMs`, `IterationRow.execution.timing`, `efficiency.timing`, `GET …/result` → `result.timing`, `summary.results.timing`; experiment `wallTimeMs` (`wallTimeSource`) |
| `browser` | `performance.now()` in a client Web Worker (continuous clock) | browser-pool subtasks |
| `work-model` | not a clock reading: measured node-steps (field-map points for optics) × the calibrated constants `WORK_MS`; speedups/efficiencies are ratios of work | per-run times of `/api/experiments` tables (`ExperimentColumn.timing`, result `timing`) |
| `node` | the process clock (CLI, tests, local dispatcher) | `ams run`, `ams experiment` |
| `simulated` | modelled durations (demo solver, virtual cluster) | demo runs, `/api/experiments/scaling` |

Runs: every real subtask — a lone one too — is one RPC (`executedOn: "fanout"`, `edge-cpu#n`), timed in the caller; the
round trip is the subtask's `wallMs`, replaces the result's `wallTimeMs` (Σ over subtasks = `Z.wallTimeMs`) and feeds the
scheduler (`E.timeMs` = makespan of those durations). A mixed iteration (browser results with edge fallbacks) reports
`timing: "mixed"`. Per-iteration `execution.wallMs` (coordinator clock around the awaits) is the ground truth for a
whole iteration; `execution.subtaskMs`/`parallelism` are informational — under serialized execution (e.g. `cf dev`) a
subtask's round trip includes queueing. A cancelled run stops between subtasks (the RPC is not interruptible).

Experiments: `/api/experiments/:id` is computed in a `SubtaskRunner.experiment` invocation (same binding); its own
compute time is the awaited round trip (`wallTimeMs`, `wallTimeSource: "edge-roundtrip"`), and the per-run times in its
tables use the work model (`timing: "work-model"`, deterministic, so the cache key — id, params, code version —
fully determines the payload). `cf dev` has a continuous clock; the black-box tests (`tests/timing.int.test.ts`) pin
labels and `> 0`, never speedups or absolute values.

## Abuse protection

* Size caps on **every parameter that sizes an allocation or a loop** (`worker/lib/limits.ts`), checked on the
  normalized spec by analyze, decide, runs and kb neighbours → `422 limit_exceeded` naming the parameter: cell/grid
  counts (P1 `uniform.h`, `adaptive.hMin`; P2 `uniformSteps`; P3 `referenceNodes`, `coarseNodes` — it also sizes the
  reference boundary-trace table —, `uniformNodes`, finest adaptive cells; P4 `grid`, aspect ratio, adaptive grid), time
  steps and node-steps (CFL-limited for explicit schemes; P4 from `c`), array lengths (times, probes, pulse centres,
  layers, processors), the P5 field map (samples × layers × depth points) and spectral/noise mode counts;
  `maxIterations ≤ 12`; tolerance ≥ 1e-9; JSON bodies ≤ 64 KiB (`413`; browser subtask results 4 MiB) — counted
  *while streaming* from the request body (chunked uploads have no `Content-Length`; a declared oversize is refused
  early), never buffered past the limit; P5 optical constants (n, κ, thicknesses, wavelengths and the optical depth
  2π·κ·d/λ ≤ 300) are bounded so the transfer-matrix products cannot overflow. Independently of the caps, a real solver
  whose solution or reference is NaN/∞ fails (`not finite`) instead of reporting error 0.
* **Work budget — bounds what is actually dispatched** (`shared/budget.ts`: 4·10⁸ node-steps per subtask, 1.5·10⁹ per
  iteration; node-steps = Σ nodes × time steps). The analyzer derives its own time step τ from the stability limit
  (P1/P2 `0.4h²/D`, P3 CFL on k_max, P4 `0.7h/(c√2)`) and the subtask solvers run with that Θ.τ, so a coefficient such as
  `D = 1e10` would otherwise multiply the work without touching any size parameter. Three layers: (1) the up-front caps
  include the physical coefficients (`D`, `contrast`, `kScale`, `c`, `γ`) and the reference-mesh work `nodes × T/τ` from the
  analyzer's own model (422); (2) `runAdaptive({ workBudget })` rejects, before anything is dispatched, a strategy whose
  decomposition plans more than the budget (it counts as a failed strategy — the engine decides again; the method is not
  blocked; a run in which no iteration produced a result ends `failed` with the reason); (3) every real solver receives
  `SolveContext.maxNodeSteps` and throws `WorkBudgetError` — up front from the projected `nodes × steps`, and while
  marching — when its real work would exceed it (never retried with a smaller τ). The same budget applies in the browser
  pool (`BrowserTask.maxNodeSteps`). CLI: `ams run --work-budget n`, `ams subtask --max-node-steps n`.
* Request rate per client IP via the Workers rate-limiting binding (`RL_COMPUTE` 60/min: analyze, decide, kb neighbours;
  `RL_HEAVY` 12/min: runs, experiment cache misses; `RL_LIVE` 120/min: the `GET /api/kb?after=` probe that open pages
  poll — a separate budget, so open tabs never use up the compute one) → `429 rate_limited`.
* Active runs: ≤ 8 globally and ≤ 2 per client (hashed IP), enforced atomically in D1 (`INSERT … SELECT … WHERE count <`);
  a run without heartbeat for 5 min stops counting.
* Experiments are cached; cache misses are rate limited and de-duplicated in flight.

## Knowledge base (D1)

`D1KnowledgeBase` implements `KnowledgeStore`/`KnowledgeBase`: SQL prefilter (same problem, `PREFILTER = 64` records on each
side of C(X) via the `(problem, complexity)` index), then Euclidean ranking on the normalized feature vector in the Worker
(same metric as the in-memory KB). Every new run asks it for priors (Decision Engine, iterations 0–1) and stores K = (X, S, Z, E)
as `kb-<runId>` when it finishes.

## Tests

`tests/platform.int.test.ts` (HTTP + WebSocket, black box; `pnpm test:int`, `E2E_BASE_URL` for a deployed URL — tests that need
the development hooks skip themselves there) and `e2e/debug-run.spec.ts` (Playwright: browser-mode run on `/debug/run`).
