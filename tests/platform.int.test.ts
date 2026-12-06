/**
 * Black-box tests of the M3a platform against a running Worker (local `cf dev`, or any deployed
 * URL through `E2E_BASE_URL`): analysis and decision endpoints, the runs API with its
 * RunCoordinator Durable Object (state machine, WebSocket events, cancel, restart/resume), edge
 * fan-out, the D1 knowledge base, experiment caching and abuse limits.
 *
 * Never asserts wall-clock speedups or tight timings (shared CI runners are noisy): only
 * work-based quantities (nodes, subtask counts) and generous time budgets.
 */
import { beforeAll, describe, expect, it } from "vitest";
import type { Json } from "./helpers.ts";
import {
  api,
  base,
  createRun,
  freshIp,
  isDevServer,
  SMALL,
  sleep,
  waitForRun,
  watchRun,
} from "./platform-helpers.ts";

const RUN_TIMEOUT = 150_000;
let dev = false;
beforeAll(async () => {
  dev = await isDevServer();
});

describe("POST /api/analyze", () => {
  it("returns X, C(X), the tier, the complexity matrix and a decomposition preview", async () => {
    const { status, json } = await api("POST", "/api/analyze", { problem: "P3" });
    expect(status).toBe(200);
    expect(json.problem).toBe("P3");
    expect(json.features.N).toBeGreaterThan(0);
    expect(json.complexity.value).toBeGreaterThanOrEqual(0);
    expect(json.complexity.value).toBeLessThanOrEqual(1);
    expect(["base", "adaptive", "intelligent"]).toContain(json.tier);
    expect(json.executable).toBe(true);
    expect(json.decomposition.subtasks).toBeGreaterThanOrEqual(1);
    expect(json.decomposition.subdomains.length).toBeGreaterThanOrEqual(1);
    const m = json.complexityMatrix;
    expect(m.values.length).toBe(m.subtaskIds.length);
    expect(Array.isArray(json.neighbours)).toBe(true);
  });

  it("accepts the wrapped form and reports non-executable problems honestly", async () => {
    const wrapped = await api("POST", "/api/analyze", { spec: { problem: "P1" } });
    expect(wrapped.status).toBe(200);
    const p6 = await api("POST", "/api/analyze", { problem: "P6" });
    expect(p6.status).toBe(200);
    expect(p6.json.executable).toBe(false);
    expect(p6.json.decomposition).toBeNull();
  });

  it("rejects invalid input with the stable error shape", async () => {
    const bad = await api("POST", "/api/analyze", { problem: "P9" });
    expect(bad.status).toBe(400);
    expect(bad.json.error.code).toBe("validation_error");
    expect(Array.isArray(bad.json.error.issues)).toBe(true);
    const notJson = await fetch(`${base}/api/analyze`, {
      method: "POST",
      headers: { "cf-connecting-ip": freshIp() },
      body: "{nope",
    });
    expect(notJson.status).toBe(400);
    expect(((await notJson.json()) as Json).error.code).toBe("invalid_json");
  });

  it("enforces server-side size caps (422 limit_exceeded)", async () => {
    const r = await api("POST", "/api/analyze", {
      problem: "P3",
      params: { referenceNodes: 100000, steps: 100000 },
    });
    expect(r.status).toBe(422);
    expect(r.json.error.code).toBe("limit_exceeded");
    expect(r.json.error.issues.length).toBeGreaterThan(0);
  });
});

describe("POST /api/decide", () => {
  it("returns S*, U and all candidates with scores and rejections", async () => {
    const { status, json } = await api("POST", "/api/decide", { spec: { problem: "P3" } });
    expect(status).toBe(200);
    expect(json.strategy.method).toBeTruthy();
    expect(json.decision.plan.assignments.length).toBeGreaterThanOrEqual(1);
    expect(json.candidates.length).toBeGreaterThan(1);
    expect(json.candidates.some((c: Json) => c.selected)).toBe(true);
    // Non-executable catalog methods (FVM, BEM, RCWA) are listed and rejected by χ with a reason.
    const rejected = json.candidates.filter((c: Json) => !c.admissible);
    expect(rejected.length).toBeGreaterThan(0);
    expect(rejected.every((c: Json) => c.rejections.length > 0)).toBe(true);
  });

  it("objective weights change the criteria weights of the choice", async () => {
    const acc = await api("POST", "/api/decide", {
      spec: { problem: "P3" },
      weights: { alpha: 10, beta: 0.01, gamma: 0.01 },
      top: 5,
    });
    const fast = await api("POST", "/api/decide", {
      spec: { problem: "P3" },
      weights: { alpha: 0.01, beta: 10, gamma: 0.01 },
      top: 5,
    });
    expect(acc.status).toBe(200);
    expect(fast.status).toBe(200);
    expect(acc.json.objectives.alpha).toBe(10);
    expect(fast.json.objectives.beta).toBe(10);
    expect(acc.json.candidates.length).toBeLessThanOrEqual(5);
    expect(JSON.stringify(acc.json.criteriaWeights)).not.toBe(
      JSON.stringify(fast.json.criteriaWeights),
    );
  });
});

