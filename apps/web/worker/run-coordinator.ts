/**
 * RunCoordinator — one Durable Object (SQLite storage) per run.
 *
 * It is the run state machine  queued → running → iterating → succeeded | failed | cancelled  and
 * drives the closed loop X → C(X) → S → U → (R, Z) → E → K of `@ams/core` (`runAdaptive`):
 *
 *  - `start()` stores the request and arms an alarm; the loop runs inside `alarm()` (long wall-clock
 *    budget), so the work is never tied to a client request;
 *  - after every iteration the loop's checkpoint (strategy, calibration, trace …) is written to the
 *    DO's SQLite storage and a watchdog alarm is re-armed: if the isolate is evicted or restarts
 *    mid-run, the alarm fires in the new instance and the loop resumes from the last checkpoint
 *    (`run.resumed`); transient errors are retried, repeated crashes fail the run;
 *  - progress is broadcast as `RunEvent`s over hibernatable WebSockets and stored in `events`
 *    (replayable with `?since=<seq>`);
 *  - iterations, strategies, metrics and the final K = (X, S, Z, E) go to D1, large payloads to R2
 *    (`runs/{id}/…`);
 *  - subtasks execute through a dispatcher: edge (inline / fan-out to separate Worker invocations)
 *    or the browser's Web Worker pool.
 */
import { DurableObject } from "cloudflare:workers";
import {
  type AdaptiveCheckpoint,
  type AdaptiveRun,
  type IterationRow,
  type ProblemSpec,
  runAdaptive,
} from "@ams/core";
import type {
  BrowserTaskResult,
  RunEvent,
  RunEventBody,
  RunOptions,
  RunState,
} from "../shared/api.ts";
import { WORK_BUDGET } from "../shared/budget.ts";
import { createRegistry } from "../shared/registry.ts";
import { BrowserDispatcher, FanOutDispatcher } from "./execution/dispatchers.ts";
import { D1KnowledgeBase } from "./kb/d1-kb.ts";
import { LIMITS } from "./lib/limits.ts";
import { resourcesFor } from "./lib/resources.ts";
import { withRetry } from "./lib/retry.ts";
import { saveIteration, touchRun } from "./run-store.ts";
import type { ModelRefs } from "./training/active-models.ts";
import { runModels } from "./training/run-models.ts";

export type RunStatus = "idle" | RunState;

export interface PingResult {
  ok: true;
  status: RunStatus;
  /** How many pings this object instance's storage has seen (proves SQLite persistence). */
  pings: number;
  storage: "sqlite";
}

/** What `POST /api/runs` hands to the coordinator. */
export interface RunInit {
  runId: string;
  taskId: string;
  spec: ProblemSpec;
  options: RunOptions;
  /** Development-only knobs (ignored unless `MODE` is `development`). */
  debug?: {
    iterationDelayMs?: number;
    browserTimeoutMs?: number;
    /** Fail the terminal D1 write this many times (simulated D1 outage; recovery is retried). */
    failFinalizeTimes?: number;
  };
}

type FinishStatus = "succeeded" | "failed" | "cancelled";

interface FinishInfo {
  outcome: string;
  error?: string;
  simulated?: boolean;
  summary?: unknown;
  result?: unknown;
  efficiency?: unknown;
  iterations?: number;
}

/** The terminal state recorded durably before it is committed to D1. */
interface FinishPayload {
  status: FinishStatus;
  o: FinishInfo;
  at: number;
}

export interface CoordinatorState {
  status: RunStatus;
  lastSeq: number;
  clients: number;
  resumes: number;
}

const TERMINAL: ReadonlySet<string> = new Set<RunStatus>(["succeeded", "failed", "cancelled"]);
const MAX_EVENTS = 4000;
const MAX_CRASHES = 3;
/** How long a browser task published to nobody (no socket attached) waits for a client to show up. */
const UNATTENDED_GRACE_MS = 3000;

