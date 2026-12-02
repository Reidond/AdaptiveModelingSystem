/**
 * Subtask dispatchers of the run coordinator (Execution Engine + Resource Manager on Cloudflare):
 *
 *  - `InlineDispatcher`  — the demo (synthetic) solver in the coordinating isolate: its durations are
 *    modelled, so nothing is measured;
 *  - `FanOutDispatcher`  — edge "cluster": every real subtask — a lone one included — is one Worker
 *    invocation through the `SUBTASKS` service binding, up to `lanes` in flight. The duration is the
 *    awaited round trip timed here, in the caller (`timing: "edge-roundtrip"`, see `edge-rpc.ts`): a
 *    Worker's clock does not advance during CPU work, so the callee cannot time itself;
 *  - `BrowserDispatcher` — `browser-cpu`: publishes work on the run's WebSocket, the client's Web
 *    Worker pool posts results back (real `performance.now()` there, `timing: "browser"`); results are
 *    validated and a sample is re-computed on the edge.
 */
import {
  type DispatchHooks,
  ModelResultSchema,
  type SubtaskDispatcher,
  type SubtaskDispatchRequest,
  type SubtaskOutcome,
} from "@ams/core";
import type { BrowserTask, BrowserTaskResult, SolverMode } from "../../shared/api.ts";
import { WORK_BUDGET } from "../../shared/budget.ts";
import { subtaskRpc, timedRoundTrip } from "./edge-rpc.ts";
import { runSubtask, type SubtaskCall } from "./subtask-run.ts";

const callOf = (
  req: SubtaskDispatchRequest,
  solver: SolverMode,
  policy?: unknown,
): SubtaskCall => ({
  ...(policy === undefined ? {} : { policy }),
  spec: req.spec,
  method: req.method,
  params: req.params,
  subtask: req.subtask,
  iteration: req.iteration,
  attempt: req.attempt,
  solver,
});

/**
 * Runs the *demo* solver in the coordinating isolate. Its durations are modelled by the synthetic
 * solver (`timing: "simulated"`); a real solver is never run here — its CPU time cannot be measured
 * inside a Worker, so real subtasks go through {@link runOnEdge}.
 */
export class InlineDispatcher implements SubtaskDispatcher {
  readonly concurrency = 1;
  constructor(
    private readonly solver: SolverMode,
    private readonly signal?: AbortSignal,
    private readonly policy?: unknown,
  ) {}

  async dispatch(req: SubtaskDispatchRequest, hooks: DispatchHooks): Promise<SubtaskOutcome> {
    hooks.started("edge-cpu#0");
    const reply = await runSubtask(callOf(req, this.solver, this.policy), this.signal);
    return {
      result: reply.result,
      wallMs: reply.wallMs,
      resource: "edge-cpu#0",
      executedOn: "inline",
      ...(this.solver === "demo" ? { timing: "simulated" as const } : {}),
    };
  }
}

/**
 * One subtask in its own Worker invocation (`SUBTASKS`), timed by the awaited round trip. For a real
 * solver the round trip replaces the callee's own reading (always ≈ 0 in a Worker): it becomes
 * `wallMs`, the result's `wallTimeMs` and `meta.timing`. The demo solver models its own duration.
 */
async function runOnEdge(
  env: Env,
  call: SubtaskCall,
  resource: string,
  executedOn: string,
): Promise<SubtaskOutcome> {
  const { value: reply, ms } = await timedRoundTrip(() => subtaskRpc(env).run(call));
  if (call.solver === "demo") {
    return {
      result: reply.result,
      wallMs: reply.wallMs,
      resource,
      executedOn,
      timing: "simulated",
    };
  }
  return {
    result: {
      ...reply.result,
      wallTimeMs: ms,
      meta: { ...reply.result.meta, timing: "edge-roundtrip" },
    },
    wallMs: ms,
    resource,
    executedOn,
    timing: "edge-roundtrip",
  };
}