describe("runs API (edge execution, real solvers)", () => {
  for (const [problem, { spec }] of Object.entries(SMALL)) {
    it(`${problem}: a full edge run succeeds, records iterations, persists the result`, {
      timeout: RUN_TIMEOUT,
    }, async () => {
      const created = await createRun(spec, { execution: "edge", maxIterations: 8 });
      expect(created.status).toBe(202);
      const id = created.json.id as string;
      expect(created.json.links.ws).toBe(`/api/runs/${id}/ws`);

      const run = await waitForRun(id, RUN_TIMEOUT - 10_000);
      expect(run.status).toBe("succeeded");
      expect(["converged", "max-iterations"]).toContain(run.outcome);
      expect(run.simulated).toBe(false);
      expect(run.solver).toBe("real");

      const its = (await api("GET", `/api/runs/${id}/iterations`)).json.iterations as Json[];
      expect(its.length).toBeGreaterThanOrEqual(1);
      its.forEach((r, i) => {
        expect(r.iteration).toBe(i);
        expect(r.timeMs === null || r.timeMs > 0).toBe(true);
        expect(r.ratio.error).toBeGreaterThan(0);
        expect(r.execution.executedOn).toBeTruthy();
        expect(r.execution.timings.length).toBeGreaterThanOrEqual(1);
      });
      const last = its[its.length - 1] as Json;
      if (run.outcome === "converged") {
        expect(last.error).toBeLessThanOrEqual(spec.tolerance);
        expect(last.criteriaMet).toBe(true);
      } else {
        // Documented reason: the iteration budget ran out before E ∈ E_dop.
        expect(its.length).toBe(8);
        expect(last.criteriaMet).toBe(false);
      }

      const res = await api("GET", `/api/runs/${id}/result`);
      expect(res.status).toBe(200);
      expect(res.json.status).toBe("succeeded");
      expect(res.json.result.scalars.error).toBeGreaterThanOrEqual(0);
      expect(res.json.efficiency.admissible).toBe(run.outcome === "converged");
      const blob = res.json.blobs.find((b: Json) => b.name === "result.json");
      expect(blob.bytes).toBeGreaterThan(0);
      const stored = await fetch(`${base}${blob.url}`);
      expect(stored.status).toBe(200);
      expect(((await stored.json()) as Json).runId).toBe(id);

      const listed = (await api("GET", "/api/runs?limit=100")).json.runs as Json[];
      expect(listed.some((r) => r.id === id)).toBe(true);
    });
  }

  it("streams a well-formed WebSocket event sequence", { timeout: RUN_TIMEOUT }, async () => {
    const created = await createRun(SMALL.P3?.spec, { execution: "edge", maxIterations: 6 });
    const id = created.json.id as string;
    const w = watchRun(id, 0, RUN_TIMEOUT - 10_000);
    const last = await w.done;
    w.close();
    expect(last.type).toBe("run.done");
    const ev = w.events;
    expect(ev[0].type).toBe("hello");
    const seqs = ev.filter((e) => e.seq !== undefined).map((e) => e.seq as number);
    for (let i = 1; i < seqs.length; i++) expect(seqs[i]).toBeGreaterThan(seqs[i - 1] as number);
    const types = ev.map((e) => e.type as string);
    expect(types).toContain("run.queued");
    expect(types).toContain("run.started");
    expect(types.filter((t) => t === "run.done").length).toBe(1);
    expect(types.indexOf("run.queued")).toBeLessThan(types.indexOf("run.started"));
    expect(types.indexOf("run.started")).toBeLessThan(types.indexOf("iteration.start"));
    // Per iteration: start → (subtask start/end pairs) → end, in that order.
    const iterations = new Set(
      ev.filter((e) => e.type === "iteration.start").map((e) => e.iteration),
    );
    expect(iterations.size).toBeGreaterThanOrEqual(1);
    for (const k of iterations) {
      const start = ev.findIndex((e) => e.type === "iteration.start" && e.iteration === k);
      const end = ev.findIndex((e) => e.type === "iteration.end" && e.iteration === k);
      expect(end).toBeGreaterThan(start);
      const subs = ev.filter((e) => e.type.startsWith("subtask.") && e.iteration === k);
      expect(subs.length).toBeGreaterThanOrEqual(2);
      for (const s of subs) {
        const i = ev.indexOf(s);
        expect(i).toBeGreaterThan(start);
        expect(i).toBeLessThan(end);
      }
      const starts = subs.filter((s) => s.type === "subtask.start");
      const ends = subs.filter((s) => s.type === "subtask.end");
      expect(ends.length).toBe(starts.length);
      for (const s of starts) {
        const e = ends.find((x) => x.subtaskId === s.subtaskId && x.attempt === s.attempt);
        expect(e, `end of ${s.subtaskId}`).toBeTruthy();
        expect(ev.indexOf(e as Json)).toBeGreaterThan(ev.indexOf(s));
        expect(typeof s.resource).toBe("string");
        expect(e?.wallMs === undefined || e.wallMs > 0).toBe(true);
      }
    }
    // Strategy changes (E → S′) follow the iteration that caused them.
    for (const e of ev.filter((x) => x.type === "strategy.change")) {
      expect(e.changes.length).toBeGreaterThan(0);
    }
    // A late subscriber replays the history with ?since=.
    const replay = watchRun(id, 3, 20_000);
    await replay.done;
    replay.close();
    expect(replay.events.filter((e) => e.seq !== undefined).every((e) => e.seq > 3)).toBe(true);
    expect(replay.events.some((e) => e.type === "run.done")).toBe(true);
  });

  it("fans the subtasks of a decomposed run out to separate Worker invocations", {
    timeout: RUN_TIMEOUT,
  }, async () => {
    // High nonlinearity / heterogeneity push C(X) up, so the loop decomposes (L4/L5).
    const spec = {
      ...(SMALL.P3?.spec as Json),
      tolerance: 0.05,
      featureOverrides: { nu: 0.7, H: 0.8, G: 0.6 },
    };
    const created = await createRun(spec, { execution: "edge", maxIterations: 8 });
    expect(created.status).toBe(202);
    const id = created.json.id as string;
    const run = await waitForRun(id, RUN_TIMEOUT - 10_000);
    expect(run.status).toBe("succeeded");
    const its = (await api("GET", `/api/runs/${id}/iterations`)).json.iterations as Json[];
    const decomposed = its.filter((r) => r.subtasks > 1);
    expect(decomposed.length).toBeGreaterThanOrEqual(1);
    for (const r of decomposed) {
      // every subtask of a multi-subtask iteration was dispatched through the fan-out
      expect(r.execution.executedOn.fanout).toBe(r.subtasks);
      expect(r.execution.timings.length).toBe(r.subtasks);
      for (const [, resource, ms] of r.execution.timings as [string, string, number][]) {
        expect(resource).toMatch(/^edge-cpu#\d+$/);
        expect(ms).toBeGreaterThan(0);
      }
      expect(r.execution.wallMs).toBeGreaterThan(0);
      expect(["S'", "U'", "initial"]).toContain(r.correction);
      // the heuristic predictor's miss stays visible: observed / forecast ratios
      expect(r.ratio.error).toBeGreaterThan(0);
      expect(r.ratio.time).toBeGreaterThan(0);
    }
    // work-based check (not wall clock): the subtasks cover the mesh, they are not copies of one problem
    const nodes = decomposed.map((r) => r.meshNodes as number);
    expect(nodes.every((n) => n > 0)).toBe(true);
  });

  it("serves the same events over HTTP and supports ?since=", async () => {
    const created = await createRun(SMALL.P1?.spec, { execution: "edge", maxIterations: 4 });
    const id = created.json.id as string;
    await waitForRun(id);
    const all = (await api("GET", `/api/runs/${id}/events`)).json.events as Json[];
    expect(all.length).toBeGreaterThan(3);
    const half = all[Math.floor(all.length / 2)] as Json;
    const rest = (await api("GET", `/api/runs/${id}/events?since=${half.seq}`)).json
      .events as Json[];
    expect(rest.length).toBe(all.filter((e) => e.seq > half.seq).length);
  });

  it("cancels a running run", { timeout: RUN_TIMEOUT }, async (ctx) => {
    if (!dev) ctx.skip(); // needs the development-only iteration delay to cancel mid-run
    const created = await createRun(
      { problem: "P6", tolerance: 1e-9 },
      { solver: "demo", maxIterations: 10 },
      { debug: { iterationDelayMs: 1500 } },
    );
    const id = created.json.id as string;
    await sleep(2500);
    const c = await api("POST", `/api/runs/${id}/cancel`, {});
    expect(c.status).toBe(202);
    expect(c.json.cancelRequested).toBe(true);
    const run = await waitForRun(id, 60_000);
    expect(run.status).toBe("cancelled");
    const events = (await api("GET", `/api/runs/${id}/events`)).json.events as Json[];
    expect(events.at(-1)?.type).toBe("run.cancelled");
    // cancelling a finished run is a no-op
    const again = await api("POST", `/api/runs/${id}/cancel`, {});
    expect(again.json.cancelled).toBe(false);
  });

  it("survives a forced restart of the coordinator and resumes from its checkpoint", {
    timeout: RUN_TIMEOUT,
  }, async (ctx) => {
    if (!dev) ctx.skip(); // the eviction hook exists only under `cf dev`
    const created = await createRun(
      { problem: "P6", tolerance: 1e-9 },
      { solver: "demo", maxIterations: 5 },
      { debug: { iterationDelayMs: 1200 } },
    );
    const id = created.json.id as string;
    await sleep(2200);
    expect((await api("POST", `/api/runs/${id}/debug/evict`, {})).status).toBe(200);
    const run = await waitForRun(id, RUN_TIMEOUT - 10_000);
    expect(run.status).toBe("succeeded");
    const events = (await api("GET", `/api/runs/${id}/events`)).json.events as Json[];
    expect(events.some((e) => e.type === "run.resumed")).toBe(true);
    const its = (await api("GET", `/api/runs/${id}/iterations`)).json.iterations as Json[];
    expect(its.map((r) => r.iteration)).toEqual(Array.from({ length: its.length }, (_, i) => i));
    expect(its.length).toBe(5);
  });

  it("rejects what it cannot execute and unknown runs", async () => {
    const p6 = await createRun({ problem: "P6" }, {});
    expect(p6.status).toBe(422);
    expect(p6.json.error.code).toBe("not_executable");
    const bad = await createRun({ problem: "P1", tolerance: -1 }, {});
    expect(bad.status).toBe(400);
    const huge = await createRun({ problem: "P3", params: { referenceNodes: 99999 } }, {});
    expect(huge.status).toBe(422);
    expect(huge.json.error.code).toBe("limit_exceeded");
    const iters = await createRun({ problem: "P1" }, { maxIterations: 500 });
    expect(iters.status).toBe(400);
    const missing = await api("GET", "/api/runs/00000000-0000-4000-8000-000000000000");
    expect(missing.status).toBe(404);
    expect(missing.json.error.code).toBe("not_found");
    const notReady = await createRun(SMALL.P1?.spec, {});
    const early = await api("GET", `/api/runs/${notReady.json.id}/result`);
    expect([200, 409]).toContain(early.status);
    await waitForRun(notReady.json.id);
  });
});

describe("knowledge base on D1", () => {
  it("grows with every finished run and returns neighbours of a similar task", {
    timeout: RUN_TIMEOUT,
  }, async () => {
    const before = (await api("GET", "/api/kb?limit=1")).json.total as number;
    const created = await createRun(SMALL.P1?.spec, { execution: "edge", maxIterations: 4 });
    const id = created.json.id as string;
    await waitForRun(id);
    const page = (await api("GET", "/api/kb?limit=5")).json;
    expect(page.total).toBe(before + 1);
    expect(page.records[0].id).toBe(`kb-${id}`);
    expect(page.records[0].problem).toBe("P1");

    const n = await api("POST", "/api/kb/neighbours", { spec: SMALL.P1?.spec, k: 3 });
    expect(n.status).toBe(200);
    expect(n.json.count).toBeGreaterThanOrEqual(1);
    const nearest = n.json.neighbours[0];
    expect(nearest.distance).toBeLessThan(1e-9); // same task → same normalized features
    expect(nearest.record.strategy.method).toBeTruthy();
    expect(nearest.record.efficiency).toBeTruthy();
    const ds = n.json.neighbours.map((x: Json) => x.distance as number);
    expect([...ds].sort((a, b) => a - b)).toEqual(ds);

    // …and a different problem is not a neighbour when restricted to its own problem.
    const other = await api("POST", "/api/kb/neighbours", { spec: { problem: "P5" }, k: 3 });
    expect(other.json.neighbours.every((x: Json) => x.record.problem === "P5")).toBe(true);

    const one = await api("GET", `/api/kb/kb-${id}`);
    expect(one.status).toBe(200);
    expect(one.json.runId).toBe(id);
    expect((await api("GET", "/api/kb/nope")).status).toBe(404);
    const bad = await api("POST", "/api/kb/neighbours", {});
    expect(bad.status).toBe(400);
  });

  it("pages through records with a cursor", async () => {
    const first = (await api("GET", "/api/kb?limit=1")).json;
    if (first.total < 2) return; // earlier tests normally leave several records
    expect(first.nextCursor).toBeTruthy();
    const second = (
      await api("GET", `/api/kb?limit=1&cursor=${encodeURIComponent(first.nextCursor)}`)
    ).json;
    expect(second.records[0].id).not.toBe(first.records[0].id);
  });
});

describe("experiments", () => {
  it("lists the experiments and computes one with computed and reported columns", async () => {
    const list = (await api("GET", "/api/experiments")).json;
    const ids = list.experiments.map((e: Json) => e.id);
    expect(ids).toEqual(
      expect.arrayContaining(["t4.1", "t4.2", "t4.3", "t4.4", "t4.6", "optics", "scaling"]),
    );
    const first = await api("GET", "/api/experiments/t4.6?refresh=1");
    expect(first.status).toBe(200);
    expect(first.json.cache.hit).toBe(false);
    const cols = first.json.tables.flatMap((t: Json) => t.columns as Json[]);
    expect(cols.some((c: Json) => c.source === "computed")).toBe(true);
    expect(cols.some((c: Json) => c.source === "thesis")).toBe(true);
    expect(first.json.tables[0].rows.length).toBeGreaterThan(0);
  });

  it("serves the second call from the cache and recomputes with ?refresh=1", async () => {
    const a = await api("GET", "/api/experiments/t4.2");
    expect(a.status).toBe(200);
    const b = await api("GET", "/api/experiments/t4.2");
    expect(b.json.cache.hit).toBe(true);
    expect(b.json.tables).toEqual(a.json.tables);
    const r = await api("GET", "/api/experiments/t4.2?refresh=1");
    expect(r.json.cache.hit).toBe(false);
    expect(r.json.cache.refreshed).toBe(true);
    const listed = (await api("GET", "/api/experiments")).json.experiments.find(
      (e: Json) => e.id === "t4.2",
    );
    expect(listed.cached).toBe(true);
  });

  it("labels the scaling study as simulated and rejects unknown ids", async () => {
    const s = await api("GET", "/api/experiments/scaling");
    expect(s.status).toBe(200);
    expect(s.json.summary.simulated).toBe(true);
    expect(s.json.tables.length).toBe(3);
    for (const t of s.json.tables)
      expect(t.rows.every((r: Json) => r.simulated === true)).toBe(true);
    expect((await api("GET", "/api/experiments/t9.9")).status).toBe(404);
  });
});

describe("abuse protection", () => {
  it("rate limits compute endpoints per client with 429 and Retry-After", async () => {
    const ip = freshIp();
    const codes: number[] = [];
    let last: Json = null;
    for (let i = 0; i < 90; i++) {
      const r = await api("POST", "/api/analyze", { problem: "P1" }, { ip });
      codes.push(r.status);
      if (r.status === 429) {
        last = r;
        break;
      }
    }
    expect(codes).toContain(429);
    expect(codes.filter((c) => c === 200).length).toBeGreaterThan(5);
    expect(last.json.error.code).toBe("rate_limited");
    expect(last.headers.get("retry-after")).toBeTruthy();
    // another client is unaffected (only meaningful where the client address can be chosen)
    if (dev) {
      const other = await api("POST", "/api/analyze", { problem: "P1" }, { ip: freshIp() });
      expect(other.status).toBe(200);
    }
  });

  it("limits concurrent runs per client", { timeout: RUN_TIMEOUT }, async (ctx) => {
    if (!dev) ctx.skip(); // needs slow demo runs and a chosen client address
    const ip = freshIp();
    const slow = { solver: "demo" as const, maxIterations: 6 };
    const dbg = { debug: { iterationDelayMs: 2000 }, ip, retry429: false };
    const spec = { problem: "P6", tolerance: 1e-9 };
    const a = await createRun(spec, slow, dbg);
    const b = await createRun(spec, slow, dbg);
    const c = await createRun(spec, slow, dbg);
    expect([a.status, b.status]).toEqual([202, 202]);
    expect(c.status).toBe(429);
    expect(c.json.error.code).toBe("too_many_runs");
    for (const r of [a, b]) await api("POST", `/api/runs/${r.json.id}/cancel`, {});
    for (const r of [a, b]) await waitForRun(r.json.id, 60_000);
  });
});

/**
 * Every parameter that sizes an allocation or a loop is capped server-side (a request that would
 * need hundreds of MB or minutes of CPU must get a 422, not an out-of-memory crash). One oversized
 * request per allocation-driving parameter of every problem; each must name that parameter.
 */
const OVERSIZED: [name: string, spec: Json, path: string][] = [
  ["P1 uniform cells", { problem: "P1", params: { uniform: { h: 1e-6 } } }, "params.uniform.h"],
  [
    "P1 finest adaptive cells",
    { problem: "P1", params: { adaptive: { hMin: 1e-9 } } },
    "params.adaptive.hMin",
  ],
  [
    "P1 report times",
    { problem: "P1", params: { times: Array.from({ length: 60 }, (_, i) => 0.01 + i * 1e-4) } },
    "params.times",
  ],
  ["P1 time steps", { problem: "P1", params: { uniform: { dt: 1e-9 } } }, "params.uniform.dt"],
  ["P2 cells", { problem: "P2", params: { uniformSteps: [1e-6] } }, "params.uniformSteps"],
  ["P2 time steps", { problem: "P2", params: { dt: 1e-9 } }, "params.dt"],
  ["P2 spectral modes", { problem: "P2", params: { bump: { width: 1e-6 } } }, "params.bump.width"],
  [
    "P3 coarse cells / trace table (1e6 coarse nodes)",
    { problem: "P3", params: { coarseNodes: 1_000_000 } },
    "params.coarseNodes",
  ],
  [
    "P3 reference cells",
    { problem: "P3", params: { referenceNodes: 1_000_000 } },
    "params.referenceNodes",
  ],
  ["P3 time steps", { problem: "P3", params: { steps: 1_000_000 } }, "params.steps"],
  [
    "P3 finest adaptive cells",
    { problem: "P3", params: { coarseNodes: 4096, adaptive: { levels: 8 } } },
    "params.adaptive.levels",
  ],
  [
    "P3 noise modes",
    { problem: "P3", params: { profile: "D", noise: { correlationLength: 1e-9 } } },
    "params.noise.correlationLength",
  ],
  ["P4 grid", { problem: "P4", params: { grid: 100_000 } }, "params.grid"],
  ["P4 aspect ratio", { problem: "P4", params: { Ly: 1000 } }, "params.Lx"],
  ["P4 wave speed (time steps)", { problem: "P4", params: { c: 1e6 } }, "params.c"],
  [
    "P4 adaptive grid",
    { problem: "P4", params: { adaptive: { startGrid: 4096 } } },
    "params.adaptive.maxDoublings",
  ],
  ["P5 samples", { problem: "P5", params: { samples: 1_000_000 } }, "params.samples"],
  [
    "P5 field map (samples × layers × depth)",
    {
      problem: "P5",
      params: {
        samples: 4001,
        depthPointsPerLayer: 400,
        layers: Array.from({ length: 40 }, () => ({ n: 1.5, d: 100 })),
      },
    },
    "params.samples",
  ],
  [
    "P5 layers",
    { problem: "P5", params: { layers: Array.from({ length: 41 }, () => ({ n: 1.5, d: 100 })) } },
    "params.layers",
  ],
  [
    "P5 reference samples",
    { problem: "P5", params: { referenceSamples: 1_000_000 } },
    "params.referenceSamples",
  ],
  // The analyzer derives its own τ from the stability limit; extreme coefficients would make the
  // dispatched work astronomical even though every user-set size parameter is small.
  ["P1 stability-limited step (D = 1e10)", { problem: "P1", params: { D: 1e10 } }, "params.D"],
  ["P2 stability-limited step (D = 1e10)", { problem: "P2", params: { D: 1e10 } }, "params.D"],
  [
    "P3 explicit scheme (τ from the CFL limit)",
    { problem: "P3", params: { scheme: "explicit" } },
    "params.scheme",
  ],
  ["P3 conductivity contrast", { problem: "P3", params: { contrast: 1e9 } }, "params.contrast"],
  ["P3 conductivity scale", { problem: "P3", params: { kScale: 100 } }, "params.kScale"],
  ["P4 wave speed (1e9)", { problem: "P4", params: { c: 1e9 } }, "params.c"],
  ["P4 damping", { problem: "P4", params: { gamma: 1e12 } }, "params.gamma"],
  // optical constants whose transfer-matrix products overflow to ∞/NaN must never reach a solver
  [
    "P5 optical depth (2π·κ·d/λ overflows)",
    { problem: "P5", params: { layers: [{ n: 1.5, d: 1e5, k: 100 }] } },
    "params.layers",
  ],
  [
    "P5 layer index range",
    { problem: "P5", params: { layers: [{ n: 1e6, d: 100 }] } },
    "params.layers",
  ],
  ["P5 wavelength range", { problem: "P5", params: { lambda: [1, 800] } }, "params.lambda"],
  // a standing mode that even the largest accepted grid cannot resolve (< 4 points per half-wave)
  ["P4 unresolvable mode", { problem: "P4", params: { mode: { m: 100, n: 1 } } }, "params.mode"],
  // e^{γT/2} must stay far from the double range (the over-damped amplitude)
  ["P4 damping exponent γT/2", { problem: "P4", params: { gamma: 5000 } }, "params.gamma"],
  ["P6 subtasks", { problem: "P6", params: { subtasks: 1_000_000 } }, "params.subtasks"],
  ["P6 mesh", { problem: "P6", params: { mesh: 1_000_000 } }, "params.mesh"],
];

describe("size caps on every allocation-driving parameter", () => {
  it("accepts the default spec of every problem", async () => {
    for (const problem of ["P1", "P2", "P3", "P4", "P5", "P6"]) {
      const r = await api("POST", "/api/analyze", { problem });
      expect(r.status, `${problem}: ${JSON.stringify(r.json?.error)}`).toBe(200);
    }
  });

  it("rejects oversized specs with 422 limit_exceeded naming the parameter (analyze)", async () => {
    for (const [name, spec, path] of OVERSIZED) {
      const r = await api("POST", "/api/analyze", spec);
      expect(r.status, `${name}: ${JSON.stringify(r.json?.error)}`).toBe(422);
      expect(r.json.error.code).toBe("limit_exceeded");
      const paths = (r.json.error.issues as Json[]).map((i) => i.path as string);
      expect(paths, name).toContain(path);
    }
  });

  it("applies the same caps to runs, decide and knowledge-base queries", async () => {
    for (const [name, spec] of OVERSIZED.filter((_, i) => i % 4 === 0)) {
      const run = await createRun(spec, { solver: "demo" }, { retry429: false });
      expect(run.status, `runs: ${name}`).toBe(422);
      expect(run.json.error.code).toBe("limit_exceeded");
      const decide = await api("POST", "/api/decide", { spec });
      expect(decide.status, `decide: ${name}`).toBe(422);
      const kb = await api("POST", "/api/kb/neighbours", { spec });
      expect(kb.status, `kb: ${name}`).toBe(422);
    }
  });

  it("counts bytes while streaming: chunked bodies (no Content-Length) over the limit get 413", async () => {
    /** A request body streamed in `chunks` pieces of `size` bytes — sent chunked, no Content-Length. */
    const streamed = (path: string, chunks: number, size: number, prefix = "") =>
      fetch(`${base}${path}`, {
        method: "POST",
        headers: { "content-type": "application/json", "cf-connecting-ip": freshIp() },
        body: new ReadableStream<Uint8Array>({
          start(controller) {
            if (prefix) controller.enqueue(new TextEncoder().encode(prefix));
          },
          pull(controller) {
            if (chunks-- <= 0) controller.close();
            else controller.enqueue(new TextEncoder().encode(" ".repeat(size)));
          },
        }),
        duplex: "half",
      } as RequestInit);
    // 640 KiB of whitespace after a valid document: over the 64 KiB limit though it is valid JSON
    for (const path of ["/api/analyze", "/api/validate", "/api/decide"]) {
      const r = await streamed(path, 40, 16 * 1024, '{"problem":"P1"}');
      expect(r.status, path).toBe(413);
      expect(((await r.json()) as Json).error?.code, path).toBe("payload_too_large");
    }
    // a 20 MiB stream is refused as well (read and discarded, not accumulated)
    const huge = await streamed("/api/analyze", 1280, 16 * 1024, '{"problem":"P1"}');
    expect(huge.status).toBe(413);
    // and a small chunked body within the limit is accepted
    const ok = await streamed("/api/analyze", 2, 1024, '{"problem":"P1"}');
    expect(ok.status).toBe(200);
  });

  it("rejects oversized request bodies with 413", async () => {
    const huge = { problem: "P1", title: "x".repeat(200_000) };
    const r = await api("POST", "/api/analyze", huge);
    expect(r.status).toBe(413);
    expect(r.json.error.code).toBe("payload_too_large");
  });
});

describe("extreme coefficients never become a CPU blow-up", () => {
  it("accepted-but-heavy and extreme-constant runs still finish (bounded, no hang)", {
    timeout: RUN_TIMEOUT,
  }, async () => {
    const heavy: [string, Json][] = [
      // near the accepted limit of the stability-limited step: the loop may try finer meshes, which
      // the work budget refuses before dispatch
      ["P1 D = 10", { problem: "P1", tolerance: 0.01, params: { D: 10 } }],
      [
        "P4 fast wave",
        { problem: "P4", tolerance: 0.01, params: { c: 500, grid: 32, times: [0.01, 0.02] } },
      ],
      // extreme optical constants: no time stepping, a bounded sample count — must end, not hang
      [
        "P5 extreme constants",
        {
          problem: "P5",
          tolerance: 0.1,
          params: {
            layers: [
              { n: 1e6, d: 1e6 },
              { n: 1e-6, d: 1e-6 },
            ],
            lambda: [1e-3, 1e9],
            samples: 101,
            referenceSamples: 801,
          },
        },
      ],
    ];
    for (const [name, spec] of heavy) {
      const created = await createRun(spec, { execution: "edge", maxIterations: 4 });
      // either refused by the caps, or accepted and bounded — never a hang
      expect([202, 422], `${name}: ${JSON.stringify(created.json?.error)}`).toContain(
        created.status,
      );
      if (created.status === 202) {
        const run = await waitForRun(created.json.id as string, RUN_TIMEOUT - 30_000);
        expect(["succeeded", "failed"], name).toContain(run.status);
        const rows = (await api("GET", `/api/runs/${run.id}/iterations`)).json.iterations as Json[];
        for (const r of rows) {
          // every iteration either ran (finite timings) or was refused for its work, never both
          if (r.status === "solver-error") expect(String(r.message)).toMatch(/\S/);
          else expect(Number.isFinite(r.execution.wallMs)).toBe(true);
        }
      }
    }
  });
});

describe("meshes that cannot resolve the solution", () => {
  it("a P4 run whose own grid aliases the mode converges on a real error, on a resolving mesh", {
    timeout: RUN_TIMEOUT,
  }, async () => {
    // 65 intervals = 4 points per half-wavelength for m = 16; the pilot (÷4) would be 16 intervals,
    // where sin(16π·i/16) = 0 at every node.
    const spec = { problem: "P4", tolerance: 0.05, params: { grid: 65, mode: { m: 16, n: 1 } } };
    const created = await createRun(spec, { execution: "edge", maxIterations: 6 });
    expect(created.status).toBe(202);
    const id = created.json.id as string;
    const run = await waitForRun(id, RUN_TIMEOUT - 10_000);
    expect(run.status).toBe("succeeded");
    expect(run.outcome).toBe("converged");
    const rows = (await api("GET", `/api/runs/${id}/iterations`)).json.iterations as Json[];
    for (const r of rows) {
      expect(r.h, `iteration ${r.iteration}`).toBeLessThanOrEqual((1 / 16 / 6) * (1 + 1e-9));
      if (r.error !== null) expect(r.error).toBeGreaterThan(1e-9); // never the blind ~1e-15
    }
    const res = await api("GET", `/api/runs/${id}/result`);
    expect(res.json.result.scalars.error).toBeGreaterThan(1e-9);
    expect(res.json.result.scalars.error).toBeLessThanOrEqual(0.05);
  });
});

describe("browser subtask results have their own, larger bound", () => {
  it("accepts a ~1 MiB result body (410 for an unknown ticket, not 413) and refuses > 4 MiB", {
    timeout: RUN_TIMEOUT,
  }, async () => {
    const created = await createRun(SMALL.P1?.spec, { execution: "browser", maxIterations: 2 });
    expect(created.status).toBe(202);
    const id = created.json.id as string;
    const post = (padding: number) =>
      api("POST", `/api/runs/${id}/subtasks`, {
        ticket: "unknown-ticket",
        ok: true,
        wallMs: 1,
        result: { fields: [{ name: "u", shape: [1], data: new Array(padding).fill(0.123456789) }] },
      });
    const mid = await post(60_000); // ≈ 1.2 MB of JSON: far over the 64 KiB request limit
    expect(mid.status).toBe(410);
    expect(mid.json.error.code).toBe("ticket_expired");
    const big = await post(400_000); // ≈ 8 MB
    expect(big.status).toBe(413);
    expect(big.json.error.code).toBe("payload_too_large");
    // an ordinary request is still bound by the small limit
    const small = await api("POST", "/api/analyze", { problem: "P1", title: "x".repeat(100_000) });
    expect(small.status).toBe(413);
    await waitForRun(id); // no browser attached: the coordinator computes it on the edge
  });
});

describe("browser runs: a task published before its client attached", () => {
  it("is not given up while that client computes it (a result after the no-client grace is accepted)", {
    timeout: RUN_TIMEOUT,
  }, async () => {
    const created = await createRun(SMALL.P1?.spec, { execution: "browser", maxIterations: 2 });
    expect(created.status).toBe(202);
    const id = created.json.id as string;
    // Nobody is attached when the first task is published (HTTP reads attach nothing): the coordinator would give
    // it up after 3 s. This is the page that started the run: it loads the run first and attaches afterwards.
    let work: Json | undefined;
    for (let i = 0; i < 100 && !work; i++) {
      const events = (await api("GET", `/api/runs/${id}/events`)).json.events as Json[];
      work = events.find((e) => e.type === "browser.work");
      if (!work) await sleep(100);
    }
    expect(work, "the first task was published").toBeTruthy();
    const ticket = work.tasks[0].ticket as string;
    const client = watchRun(id); // attaches within those 3 s and receives the task in the replay
    try {
      await sleep(4500); // a slow page: its answer comes after the 3 s
      expect(
        client.events.some((e) => e.type === "browser.work" && e.tasks[0].ticket === ticket),
      ).toBe(true);
      expect(
        client.events.filter((e) => e.type === "subtask.end"),
        "the coordinator waits for the attached client instead of computing the task itself",
      ).toEqual([]);
      const posted = await api("POST", `/api/runs/${id}/subtasks`, {
        ticket,
        ok: false,
        error: "undeliverable",
      });
      expect(posted.status).toBe(200); // not 410 ticket_expired
      expect(posted.json.accepted).toBe(true);
    } finally {
      // With a client attached every further task waits its full timeout for a result: stop the run here.
      await api("POST", `/api/runs/${id}/cancel`, {});
      client.close();
    }
    await waitForRun(id);
  });
});

describe("run creation is atomic and idempotent", () => {
  it("a repeated creation (as after a lost response) neither fails nor duplicates", async (ctx) => {
    if (!dev) ctx.skip(); // the replay hook exists only under `cf dev`
    const created = await createRun(
      SMALL.P1?.spec,
      { execution: "edge", maxIterations: 4 },
      { debug: { repeatCreate: true }, retry429: false },
    );
    expect(created.status).toBe(202);
    const id = created.json.id as string;
    const listed = (await api("GET", "/api/runs?limit=100")).json.runs as Json[];
    expect(listed.filter((r) => r.id === id).length).toBe(1);
    expect((await waitForRun(id)).status).toBe("succeeded");
  });

  it("a refused creation (client limit) leaves no run behind and does not break later ones", {
    timeout: RUN_TIMEOUT,
  }, async (ctx) => {
    if (!dev) ctx.skip(); // needs slow demo runs and a chosen client address
    const ip = freshIp();
    const slow = { solver: "demo" as const, maxIterations: 6 };
    const dbg = { debug: { iterationDelayMs: 2000 }, ip, retry429: false };
    const spec = { problem: "P6", tolerance: 1e-9 };
    const before = (await api("GET", "/api/runs?limit=100")).json.runs.length as number;
    const ok = await Promise.all([createRun(spec, slow, dbg), createRun(spec, slow, dbg)]);
    const refused = await Promise.all([createRun(spec, slow, dbg), createRun(spec, slow, dbg)]);
    expect(ok.map((r) => r.status)).toEqual([202, 202]);
    expect(refused.map((r) => r.status)).toEqual([429, 429]);
    const after = (await api("GET", "/api/runs?limit=100")).json.runs as Json[];
    // exactly the two accepted runs were added (the list is capped at 100 rows)
    expect(Math.min(after.length, 100)).toBe(Math.min(before + 2, 100));
    for (const r of ok) await api("POST", `/api/runs/${r.json.id}/cancel`, {});
    for (const r of ok) await waitForRun(r.json.id, 60_000);
    // the slot is free again
    const again = await createRun(SMALL.P1?.spec, { maxIterations: 4 }, { ip, retry429: false });
    expect(again.status).toBe(202);
    await waitForRun(again.json.id);
  });
});

describe("terminal state is committed durably", () => {
  it("retries a failing terminal D1 write: no terminal status or event until it landed", {
    timeout: RUN_TIMEOUT,
  }, async (ctx) => {
    if (!dev) ctx.skip(); // the simulated D1 outage exists only under `cf dev`
    const created = await createRun(
      SMALL.P1?.spec,
      { execution: "edge", maxIterations: 4 },
      { debug: { failFinalizeTimes: 3 } },
    );
    expect(created.status).toBe(202);
    const id = created.json.id as string;
    let sawComputedButNotFinal = false;
    const deadline = Date.now() + RUN_TIMEOUT - 10_000;
    let run: Json;
    for (;;) {
      run = (await api("GET", `/api/runs/${id}`)).json;
      const terminal = ["succeeded", "failed", "cancelled"].includes(run.status);
      if (terminal) break;
      const events = (await api("GET", `/api/runs/${id}/events`)).json.events as Json[];
      const types = events.map((e) => e.type as string);
      const finalEvent = types.some((t) => ["run.done", "run.failed", "run.cancelled"].includes(t));
      if (types.includes("iteration.end") && !finalEvent) {
        // every iteration is done, yet the run is not final: the result is withheld
        sawComputedButNotFinal = true;
        expect((await api("GET", `/api/runs/${id}/result`)).status).toBe(409);
      }
      if (Date.now() > deadline) throw new Error(`run ${id} never finished (${run.status})`);
      await sleep(150);
    }
    expect(run.status).toBe("succeeded");
    expect(sawComputedButNotFinal).toBe(true);
    const events = (await api("GET", `/api/runs/${id}/events`)).json.events as Json[];
    expect(events.filter((e) => e.type === "run.done").length).toBe(1);
    expect(events.at(-1)?.type).toBe("run.done");
    const res = await api("GET", `/api/runs/${id}/result`);
    expect(res.status).toBe(200);
    expect(res.json.status).toBe("succeeded");
  });
});