export class RunCoordinator extends DurableObject<Env> {
  /** Aborted by `cancel()`; handed to the loop and the inline solvers. */
  private abort: AbortController | undefined;
  private looping = false;
  private browser: BrowserDispatcher | undefined;
  /** Give-up timers of the tickets published while no client was attached (ticket → timer), see `makeDispatcher`. */
  private readonly unattended = new Map<string, ReturnType<typeof setTimeout>>();
  private emitted = 0;

  constructor(ctx: DurableObjectState, env: Env) {
    super(ctx, env);
    ctx.blockConcurrencyWhile(async () => {
      ctx.storage.sql.exec(
        "CREATE TABLE IF NOT EXISTS run_state (key TEXT PRIMARY KEY, value TEXT NOT NULL)",
      );
      ctx.storage.sql.exec(
        "CREATE TABLE IF NOT EXISTS events (seq INTEGER PRIMARY KEY AUTOINCREMENT, ts INTEGER NOT NULL, body TEXT NOT NULL)",
      );
    });
  }

  // ───────────────────────────── storage helpers ─────────────────────────────

  private read(key: string): string | undefined {
    const row = this.ctx.storage.sql
      .exec<{ value: string }>("SELECT value FROM run_state WHERE key = ?", key)
      .toArray()[0];
    return row?.value;
  }

  private write(key: string, value: string): void {
    this.ctx.storage.sql.exec(
      "INSERT INTO run_state (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value",
      key,
      value,
    );
  }

  private init(): RunInit | undefined {
    const raw = this.read("init");
    return raw ? (JSON.parse(raw) as RunInit) : undefined;
  }

  private checkpoint(): AdaptiveCheckpoint | undefined {
    const raw = this.read("checkpoint");
    return raw ? (JSON.parse(raw) as AdaptiveCheckpoint) : undefined;
  }

  private dev(): boolean {
    return this.env.MODE === "development";
  }

  /** How soon a stalled (evicted) run is resumed. */
  private watchdogMs(): number {
    return this.dev() ? 1500 : 20_000;
  }

  // ───────────────────────────── status (M1 surface, kept) ─────────────────────────────

  async getStatus(): Promise<RunStatus> {
    return (this.read("status") as RunStatus | undefined) ?? "idle";
  }

  async setStatus(status: RunStatus): Promise<RunStatus> {
    this.write("status", status);
    return status;
  }

  async ping(): Promise<PingResult> {
    const pings = Number(this.read("pings") ?? "0") + 1;
    this.write("pings", String(pings));
    return { ok: true, status: await this.getStatus(), pings, storage: "sqlite" };
  }

  async state(): Promise<CoordinatorState> {
    const last = this.ctx.storage.sql
      .exec<{ seq: number | null }>("SELECT MAX(seq) AS seq FROM events")
      .toArray()[0];
    return {
      status: await this.getStatus(),
      lastSeq: last?.seq ?? 0,
      clients: this.ctx.getWebSockets().length,
      resumes: Number(this.read("resumes") ?? "0"),
    };
  }

  // ───────────────────────────── events ─────────────────────────────

  private emit(body: RunEventBody): RunEvent {
    const ts = Date.now();
    this.ctx.storage.sql.exec(
      "INSERT INTO events (ts, body) VALUES (?, ?)",
      ts,
      JSON.stringify(body),
    );
    const seq = this.ctx.storage.sql
      .exec<{ id: number }>("SELECT last_insert_rowid() AS id")
      .toArray()[0]?.id as number;
    const runId = this.init()?.runId ?? "";
    const event = { ...body, seq, ts, runId } as RunEvent;
    const text = JSON.stringify(event);
    for (const ws of this.ctx.getWebSockets()) {
      try {
        ws.send(text);
      } catch {
        /* closed socket: the runtime drops it */
      }
    }
    if (++this.emitted % 500 === 0) {
      this.ctx.storage.sql.exec("DELETE FROM events WHERE seq <= ?", seq - MAX_EVENTS);
    }
    return event;
  }