export class FanOutDispatcher implements SubtaskDispatcher {
  /** Subtasks in flight: set per iteration to the units the strategy assigned (≤ `lanes`). */
  concurrency: number;
  private readonly free: number[];
  private readonly inline: InlineDispatcher;

  constructor(
    private readonly env: Env,
    private readonly solver: SolverMode,
    private readonly lanes: number,
    signal?: AbortSignal,
    private readonly policy?: unknown,
  ) {
    this.concurrency = lanes;
    this.free = Array.from({ length: lanes }, (_, i) => lanes - 1 - i);
    this.inline = new InlineDispatcher(solver, signal, policy);
  }

  /** Limits parallelism to the units the strategy assigned (1 ≤ units ≤ lanes). */
  limitTo(units: number): void {
    this.concurrency = Math.max(1, Math.min(this.lanes, Math.floor(units)));
  }

  async dispatch(req: SubtaskDispatchRequest, hooks: DispatchHooks): Promise<SubtaskOutcome> {
    // A lone demo subtask (L3, no decomposition) needs no fan-out: its duration is modelled anyway.
    // A real one always goes through the binding — that round trip is the only place its time is measurable.
    if (this.solver === "demo" && req.batchSize <= 1) {
      return this.inline.dispatch(req, hooks);
    }
    const lane = this.free.pop() ?? 0;
    const resource = `edge-cpu#${lane}`;
    try {
      hooks.started(resource);
      return await runOnEdge(this.env, callOf(req, this.solver, this.policy), resource, "fanout");
    } finally {
      this.free.push(lane);
    }
  }
}

interface Pending {
  req: SubtaskDispatchRequest;
  task: BrowserTask;
  resolve: (r: BrowserTaskResult) => void;
  timer: ReturnType<typeof setTimeout>;
}

export interface BrowserDispatcherOptions {
  /** For the edge fallback and the spot checks (real solvers run behind the `SUBTASKS` binding). */
  env: Env;
  solver: SolverMode;
  /** Client pool size = concurrent tasks. */
  workers: number;
  /** Publishes a `browser.work` event to the run's WebSocket subscribers. */
  publish: (task: BrowserTask) => void;
  /** Wait this long for a task result before computing it on the edge instead. */
  timeoutMs: number;
  signal?: AbortSignal;
  /** Re-compute every n-th subtask on the edge and compare (0 = off). */
  verifyEvery?: number;
  onValidation?: (message: string) => void;
}

const num = (v: unknown): number | undefined =>
  typeof v === "number" && Number.isFinite(v) ? v : undefined;

/** Relative agreement of two scalars (1e-6, with an absolute floor for values near zero). */
const close = (a: number, b: number): boolean =>
  Math.abs(a - b) <= 1e-6 * Math.max(Math.abs(a), Math.abs(b)) + 1e-12;

export class BrowserDispatcher implements SubtaskDispatcher {
  /** Tasks outstanding at once: the pool size, limited per iteration to the units assigned. */
  concurrency: number;
  private readonly poolSize: number;
  private readonly pending = new Map<string, Pending>();
  private readonly inline: InlineDispatcher;
  private seq = 0;
  private lane = 0;

  constructor(private readonly opt: BrowserDispatcherOptions) {
    this.poolSize = Math.max(1, opt.workers);
    this.concurrency = this.poolSize;
    this.inline = new InlineDispatcher(opt.solver, opt.signal);
  }

  /** A result posted by the client (HTTP or WebSocket). Returns false for unknown/expired tickets. */
  settle(res: BrowserTaskResult): boolean {
    const p = this.pending.get(res.ticket);
    if (!p) return false;
    clearTimeout(p.timer);
    this.pending.delete(res.ticket);
    p.resolve(res);
    return true;
  }

  /** Abandon every outstanding task (cancel / restart): they resolve as timeouts and fall back. */
  dispose(): void {
    for (const p of [...this.pending.values()]) {
      clearTimeout(p.timer);
      p.resolve({ ticket: p.task.ticket, ok: false, error: "disposed" });
    }
    this.pending.clear();
  }

