/**
 * Web Worker of the browser pool: runs one `@ams/core` subtask at a time. Real threads, real
 * clock (`performance.now()` is continuous here, unlike inside a Cloudflare Worker).
 */
import { createRegistry } from "../../shared/registry.ts";
import type { PoolRequest, PoolResponse } from "./protocol.ts";

// The `DOM` lib types `self` as Window; this module is a dedicated worker scope.
const scope = self as unknown as {
  onmessage: ((ev: MessageEvent<PoolRequest>) => void) | null;
  postMessage(message: PoolResponse): void;
};

const registries = new Map<string, ReturnType<typeof createRegistry>>();

scope.onmessage = async (ev) => {
  const m = ev.data;
  if (m.type !== "run") return;
  try {
    let registry = registries.get(m.solver);
    if (!registry) {
      registry = createRegistry(m.solver);
      registries.set(m.solver, registry);
    }
    const solver = registry.get(m.method, m.spec.problem);
    if (!solver) throw new Error(`no solver for ${m.method} on ${m.spec.problem}`);
    const t0 = performance.now();
    const result = await solver.solve(m.spec, m.params, {
      subtask: m.subtask,
      iteration: m.iteration,
      attempt: m.attempt,
      ...(m.maxNodeSteps === undefined ? {} : { maxNodeSteps: m.maxNodeSteps }),
    } as Parameters<typeof solver.solve>[2]);
    const wallMs = m.solver === "demo" ? result.wallTimeMs : performance.now() - t0;
    scope.postMessage({ type: "done", id: m.id, result, wallMs });
  } catch (e) {
    scope.postMessage({
      type: "error",
      id: m.id,
      message: e instanceof Error ? e.message : String(e),
    });
  }
};
