/**
 * The edge "cluster": the `SUBTASKS` service binding (the `SubtaskRunner` entrypoint of this Worker)
 * and the honest way to time work that runs behind it.
 *
 * A Worker's clock (`Date.now()` / `performance.now()`) only advances at I/O boundaries, so the callee
 * cannot time its own CPU work: its readings around a synchronous solve are 0. The *caller's* clock does
 * advance — when the awaited RPC returns — so the elapsed time between the call and its resolution is the
 * one real duration a Worker can observe. It is the solver CPU plus dispatch overhead (isolate start,
 * serialization), i.e. an upper bound of the solve: `timing: "edge-roundtrip"` everywhere it is reported.
 */
import type { ExperimentResult } from "@ams/core";
import { withRetry } from "../lib/retry.ts";
import type { ExperimentRequest } from "./experiment-run.ts";
import type { SubtaskCall, SubtaskReply } from "./subtask-run.ts";

/** The RPC surface of `SubtaskRunner` as seen through the service binding. */
export interface SubtaskRpc {
  run(call: SubtaskCall): Promise<SubtaskReply>;
  experiment(req: ExperimentRequest): Promise<ExperimentResult>;
}

export const subtaskRpc = (env: Env): SubtaskRpc => env.SUBTASKS as unknown as SubtaskRpc;

/** A measured duration is never reported as exactly 0 (a clock can read the same twice). */
export const MIN_MEASURED_MS = 1e-3;

/**
 * Awaits `call` and returns its value with the caller's elapsed milliseconds. Transient failures are
 * retried; only the attempt that succeeded is timed (back-off waits and failed attempts are not work).
 */
export function timedRoundTrip<T>(call: () => Promise<T>): Promise<{ value: T; ms: number }> {
  return withRetry(async () => {
    const t0 = performance.now();
    const value = await call();
    return { value, ms: Math.max(performance.now() - t0, MIN_MEASURED_MS) };
  });
}
