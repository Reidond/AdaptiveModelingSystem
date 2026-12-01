/**
 * Subtask dispatchers of the run coordinator (Execution Engine + Resource Manager on Cloudflare):
 *
 *  - `InlineDispatcher`  — `edge-cpu` in the coordinating isolate (small tasks, fallbacks);
 *  - `FanOutDispatcher`  — edge "cluster": one Worker invocation per subtask through the `SUBTASKS`
 *    service binding, up to `lanes` in flight, measuring each subtask's duration;
 *  - `BrowserDispatcher` — `browser-cpu`: publishes work on the run's WebSocket, the client's Web
 *    Worker pool posts results back; results are validated and a sample is re-computed on the edge.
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
import { withRetry } from "../lib/retry.ts";
import { runSubtask, type SubtaskCall, type SubtaskReply } from "./subtask-run.ts";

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
    };
  }
}

/** The RPC surface of `SubtaskRunner` as seen through the service binding. */
interface SubtaskRpc {
  run(call: SubtaskCall): Promise<SubtaskReply>;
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
    // A lone subtask (L3, no decomposition) is not worth a fan-out round trip.
    if (req.batchSize <= 1) {
      return this.inline.dispatch(req, hooks);
    }
    const lane = this.free.pop() ?? 0;
    const resource = `edge-cpu#${lane}`;
    try {
      hooks.started(resource);
      const svc = this.env.SUBTASKS as unknown as SubtaskRpc;
      const call = callOf(req, this.solver, this.policy);
      const t0 = Date.now();
      const reply = await withRetry(() => svc.run(call));
      const roundTrip = Date.now() - t0;
      // The callee's own measurement excludes dispatch overhead; fall back to the round trip when
      // the callee's clock did not advance, and never report more than the round trip.
      const own = reply.wallMs > 0 ? reply.wallMs : roundTrip;
      const wallMs =
        this.solver === "demo" ? reply.wallMs : Math.min(own, Math.max(roundTrip, 1e-3));
      return { result: reply.result, wallMs, resource, executedOn: "fanout" };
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
      // The start was already announced when the task was published; run it silently on the edge.
      const out = await this.inline.dispatch(req, { started() {} });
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
    return { result, wallMs, resource, executedOn: "browser" };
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
