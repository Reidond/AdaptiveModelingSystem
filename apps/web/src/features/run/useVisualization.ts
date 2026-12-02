import type { ModelResult, ProblemSpec, Variant } from "@ams/core";
import { useEffect, useState } from "react";
import type { VizRequest, VizResponse } from "../../runtime/viz.worker.ts";

/** Variants worth plotting per problem: the adaptive result, plus the reference / uniform one to compare against. */
export const VIZ_VARIANTS: Partial<Record<string, Variant[]>> = {
  P1: ["adaptive"],
  P2: ["adaptive"],
  P3: ["adaptive", "reference"],
  P4: ["adaptive"],
  P5: ["adaptive", "uniform"],
};

export type VizState =
  | { status: "idle" }
  | { status: "running" }
  | { status: "done"; outputs: Partial<Record<Variant, ModelResult>> }
  | { status: "error"; message: string };

/**
 * Re-solves `spec` in a dedicated Web Worker (once per spec) for the result charts. Disabled until
 * `enabled` (the run has finished) so it never competes with the run's own subtasks.
 */
export function useVisualization(spec: ProblemSpec | null, enabled: boolean): VizState {
  const [state, setState] = useState<VizState>({ status: "idle" });
  const key = spec ? JSON.stringify(spec) : "";

  // `key` identifies the spec.
  useEffect(() => {
    const variants = spec ? VIZ_VARIANTS[spec.problem] : undefined;
    if (!spec || !enabled || !variants) {
      setState({ status: "idle" });
      return;
    }
    setState({ status: "running" });
    const worker = new Worker(new URL("../../runtime/viz.worker.ts", import.meta.url), {
      type: "module",
    });
    worker.onmessage = (ev: MessageEvent<VizResponse>) => {
      const m = ev.data;
      setState(
        m.type === "done"
          ? { status: "done", outputs: m.outputs }
          : { status: "error", message: m.message },
      );
      worker.terminate();
    };
    worker.onerror = (ev) => {
      setState({ status: "error", message: ev.message });
      worker.terminate();
    };
    const req: VizRequest = { type: "solve", id: 1, spec, variants };
    worker.postMessage(req);
    return () => worker.terminate();
  }, [key, enabled]);

  return state;
}
