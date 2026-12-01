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
   D1: iterations · strategies · metrics · kb_records  │       edge:    inline | fan-out (SUBTASKS service binding → SubtaskRunner)
   R2: runs/{id}/result.json · trace.json              │       browser: `browser.work` events → Web Worker pool → POST /subtasks
                                                       └── checkpoint (SQLite) + watchdog alarm ⇒ resume after eviction
```

## HTTP API

All errors: `{ "error": { "code", "message", "issues?" } }`. Codes: `invalid_json`, `validation_error` (400),
`not_found` (404), `run_not_finished` (409), `ticket_expired` (410), `limit_exceeded` / `not_executable` (422),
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
| `POST /api/runs/:id/subtasks` | browser runs: a subtask result `{ticket, ok, result, wallMs, resource}` |
| `GET /api/experiments`, `/:id` | `t4.1 t4.2 t4.3 t4.4 t4.6 optics scaling`; computed once, cached (D1 row + R2 payload) by id + params + code version; `?refresh=1`, `?full=1`, `?repeat=n` |
| `GET /api/kb`, `GET /api/kb/:id`, `POST /api/kb/neighbours` | paged records (`cursor`), one record, kNN for a spec or X |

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
Development only (`cf dev`): `debug.iterationDelayMs` on `POST /api/runs`, `POST /api/runs/:id/debug/evict`.

## Execution and resources (SPEC §7)

| Resource | Implementation |
|---|---|
| `edge-cpu` | one subtask inline in the coordinator (lone / tiny subtasks) |
| edge "cluster" | fan-out: one RPC per subtask to `SubtaskRunner` through the `SUBTASKS` service binding of the same Worker (separate invocations; ≤ 4 in flight; not reachable from the internet) |
| `browser-cpu` | Web Worker pool (`navigator.hardwareConcurrency`, ≤ 16) in `src/runtime/`; the coordinator publishes `browser.work`, validates every result (schema, problem, finite error) and re-computes every 3rd subtask on the edge (mismatch → edge result); a timeout falls back to the edge (`executedOn: "edge-fallback"`) |
| `browser-gpu` | always unavailable — no WebGPU kernels, numbers are never faked |
| `virtual-cluster` | scaling studies only (`/api/experiments/scaling`), always labelled simulated |

Timing honesty: a Worker's clock only advances at I/O boundaries in production, so `SubtaskRunner` yields to the event
loop before and after each solve and reports the elapsed time between the two reads. Per-iteration `execution.wallMs`
(from the coordinator, around the awaits) is the ground truth; `execution.subtaskMs`/`parallelism` are informational —
under serialized execution (e.g. `cf dev`) a subtask's own time includes queueing. `timeMs` of a row is the planned
makespan of the measured subtask durations on the assigned units (the scheduler's ρ/rebalancing input).

## Abuse protection

* Size caps per problem (`worker/lib/limits.ts`) → `422 limit_exceeded`; `maxIterations ≤ 12`; tolerance ≥ 1e-9.
* Request rate per client IP via the Workers rate-limiting binding (`RL_COMPUTE` 60/min: analyze, decide, kb neighbours;
  `RL_HEAVY` 12/min: runs, experiment cache misses) → `429 rate_limited`.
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