  hasTicket(ticket: string): boolean {
    return this.pending.has(ticket);
  }

  async dispatch(req: SubtaskDispatchRequest, hooks: DispatchHooks): Promise<SubtaskOutcome> {
    const ticket = `t${++this.seq}-${crypto.randomUUID().slice(0, 8)}`;
    const task: BrowserTask = {
      ticket,
      subtaskId: req.subtask.id,
      iteration: req.iteration,
      attempt: req.attempt,
      method: req.method,
      params: req.params as Record<string, unknown>,
      subtask: req.subtask,
      ...(this.opt.solver === "real" ? { maxNodeSteps: WORK_BUDGET.subtaskNodeSteps } : {}),
    };
    hooks.started("browser-cpu");
    const answer = await new Promise<BrowserTaskResult>((resolve) => {
      const timer = setTimeout(() => {
        this.pending.delete(ticket);
        resolve({ ticket, ok: false, error: "timeout" });
      }, this.opt.timeoutMs);
      this.pending.set(ticket, { req, task, resolve, timer });
      this.opt.publish(task);
    });

    const fallback = async (why: string): Promise<SubtaskOutcome> => {
      this.opt.onValidation?.(`${req.subtask.id}: ${why}; computed on the edge instead`);
      // The start was already announced when the task was published; run it silently on the edge
      // (a real solver behind the binding, timed by its round trip; the demo solver inline).
      const out =
        this.opt.solver === "demo"
          ? await this.inline.dispatch(req, { started() {} })
          : await runOnEdge(
              this.opt.env,
              callOf(req, this.opt.solver),
              "edge-cpu#0",
              "edge-fallback",
            );
      return { ...out, executedOn: "edge-fallback" };
    };
    if (!answer.ok) {
      const silent = ["timeout", "disposed", "undeliverable"]; // no result to learn from → edge
      if (answer.error && !silent.includes(answer.error)) {
        // The client ran the solver and it failed: a genuine solver error, let the loop retry.
        throw new Error(answer.error);
      }
      return fallback(answer.error ?? "no result");
    }
    const parsed = ModelResultSchema.safeParse(answer.result);
    const wallMs = num(answer.wallMs);
    if (!parsed.success || wallMs === undefined || wallMs < 0) {
      return fallback("malformed result");
    }
    const result = parsed.data;
    const error = num(result.scalars.error);
    if (result.problem !== req.spec.problem || error === undefined || error < 0) {
      return fallback("inconsistent result");
    }
    const resource = /^browser-cpu#\d{1,3}$/.test(answer.resource ?? "")
      ? (answer.resource as string)
      : this.nextLane();
    const every = this.opt.verifyEvery ?? 0;
    if (every > 0 && (this.seq + req.iteration) % every === 0) {
      // Spot check: re-compute on the edge and compare the headline scalars.
      const check = await runSubtask(callOf(req, this.opt.solver), this.opt.signal);
      const ref = check.result.scalars;
      for (const key of ["error", "nodes"]) {
        const a = num(result.scalars[key]);
        const b = num(ref[key]);
        if (a !== undefined && b !== undefined && !close(a, b)) {
          return fallback(`verification mismatch on ${key} (${a} vs ${b})`);
        }
      }
    }
    // The pool times the solve with the client's `performance.now()` (continuous there); the demo
    // solver's durations are modelled.
    return {
      result,
      wallMs,
      resource,
      executedOn: "browser",
      timing: this.opt.solver === "demo" ? "simulated" : "browser",
    };
  }

  /** Limits parallelism to the units the strategy assigned (1 ≤ units ≤ pool size). */
  limitTo(units: number): void {
    this.concurrency = Math.max(1, Math.min(this.poolSize, Math.floor(units)));
  }

  private nextLane(): string {
    this.lane = (this.lane + 1) % this.poolSize;
    return `browser-cpu#${this.lane}`;
  }
}
