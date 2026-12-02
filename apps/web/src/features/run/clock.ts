/**
 * Where a time reading comes from decides how the UI may present it.
 *
 *  - `browser`   — real `performance.now()` of the Web Worker pool: a measured duration.
 *  - `edge`      — measured inside a Cloudflare Worker, whose clock does not advance during CPU work (production
 *                  readings are always ≈ 0): never shown as a duration, the work (mesh nodes) is shown instead.
 *  - `simulated` — the demo solver / virtual cluster: numbers are simulated and labelled as such.
 */
import type { IterationRow } from "@ams/core";
import type { RunDetail } from "../../../shared/api.ts";

export type ClockSource = "browser" | "edge" | "simulated";

/** A reading below this is under the clock resolution (a frozen Worker clock reports 1e-6 … 1e-3 ms). */
export const CLOCK_FLOOR_MS = 0.01;

/** The clock of a whole run, from its declared execution mode. */
export function runClock(run: Pick<RunDetail, "execution" | "solver" | "simulated">): ClockSource {
  if (run.simulated || run.solver === "demo") return "simulated";
  return run.execution === "browser" ? "browser" : "edge";
}

/** The clock of one iteration: a browser run whose subtasks fell back to the edge has edge timings there. */
export function rowClock(
  row: Pick<IterationRow, "execution">,
  run: Pick<RunDetail, "execution" | "solver" | "simulated">,
): ClockSource {
  const base = runClock(run);
  if (base !== "browser") return base;
  const on = row.execution ? Object.keys(row.execution.executedOn) : [];
  return on.every((k) => k === "browser") ? "browser" : "edge";
}

/** The clock of a set of iterations: `edge` as soon as one iteration was timed there. */
export function rowsClock(
  rows: readonly Pick<IterationRow, "execution">[],
  run: Pick<RunDetail, "execution" | "solver" | "simulated">,
): ClockSource {
  const base = runClock(run);
  if (base !== "browser") return base;
  return rows.every((r) => rowClock(r, run) === "browser") ? "browser" : "edge";
}

/** Work done by an iteration: the mesh nodes it solved on (Σ over subdomains). The hardware-independent measure. */
export const iterationWork = (row: Pick<IterationRow, "meshNodes">): number => row.meshNodes;