  /** Stored events after `since` (ascending). */
  async events(since = 0, limit = 1000): Promise<RunEvent[]> {
    return this.eventsSince(since, limit);
  }

  private eventsSince(since: number, limit = MAX_EVENTS): RunEvent[] {
    const runId = this.init()?.runId ?? "";
    return this.ctx.storage.sql
      .exec<{ seq: number; ts: number; body: string }>(
        "SELECT seq, ts, body FROM events WHERE seq > ? ORDER BY seq ASC LIMIT ?",
        since,
        limit,
      )
      .toArray()
      .map((r) => ({ ...JSON.parse(r.body), seq: r.seq, ts: r.ts, runId }) as RunEvent);
  }

  // ───────────────────────────── WebSocket (hibernation API) ─────────────────────────────

  override async fetch(request: Request): Promise<Response> {
    if (request.headers.get("Upgrade")?.toLowerCase() !== "websocket") {
      return new Response("expected a WebSocket upgrade", { status: 426 });
    }
    const since = Number(new URL(request.url).searchParams.get("since") ?? "0") || 0;
    const pair = new WebSocketPair();
    const client = pair[0];
    const server = pair[1];
    this.ctx.acceptWebSocket(server);
    // Somebody is listening now. The page that started the run attaches a second or two after its first task was
    // published (it loads the run first) and receives that task in the replay below: its ticket must not be given
    // up `UNATTENDED_GRACE_MS` after the publish while the page is still computing it (the late result would be
    // answered 410 and the task computed twice). From here on it waits like a ticket published to an attached client.
    for (const timer of this.unattended.values()) clearTimeout(timer);
    this.unattended.clear();
    const st = await this.state();
    server.send(JSON.stringify({ type: "hello", status: st.status, lastSeq: st.lastSeq }));
    for (const e of this.eventsSince(since)) server.send(JSON.stringify(e));
    return new Response(null, { status: 101, webSocket: client });
  }

  override async webSocketMessage(ws: WebSocket, message: string | ArrayBuffer): Promise<void> {
    if (typeof message !== "string") return;
    let msg: { type?: string } & Partial<BrowserTaskResult>;
    try {
      msg = JSON.parse(message);
    } catch {
      return;
    }
    if (msg.type === "ping") ws.send(JSON.stringify({ type: "pong", t: Date.now() }));
    else if (msg.type === "subtask.result" && typeof msg.ticket === "string") {
      const accepted = await this.submitResult(msg as BrowserTaskResult);
      ws.send(
        JSON.stringify({ type: "subtask.ack", ticket: msg.ticket, accepted: accepted.accepted }),
      );
    }
  }

  override async webSocketClose(ws: WebSocket, code: number): Promise<void> {
    try {
      ws.close(code === 1005 ? 1000 : code, "closing");
    } catch {
      /* already closed */
    }
  }

  // ───────────────────────────── lifecycle RPC ─────────────────────────────

  /** Stores the run request and arms the alarm that drives the loop. Idempotent. */
  async start(init: RunInit): Promise<{ status: RunStatus }> {
    if (this.read("init")) return { status: await this.getStatus() };
    this.write("init", JSON.stringify(init));
    this.write("status", "queued");
    this.emit({
      type: "run.queued",
      execution: init.options.execution,
      maxIterations: init.options.maxIterations,
    });
    await this.ctx.storage.setAlarm(Date.now());
    return { status: "queued" };
  }

  /** Cooperative cancellation: the loop stops before the next dispatch. */
  async cancel(): Promise<{ status: RunStatus }> {
    const status = await this.getStatus();
    // Already past the point of no return (the terminal D1 write is being retried): nothing to cancel.
    if (status === "idle" || TERMINAL.has(status) || this.read("finalizing")) return { status };
    this.write("cancel", "1");
    this.abort?.abort();
    this.browser?.dispose();
    if (!this.looping) {
      // Not running in this instance (still queued, or evicted): finish it here.
      await this.finish("cancelled", { outcome: "cancelled" });
    }
    return { status: await this.getStatus() };
  }

