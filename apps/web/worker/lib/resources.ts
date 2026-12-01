/** Resource inventory R of a run per execution mode (SPEC §7). */
import { defaultResources, type Resource } from "@ams/core";
import type { ExecutionMode } from "../../shared/api.ts";
import { LIMITS } from "./limits.ts";

/**
 * - `edge`: `edge-cpu` with `edgeLanes` units = the fan-out "cluster" (separate Worker invocations);
 *   browser resources are unavailable.
 * - `browser`: `browser-cpu` = the client's Web Worker pool (`navigator.hardwareConcurrency`);
 *   the edge CPU stays available to the coordinator only for fallback, so it is not offered to the
 *   Decision Engine.
 * `browser-gpu` is always unavailable (no WebGPU kernels yet — never faked); the virtual cluster is
 * simulated and is only used by the scaling studies.
 */
export function resourcesFor(mode: ExecutionMode, browserWorkers = 4): Resource[] {
  const cores = mode === "edge" ? LIMITS.edgeLanes : Math.max(1, Math.min(browserWorkers, 16));
  const base = defaultResources({ cores });
  return base.map((r) => {
    if (r.id === "edge-cpu") {
      return mode === "edge"
        ? { ...r, label: "Edge fan-out (Worker invocations)", capacity: LIMITS.edgeLanes }
        : { ...r, available: false };
    }
    if (r.id === "browser-cpu") {
      return mode === "browser" ? { ...r, capacity: cores } : { ...r, available: false };
    }
    return r;
  });
}
