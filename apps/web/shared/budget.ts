/**
 * Work budget of dispatched subtasks, in node-steps (Σ over time steps of the node count; one
 * node-step ≈ 15–50 ns in the JavaScript solvers). Shared by the Worker (planning guard in the
 * adaptive loop, `SubtaskRunner`) and the browser pool, so both enforce the same bound.
 *
 * A strategy that would dispatch more is rejected before anything runs; a subtask whose real work
 * overshoots its plan is stopped by the solver itself (`SolveContext.maxNodeSteps`). That bounds
 * CPU whatever coefficients drive the stability-limited time step (D, k, c …).
 */
export const WORK_BUDGET = {
  /** One subtask: ≈ 10 s of solver CPU, far below the Worker limit in `cloudflare.config.ts`. */
  subtaskNodeSteps: 4e8,
  /** All subtasks of one iteration. */
  iterationNodeSteps: 1.5e9,
} as const;