  /** A subtask result from the browser pool (HTTP or WebSocket). */
  async submitResult(res: BrowserTaskResult): Promise<{ accepted: boolean; reason?: string }> {
    if (!this.browser) return { accepted: false, reason: "no browser work is outstanding" };
    return this.browser.settle(res)
      ? { accepted: true }
      : { accepted: false, reason: "unknown or expired ticket" };
  }

  /** Development only: drops the isolate's memory like an eviction would (the alarm resumes the run). */
  async debugEvict(): Promise<void> {
    if (!this.dev()) throw new Error("debug eviction is only available in development mode");
    this.ctx.abort("debug eviction");
  }

  // ───────────────────────────── the loop ─────────────────────────────

  override async alarm(): Promise<void> {
    const status = await this.getStatus();
    if (status === "idle" || TERMINAL.has(status) || this.looping) return;
    this.looping = true;
    try {
      // A pending terminal write comes first: only the D1 commit is missing, not the computation.
      if (this.read("finalizing")) await this.commitFinish();
      else await this.drive();
    } catch (e) {
      await this.handleCrash(e);
    } finally {
      this.looping = false;
      this.abort = undefined;
      this.browser?.dispose();
      this.browser = undefined;
    }
  }

  private async handleCrash(e: unknown): Promise<void> {
    const message = e instanceof Error ? e.message : String(e);
    console.error("run coordinator crashed", message);
    if (this.read("finalizing")) {
      // The result is final; only its D1 commit failed. `commitFinish` re-armed the alarm with a
      // back-off — keep retrying (it never counts as a crash that fails the run).
      return;
    }
    const crashes = Number(this.read("crashes") ?? "0") + 1;
    this.write("crashes", String(crashes));
    if (crashes >= MAX_CRASHES) {
      await this.finish("failed", { outcome: "failed", error: message });
      return;
    }
    await this.ctx.storage.setAlarm(Date.now() + 500 * crashes);
  }

