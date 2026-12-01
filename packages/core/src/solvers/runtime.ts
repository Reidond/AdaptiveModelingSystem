/**
 * Solver runtime helpers: cancellation, progress, timing.
 *
 * Solvers are synchronous number crunchers wrapped in `Promise`s. Cancellation is cooperative:
 * the signal is checked at every progress checkpoint (`checkpoint`) and between time steps, so a
 * pre-aborted signal — or one aborted from inside `onProgress` — stops the run with
 * {@link SolveAbortedError}. Hard cancellation of a runaway run is the caller's job (terminate the
 * Web Worker / drop the Worker request).
 */
import type { ProgressEvent, SolveContext } from "../modules.ts";

export class SolveAbortedError extends Error {
  readonly code = "aborted";
  constructor(reason?: unknown) {
    super(typeof reason === "string" ? reason : "solve aborted");
    this.name = "SolveAbortedError";
  }
}

/** Thrown when a run would exceed `SolveContext.maxNodeSteps` (never retried with a smaller step). */
export class WorkBudgetError extends Error {
  readonly code = "work_budget";
  constructor(message: string) {
    super(message);
    this.name = "WorkBudgetError";
  }
}

/**
 * True for a {@link WorkBudgetError}, also after it crossed an RPC / postMessage boundary
 * (where only name and message survive).
 */
export function isWorkBudgetError(e: unknown): boolean {
  if (!e || typeof e !== "object") return false;
  const err = e as { name?: string; message?: string; code?: string };
  return (
    err.code === "work_budget" ||
    err.name === "WorkBudgetError" ||
    /work budget exceeded/i.test(err.message ?? "")
  );
}

/** Throws {@link WorkBudgetError} when `nodeSteps` exceeds the context's budget (if it has one). */
export function assertWork(ctx: SolveContext, nodeSteps: number, what: string): void {
  const budget = ctx.maxNodeSteps;
  if (budget !== undefined && !(nodeSteps <= budget)) {
    throw new WorkBudgetError(
      `work budget exceeded: ${what} needs ${
        Number.isFinite(nodeSteps) ? nodeSteps.toExponential(2) : "∞"
      } node-steps, the limit is ${budget.toExponential(2)}`,
    );
  }
}

/** Throws {@link SolveAbortedError} when the context's signal is aborted. */
export function throwIfAborted(ctx: SolveContext): void {
  if (ctx.signal?.aborted) throw new SolveAbortedError(ctx.signal.reason);
}

/** Emits a progress event (if a listener is attached), then honours cancellation. */
export function checkpoint(
  ctx: SolveContext,
  fraction: number,
  stage: string,
  scalars?: Record<string, number>,
): void {
  if (ctx.onProgress) {
    const event: ProgressEvent = { fraction: Math.min(1, Math.max(0, fraction)), stage };
    if (scalars) event.scalars = scalars;
    ctx.onProgress(event);
  }
  throwIfAborted(ctx);
}

/** `performance.now` where the platform has it (Node, browsers, Workers), else `Date.now`. */
const platformClock: () => number = (() => {
  const perf = (globalThis as { performance?: { now(): number } }).performance;
  return perf && typeof perf.now === "function" ? () => perf.now() : Date.now;
})();

/** Millisecond clock: the injected `ctx.now`, else the platform's monotonic clock. */
export function clockOf(ctx: SolveContext): () => number {
  return ctx.now ?? platformClock;
}

/** Runs `fn` and returns its value with the elapsed wall time in ms. */
export function timed<T>(ctx: SolveContext, fn: () => T): { value: T; ms: number } {
  const now = clockOf(ctx);
  const t0 = now();
  const value = fn();
  return { value, ms: Math.max(0, now() - t0) };
}

/** Thrown for parameter combinations the solvers cannot run (the CLI maps it to exit code 1). */
export class SolverInputError extends Error {
  readonly code = "invalid_input";
  constructor(message: string) {
    super(message);
    this.name = "SolverInputError";
  }
}
