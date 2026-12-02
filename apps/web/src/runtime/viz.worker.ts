/**
 * Web Worker for the result visualisations of the run page: re-solves a run's ProblemSpec with the
 * production solvers (`@ams/core`, the same numerical code the edge and the browser pool run) and
 * returns the full results — profiles, spectra, fields — that the coordinator's aggregated result
 * does not keep (it only stores scalars).
 */
import { type ModelResult, type ProblemSpec, solveProblem, type Variant } from "@ams/core";

export interface VizRequest {
  type: "solve";
  id: number;
  spec: ProblemSpec;
  variants: Variant[];
}

export type VizResponse =
  | { type: "done"; id: number; outputs: Partial<Record<Variant, ModelResult>> }
  | { type: "error"; id: number; message: string };

// The `DOM` lib types `self` as Window; this module is a dedicated worker scope.
const scope = self as unknown as {
  onmessage: ((ev: MessageEvent<VizRequest>) => void) | null;
  postMessage(message: VizResponse): void;
};

scope.onmessage = async (ev) => {
  const m = ev.data;
  if (m.type !== "solve") return;
  try {
    const outputs: Partial<Record<Variant, ModelResult>> = {};
    for (const variant of m.variants) {
      outputs[variant] = (await solveProblem(m.spec, { variant, compare: false })).result;
    }
    scope.postMessage({ type: "done", id: m.id, outputs });
  } catch (e) {
    scope.postMessage({
      type: "error",
      id: m.id,
      message: e instanceof Error ? e.message : String(e),
    });
  }
};
