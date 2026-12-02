import { type UseQueryResult, useQuery } from "@tanstack/react-query";
import type { DynamicsRequest, DynamicsResponse, MeshDynamicsData } from "./dynamics-types.ts";

let nextId = 1;

/** Runs the P3 mesh-dynamics computation in a fresh, short-lived Web Worker. */
export function computeMeshDynamics(): Promise<MeshDynamicsData> {
  return new Promise((resolve, reject) => {
    if (typeof Worker === "undefined") {
      reject(new Error("Web Workers are not available"));
      return;
    }
    const worker = new Worker(new URL("./dynamics.worker.ts", import.meta.url), {
      type: "module",
    });
    const id = nextId++;
    worker.onmessage = (ev: MessageEvent<DynamicsResponse>) => {
      if (ev.data.id !== id) return;
      worker.terminate();
      if (ev.data.ok) resolve(ev.data.data);
      else reject(new Error(ev.data.message));
    };
    worker.onerror = (ev) => {
      worker.terminate();
      reject(new Error(ev.message || "mesh-dynamics worker failed"));
    };
    const request: DynamicsRequest = { id };
    worker.postMessage(request);
  });
}

/**
 * P3 under the heuristic and the bundled PPO controller, for the four k(x) profiles. Deterministic, so
 * it is computed once per session and never goes stale.
 */
export function useMeshDynamics(): UseQueryResult<MeshDynamicsData, Error> {
  return useQuery<MeshDynamicsData, Error>({
    queryKey: ["mlrl", "mesh-dynamics"],
    queryFn: computeMeshDynamics,
    staleTime: Number.POSITIVE_INFINITY,
    gcTime: Number.POSITIVE_INFINITY,
    retry: false,
    refetchOnWindowFocus: false,
  });
}
