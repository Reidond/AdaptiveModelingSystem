import { type UseQueryResult, useQuery } from "@tanstack/react-query";
import type { ProfileKind, ProfileMap, ProfileRequest, ProfileResponse } from "./profiles-types.ts";

let nextId = 1;

/** Runs one profile computation in a fresh, short-lived Web Worker. */
export function computeProfiles<K extends ProfileKind>(kind: K): Promise<ProfileMap[K]> {
  return new Promise((resolve, reject) => {
    if (typeof Worker === "undefined") {
      reject(new Error("Web Workers are not available"));
      return;
    }
    const worker = new Worker(new URL("./profiles.worker.ts", import.meta.url), {
      type: "module",
    });
    const id = nextId++;
    const done = () => worker.terminate();
    worker.onmessage = (ev: MessageEvent<ProfileResponse>) => {
      if (ev.data.id !== id) return;
      done();
      if (ev.data.ok) resolve(ev.data.data as ProfileMap[K]);
      else reject(new Error(ev.data.message));
    };
    worker.onerror = (ev) => {
      done();
      reject(new Error(ev.message || "profile worker failed"));
    };
    const request: ProfileRequest = { id, kind };
    worker.postMessage(request);
  });
}

/**
 * Solution profiles for the figures, computed once per session in a Web Worker. Deterministic, so the
 * result never goes stale.
 */
export function useProfiles<K extends ProfileKind>(kind: K): UseQueryResult<ProfileMap[K], Error> {
  return useQuery<ProfileMap[K], Error>({
    queryKey: ["experiment-profiles", kind],
    queryFn: () => computeProfiles(kind),
    staleTime: Number.POSITIVE_INFINITY,
    gcTime: Number.POSITIVE_INFINITY,
    retry: false,
    refetchOnWindowFocus: false,
  });
}
