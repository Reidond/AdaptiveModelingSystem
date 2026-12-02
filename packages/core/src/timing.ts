/**
 * Where a reported time comes from (SPEC §9: every shown number states its provenance).
 *
 * A Cloudflare Worker's clock (`Date.now()` / `performance.now()`) only advances at I/O boundaries,
 * so CPU work *inside* a Worker is not measurable there. Times therefore carry a source:
 *
 *  - `node`           — the process clock around the solve (CLI, tests, local dispatcher): a real duration;
 *  - `browser`        — `performance.now()` inside a client Web Worker (continuous clock): a real duration;
 *  - `edge-roundtrip` — the run coordinator's clock around the awaited `SUBTASKS` RPC: solver CPU plus
 *                       dispatch overhead (isolate start, serialization). An upper bound of the solve, and the
 *                       only real duration a Worker can observe, because its clock advances when the call returns;
 *  - `work-model`     — not a clock reading: `node-steps × c + c₀` with the calibrated constants of
 *                       `WORK_MS` (`ml/datasets.ts`); ratios of such times are ratios of work, not of seconds;
 *  - `simulated`      — modelled durations of the synthetic solver / virtual cluster (always labelled simulated).
 */
import type { ProblemId } from "./problems.ts";

export const TIMING_SOURCES = [
  "node",
  "browser",
  "edge-roundtrip",
  "work-model",
  "simulated",
] as const;
export type TimingSource = (typeof TIMING_SOURCES)[number];

/** The source of an aggregate of times: one of the sources, or `mixed` when they differ. */
export type AggregateTiming = TimingSource | "mixed";

/** True for a source that is a clock reading (a measured duration), false for model/simulation. */
export const isMeasured = (source: AggregateTiming): boolean =>
  source === "node" || source === "browser" || source === "edge-roundtrip";

/** Common source of several times (`mixed` when they differ); `undefined` when none is labelled. */
export function combineTiming(
  sources: Iterable<TimingSource | undefined>,
): AggregateTiming | undefined {
  let out: AggregateTiming | undefined;
  for (const s of sources) {
    if (s === undefined) continue;
    if (out === undefined) out = s;
    else if (out !== s) return "mixed";
  }
  return out;
}

// ───────────────────────────── work model ─────────────────────────────

/**
 * ms per unit of work (and a fixed overhead) of the work-based time model, per kernel and variant.
 * The unit is a node-step (Σ over time steps of the node count) for the finite-difference kernels
 * and a field-map point (samples × layers × depth points) for the optical transfer-matrix solver.
 * Calibrated against wall times measured in Node (docs/DEVIATIONS.md); never a clock reading.
 */
export const WORK_MS = {
  diffusion: { uniform: 1.6e-5, adaptive: 2.5e-5, overhead: 0.05 },
  wave: { uniform: 6e-6, adaptive: 3.7e-5, overhead: 0.05 },
  optics: { uniform: 1.4e-4, adaptive: 3.0e-4, overhead: 0.05 },
} as const;

/** `work × c + c₀` for a problem (P4 wave, P5 optics, every other problem diffusion) in ms. */
export function workMs(problem: ProblemId, adaptive: boolean, work: number): number {
  const k = problem === "P4" ? WORK_MS.wave : problem === "P5" ? WORK_MS.optics : WORK_MS.diffusion;
  return work * (adaptive ? k.adaptive : k.uniform) + k.overhead;
}