  private async drive(): Promise<void> {
    const init = this.init();
    if (!init) return;
    const db = this.env.DB;
    const { runId, spec, options } = init;
    const abort = new AbortController();
    this.abort = abort;
    if (this.read("cancel") === "1") abort.abort();

    const cp = this.checkpoint();
    const resumed = (await this.getStatus()) !== "queued";
    if (resumed) this.write("resumes", String(Number(this.read("resumes") ?? "0") + 1));
    this.write("status", "running");
    await withRetry(() => touchRun(db, runId, { status: "running", startedAt: Date.now() }));
    const row = await withRetry(() =>
      db
        .prepare("SELECT complexity, tier FROM tasks WHERE id = ?1")
        .bind(init.taskId)
        .first<{ complexity: number | null; tier: string | null }>(),
    );
    if (resumed) this.emit({ type: "run.resumed", fromIteration: cp?.nextIteration ?? 0 });
    else
      this.emit({
        type: "run.started",
        complexity: row?.complexity ?? null,
        tier: row?.tier ?? null,
      });
    await this.ctx.storage.setAlarm(Date.now() + this.watchdogMs());

    // Learned models of this run (M3b): active registry versions, fixed at the first start and
    // reloaded by id when the run resumes after an eviction. Any failure degrades to the heuristics.
    const storedRefs = this.read("models");
    const models = await runModels(this.env, {
      problem: spec.problem,
      execution: options.execution,
      solver: options.solver,
      ...(storedRefs ? { refs: JSON.parse(storedRefs) as ModelRefs } : {}),
    });
    if (!storedRefs && models.refs) this.write("models", JSON.stringify(models.refs));
    const dispatcher = this.makeDispatcher(init, abort.signal, models.policyJson);
    const kb = new D1KnowledgeBase(db, { taskId: init.taskId, runId });
    const delay = this.dev() ? (init.debug?.iterationDelayMs ?? 0) : 0;
    const pendingRows: IterationRow[] = [];
    const resources = resourcesFor(options.execution, options.browserWorkers);

    const run = await runAdaptive(spec, {
      solvers: createRegistry(options.solver),
      resources,
      kb,
      newKbId: () => `kb-${runId}`,
      dispatcher,
      signal: abort.signal,
      maxIterations: options.maxIterations,
      ...(models.ml ? { ml: models.ml } : {}),
      ...(models.costModel ? { costModel: models.costModel } : {}),
      models: models.labels,
      ...(options.weights ? { weights: options.weights } : {}),
      // Real solvers: bound the work of every strategy before it is dispatched (demo is modelled).
      ...(options.solver === "real" ? { workBudget: WORK_BUDGET } : {}),
      resume: cp,
      onIterationStart: async (info) => {
        // Real parallelism follows the strategy: subtasks run on as many lanes as units were assigned.
        const units = info.resources.reduce((n, r) => n + r.units, 0);
        dispatcher.limitTo(units);
        this.write("status", "iterating");
        await withRetry(() =>
          touchRun(db, runId, { status: "iterating", currentIteration: info.iteration }),
        );
        this.emit({ type: "iteration.start", ...info });
      },
      onSubtask: (e) => {
        this.emit(
          e.phase === "start"
            ? {
                type: "subtask.start",
                iteration: e.iteration,
                attempt: e.attempt,
                subtaskId: e.subtaskId,
                method: e.method,
                resource: e.resource,
                executedOn: e.executedOn,
              }
            : {
                type: "subtask.end",
                iteration: e.iteration,
                attempt: e.attempt,
                subtaskId: e.subtaskId,
                method: e.method,
                resource: e.resource,
                executedOn: e.executedOn,
                ok: e.ok ?? false,
                ...(e.wallMs === undefined ? {} : { wallMs: e.wallMs }),
                ...(e.timing === undefined ? {} : { timing: e.timing }),
                ...(e.error === undefined ? {} : { error: e.error }),
              },
        );
      },
      onIteration: (r) => {
        pendingRows.push(r);
      },
      onCheckpoint: async (next) => {
        for (const r of pendingRows.splice(0)) {
          await withRetry(() => saveIteration(db, runId, r));
          this.emit({ type: "iteration.end", iteration: r.iteration, row: r });
          if (r.correction === "S'" && r.changes.length > 0) {
            this.emit({ type: "strategy.change", iteration: r.iteration, changes: r.changes });
          } else if (r.correction === "U'") {
            this.emit({
              type: "local.correction",
              iteration: r.iteration,
              message: `E → U′: scheduler ${r.schedulerMode}, makespan ${r.timeMs?.toFixed(2)} ms`,
            });
          }
        }
        await this.persistStrategy(runId, init.taskId, next);
        this.write("checkpoint", JSON.stringify(next));
        const latest = next.trace.filter((r) => r.status === "ok").at(-1);
        await withRetry(() =>
          touchRun(db, runId, {
            currentIteration: next.nextIteration,
            ...(latest
              ? {
                  summary: {
                    live: true,
                    strategy: {
                      method: latest.method,
                      h: latest.h,
                      tau: latest.tau ?? null,
                      level: latest.level,
                      tier: latest.tier,
                      subtasks: latest.subtasks,
                      resources: latest.resources,
                      threads: latest.threads,
                      schedulerMode: latest.schedulerMode,
                    },
                    results: {
                      error: latest.error,
                      timeMs: latest.timeMs,
                      criteria: latest.criteria,
                    },
                  },
                  efficiency: next.last?.efficiency,
                }
              : {}),
          }),
        );
        await this.ctx.storage.setAlarm(Date.now() + this.watchdogMs());
        if (delay > 0) await new Promise((r) => setTimeout(r, delay));
      },
    });

    await this.finalize(init, run);
  }

