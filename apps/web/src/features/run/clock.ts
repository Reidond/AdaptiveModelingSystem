/**
 * Where a time reading comes from decides how the UI presents it (SPEC §9: a modelled number is never presented as
 * measured). The source is the `timing` label the API puts on every timed value (M3c):
 *
 *  - `edge-roundtrip` — the run coordinator's clock around the awaited service-binding call of a subtask: a real
 *                       duration, but solver CPU **plus dispatch overhead** (an upper bound of the solve);
 *  - `browser`        — real `performance.now()` of the client's Web Worker pool;
 *  - `node`           — the process clock of the CLI (never produced by the Worker API);
 *  - `mixed`          — an aggregate of browser results and edge fallbacks;
 *  - `simulated`      — the demo solver / virtual cluster: modelled durations;
 *  - `work-model`     — calibrated node-steps × constant: not a clock reading (experiment tables);
 *  - `untimed`        — no label and no trustworthy reading: a run stored before M3c, whose Worker clock was frozen
 *                       (readings ≈ 0). Never shown as a duration — the work (mesh nodes) is shown instead.
 */
import type { IterationRow } from "@ams/core";
import type { RunDetail } from "../../../shared/api.ts";

export type ClockSource =
  | "edge-roundtrip"
  | "browser"
  | "node"
  | "mixed"
  | "simulated"
  | "work-model"
  | "untimed";

/** Sources a time badge can name (everything but `untimed`, which has no time to label). */
export type TimingLabel = Exclude<ClockSource, "untimed">;

/** A reading below this is under the clock resolution (a frozen Worker clock reports 1e-6 … 1e-3 ms). */
export const CLOCK_FLOOR_MS = 0.01;

type RunKind = Pick<RunDetail, "execution" | "solver" | "simulated">;

/** The label of an API `timing` field, or `null` for a missing or unknown one (`unmeasured`, a legacy payload …). */
export function clockOfTiming(timing: string | null | undefined): TimingLabel | null {
  switch (timing) {
    case "edge-roundtrip":
    case "browser":
    case "node":
    case "mixed":
    case "simulated":
    case "work-model":
      return timing;
    default:
      return null;
  }
}

/**
 * The clock of one iteration: its own `execution.timing` label when the API sent one. Rows stored before M3c carry
 * none: a browser run whose subtasks all ran in the pool has real `performance.now()` times there, everything else
 * that ran on the edge was timed by a frozen Worker clock (`untimed`).
 */
export function rowClock(row: Pick<IterationRow, "execution">, run: RunKind): ClockSource {
  if (run.simulated || run.solver === "demo") return "simulated";
  const labelled = clockOfTiming(row.execution?.timing);
  if (labelled) return labelled;
  if (run.execution !== "browser") return "untimed";
  const on = row.execution ? Object.keys(row.execution.executedOn) : [];
  return on.length > 0 && on.every((k) => k === "browser") ? "browser" : "untimed";
}

/**
 * The clock of a set of iterations: their common clock, `mixed` when labelled sources differ. A successful iteration
 * without a trustworthy time (`untimed`) makes the whole series `untimed`: its frozen-clock reading must not be
 * plotted next to measured ones. Failed iterations have no times and are skipped.
 */
export function rowsClock(
  rows: readonly Pick<IterationRow, "execution" | "status">[],
  run: RunKind,
): ClockSource {
  let out: ClockSource | undefined;
  for (const r of rows) {
    if (r.status !== "ok") continue;
    const c = rowClock(r, run);
    if (c === "untimed") return "untimed";
    if (out === undefined) out = c;
    else if (out !== c) return "mixed";
  }
  return out ?? (run.simulated || run.solver === "demo" ? "simulated" : "untimed");
}

/** Work done by an iteration: the mesh nodes it solved on (Σ over subdomains). The hardware-independent measure. */
export const iterationWork = (row: Pick<IterationRow, "meshNodes">): number => row.meshNodes;
