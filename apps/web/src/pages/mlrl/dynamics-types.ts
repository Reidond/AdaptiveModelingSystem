/**
 * Shapes exchanged with the mesh-dynamics Web Worker (`dynamics.worker.ts`): problem P3 solved with the
 * adaptive variant under two Δx controllers — the deterministic heuristic and the bundled PPO policy.
 *
 * No API endpoint serves these series (`/api/experiments/t4.3` carries the table only), so the page
 * recomputes them in the browser with the very same `@ams/core` solver; nothing here is a thesis number.
 */

export interface Curve {
  x: number[];
  y: number[];
}

export type P3ProfileId = "A" | "B" | "C" | "D";
export type ControllerKind = "heuristic" | "policy";

/** Scalars of one adaptive run (all computed; `null` when the solver did not report one). */
export interface RunScalars {
  /** Mean number of cells over the run. */
  Nx: number | null;
  NxMax: number | null;
  NxMin: number | null;
  dxMin: number | null;
  dxMax: number | null;
  /** Time steps. */
  Nt: number | null;
  remeshes: number | null;
  /** Relative L2 error against the 4096-cell reference, in percent. */
  l2ErrorPercent: number | null;
  maxErrorPercent: number | null;
  /** Node-steps of the reference divided by those of this run. */
  costRatio: number | null;
}

export interface ControllerRun {
  kind: ControllerKind;
  /** `meta.controller` of the solver result (e.g. `ppo:ppo-smoke`, or the heuristic's id). */
  controller: string | null;
  /** Number of cells over time: x = t, y = cells. */
  nodes: Curve;
  /** Cell size at T at the cell centres. */
  dx: Curve;
  /** Final solution at the nodes. */
  u: Curve;
  scalars: RunScalars;
}

export interface MeshProfile {
  id: P3ProfileId;
  /** The 4096-cell reference u(x, T), thinned for plotting. */
  reference: Curve;
  heuristic: ControllerRun;
  policy: ControllerRun;
}

export interface MeshDynamicsData {
  profiles: MeshProfile[];
  policy: {
    /** `false` when the bundled policy could not be loaded and the heuristic stood in. */
    active: boolean;
    warning: string | null;
    /** Cell decisions handed to the heuristic because the mesh was outside the trained range. */
    outOfRangeCalls: number;
  };
}

export type DynamicsRequest = { id: number };
export type DynamicsResponse =
  | { id: number; ok: true; data: MeshDynamicsData }
  | { id: number; ok: false; message: string };