  private makeDispatcher(
    init: RunInit,
    signal: AbortSignal,
    policy?: unknown,
  ): FanOutDispatcher | BrowserDispatcher {
    const { options } = init;
    if (options.execution === "edge") {
      return new FanOutDispatcher(this.env, options.solver, LIMITS.edgeLanes, signal, policy);
    }
    const timeout = this.dev() ? (init.debug?.browserTimeoutMs ?? 45_000) : 45_000;
    this.browser = new BrowserDispatcher({
      env: this.env,
      solver: options.solver,
      workers: Math.min(options.browserWorkers ?? 4, LIMITS.maxBrowserWorkers),
      timeoutMs: timeout,
      signal,
      verifyEvery: 3,
      publish: (task) => {
        // Nobody listening → do not wait the whole timeout for a client that is not there: give the ticket up
        // after a short grace, unless a client attaches in that time (`fetch` then cancels this timer).
        if (this.ctx.getWebSockets().length === 0) {
          this.unattended.set(
            task.ticket,
            setTimeout(() => {
              this.unattended.delete(task.ticket);
              this.browser?.settle({ ticket: task.ticket, ok: false, error: "timeout" });
            }, UNATTENDED_GRACE_MS),
          );
        }
        this.emit({ type: "browser.work", iteration: task.iteration, tasks: [task] });
      },
      onValidation: (m) => console.warn(`run ${init.runId}: ${m}`),
    });
    return this.browser;
  }

  /** Strategy rows S = {m, Θ, L, R} per iteration (one per decision/correction). */
  private async persistStrategy(
    runId: string,
    taskId: string,
    cp: AdaptiveCheckpoint,
  ): Promise<void> {
    const s = cp.prevStrategy;
    if (!s) return;
    const k = cp.nextIteration - 1;
    await withRetry(() =>
      this.env.DB.prepare(
        `INSERT INTO strategies (id, task_id, iteration, method, params, level, resources, source, created_at)
         VALUES (?1,?2,?3,?4,?5,?6,?7,?8,?9)
         ON CONFLICT(id) DO UPDATE SET method=excluded.method, params=excluded.params,
           level=excluded.level, resources=excluded.resources, source=excluded.source`,
      )
        .bind(
          `${runId}:s${k}`,
          taskId,
          k,
          s.method,
          JSON.stringify(s.params),
          s.level,
          JSON.stringify(s.resources),
          s.source,
          Date.now(),
        )
        .run(),
    );
  }

  // ───────────────────────────── finishing ─────────────────────────────

  private async finalize(init: RunInit, run: AdaptiveRun): Promise<void> {
    const cp = this.checkpoint();
    const last = cp?.last;
    const { runId } = init;
    const status: RunState =
      run.status === "cancelled" ? "cancelled" : run.status === "failed" ? "failed" : "succeeded";
    const trace = run.trace;
    const blobs = {
      "result.json": JSON.stringify({
        runId,
        problem: run.problem,
        status,
        outcome: run.status,
        epsilon: run.epsilon,
        simulated: run.simulated,
        solver: init.options.solver,
        summary: run.summary,
        result: last?.result ?? null,
        efficiency: last?.efficiency ?? null,
        strategy: last?.strategy ?? null,
        events: run.events,
        kb: run.kb,
      }),
      "trace.json": JSON.stringify(trace),
    };
    const sizes: Record<string, number> = {};
    for (const [name, body] of Object.entries(blobs)) {
      sizes[name] = body.length;
      await withRetry(() =>
        this.env.BLOBS.put(`runs/${runId}/${name}`, body, {
          httpMetadata: { contentType: "application/json" },
        }),
      );
    }
    await this.finish(status, {
      outcome: run.status,
      // Why a failed run failed: the last problem the loop recorded (work budget, no strategy …).
      ...(status === "failed"
        ? { error: run.trace.at(-1)?.message ?? run.events.at(-1)?.message ?? "run failed" }
        : {}),
      simulated: run.simulated,
      summary: { ...run.summary, strategySwitches: run.strategySwitches, kb: run.kb, blobs: sizes },
      result: last
        ? {
            scalars: last.result.scalars,
            wallTimeMs: last.result.wallTimeMs,
            // Where `wallTimeMs` (Σ of the subtasks' times) and `efficiency.timeMs` come from.
            timing: last.efficiency.timing ?? null,
          }
        : null,
      efficiency: last?.efficiency ?? null,
      iterations: run.iterations,
    });
  }

