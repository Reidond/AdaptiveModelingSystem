/**
 * Executes one subtask with the registry's solver and measures its duration.
 *
 * Workers' clocks only advance at I/O boundaries (Spectre mitigation), so a synchronous solver
 * measures 0 ms with `performance.now()` around it. `tick()` yields to the event loop (a timer
 * turn), which refreshes the clock; reading it before and after gives the real elapsed time
 * (± the timer turn). Locally (`cf dev`) the clock is continuous and `tick` is just a yield.
 */
import {
  type MethodId,
  type MethodParams,
  type ModelResult,
  PPOPolicyController,
  type ProblemSpec,
  type Subtask,
} from "@ams/core";
import type { SolverMode } from "../../shared/api.ts";
import { WORK_BUDGET } from "../../shared/budget.ts";
import { createRegistry } from "../../shared/registry.ts";

/** Everything a subtask invocation needs (JSON-serializable; also the browser pool's input). */
export interface SubtaskCall {
  spec: ProblemSpec;
  method: MethodId;
  params: MethodParams;
  subtask: Subtask;
  iteration: number;
  attempt: number;
  solver: SolverMode;
  /** Edge P3 runs with an explicitly active policy: its model JSON (rebuilt into the Δx controller). */
  policy?: unknown;
}

export interface SubtaskReply {
  result: ModelResult;
  /** Elapsed milliseconds around the solve. */
  wallMs: number;
}

export const tick = (): Promise<void> => new Promise((resolve) => setTimeout(resolve, 0));

const registries = new Map<SolverMode, ReturnType<typeof createRegistry>>();

export async function runSubtask(call: SubtaskCall, signal?: AbortSignal): Promise<SubtaskReply> {
  let registry = registries.get(call.solver);
  if (!registry) {
    registry = createRegistry(call.solver);
    registries.set(call.solver, registry);
  }
  const solver = registry.get(call.method, call.spec.problem);
  // The policy only steers P3 adaptive meshes; an invalid model degrades to the heuristic controller.
  const dxController =
    call.policy !== undefined && call.spec.problem === "P3"
      ? PPOPolicyController.fromJson(call.policy)
      : undefined;
  if (!solver) throw new Error(`no solver for ${call.method} on ${call.spec.problem}`);
  await tick();
  const t0 = Date.now();
  const result = await solver.solve(call.spec, call.params, {
    subtask: call.subtask,
    iteration: call.iteration,
    attempt: call.attempt,
    ...(signal ? { signal } : {}),
    ...(dxController ? { dxController } : {}),
    // Real solvers refuse (WorkBudgetError) a subtask whose work would exceed the budget.
    ...(call.solver === "real" ? { maxNodeSteps: WORK_BUDGET.subtaskNodeSteps } : {}),
  } as Parameters<typeof solver.solve>[2]);
  await tick();
  const elapsed = Date.now() - t0;
  // Demo (synthetic) solvers model their own duration; real solvers are measured.
  const wallMs = call.solver === "demo" ? result.wallTimeMs : Math.max(elapsed, 0);
  return { result, wallMs };
}