  /**
   * Terminal transition, in two durable steps so it survives a failing D1:
   *  1. `finalizing` records *what* will be committed (nothing is visible to clients yet);
   *  2. `commitFinish` writes it to D1 and only then flips the coordinator's status to terminal and
   *     broadcasts the terminal event. If step 2 throws, the alarm retries it with a back-off.
   */
  private async finish(status: FinishStatus, o: FinishInfo): Promise<void> {
    if (!this.init()) return;
    this.write("finalizing", JSON.stringify({ status, o, at: Date.now() } satisfies FinishPayload));
    await this.commitFinish();
  }

  /** Writes the pending terminal state to D1; terminal status + event follow only after it landed. */
  private async commitFinish(): Promise<void> {
    const init = this.init();
    const raw = this.read("finalizing");
    if (!init || !raw) return;
    const { status, o, at: now } = JSON.parse(raw) as FinishPayload;
    try {
      await this.commitToD1(init, status, o, now);
    } catch (e) {
      const attempts = Number(this.read("finalize_attempts") ?? "0") + 1;
      this.write("finalize_attempts", String(attempts));
      const base = this.dev() ? 500 : 2000;
      await this.ctx.storage.setAlarm(Date.now() + Math.min(60_000, base * 2 ** (attempts - 1)));
      throw e;
    }
    this.write("status", status);
    this.ctx.storage.sql.exec(
      "DELETE FROM run_state WHERE key IN ('finalizing', 'finalize_attempts')",
    );
    await this.ctx.storage.deleteAlarm();
    if (status === "succeeded") {
      this.emit({ type: "run.done", status, outcome: o.outcome, iterations: o.iterations ?? 0 });
    } else if (status === "failed") {
      this.emit({ type: "run.failed", error: o.error ?? o.outcome });
    } else {
      this.emit({ type: "run.cancelled" });
    }
  }

  private async commitToD1(
    init: RunInit,
    status: FinishStatus,
    o: FinishInfo,
    now: number,
  ): Promise<void> {
    const db = this.env.DB;
    // Development only: simulate a D1 outage on the terminal write (see `RunInit.debug`).
    if (this.dev()) {
      const left = Number(
        this.read("inject_finalize_failures") ?? init.debug?.failFinalizeTimes ?? 0,
      );
      if (left > 0) {
        this.write("inject_finalize_failures", String(left - 1));
        throw new Error("injected D1 failure on the terminal write (development only)");
      }
    }
    await withRetry(() =>
      db.batch([
        db
          .prepare(
            `UPDATE runs SET status = ?1, outcome = ?2, summary = ?3, result = ?4, efficiency = ?5,
               simulated = ?6, error = ?7, finished_at = ?8, heartbeat_at = ?8,
               result_key = ?9, strategy_id = (SELECT id FROM strategies WHERE task_id = ?10 ORDER BY iteration DESC LIMIT 1)
             WHERE id = ?11`,
          )
          .bind(
            status,
            o.outcome,
            o.summary === undefined ? null : JSON.stringify(o.summary),
            o.result === undefined || o.result === null ? null : JSON.stringify(o.result),
            o.efficiency === undefined || o.efficiency === null
              ? null
              : JSON.stringify(o.efficiency),
            o.simulated ? 1 : 0,
            o.error ?? null,
            now,
            status === "succeeded" ? `runs/${init.runId}/result.json` : null,
            init.taskId,
            init.runId,
          ),
        db
          .prepare("UPDATE tasks SET status = ?1, updated_at = ?2 WHERE id = ?3")
          .bind(status === "succeeded" ? "done" : status, now, init.taskId),
      ]),
    );
  }
}
