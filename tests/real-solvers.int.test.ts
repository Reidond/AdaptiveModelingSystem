/**
 * Black-box tests of the real per-subtask solvers (M3a): the adaptive loop on the numerical
 * solvers (`ams run`, default `--solver real`) and the single-subtask contract the platform fans
 * out (`ams subtask`: `{spec, method, params, subtask}` in, the full `ModelResult` out). They spawn
 * the CLI and assert on JSON — no product import. Only work-based quantities (nodes, node-steps)
 * and generous time budgets are asserted: CI runners are noisy, wall times are not.
 */
import { describe, expect, it } from "vitest";
import { ams, amsJson, FIXTURE, tmpJson } from "./ams-cli.ts";
import type { Json } from "./helpers.ts";

// ───────────────────────────── the adaptive loop on real solvers ─────────────────────────────

/**
 * Small, fast specs (≈ 1 s per `ams run`) with the tolerance ε each one converges at. ε is chosen
 * above the error floor of the problem's reference and of the loop's step bounds:
 *  - P1 floors at ≈ 3.4e-2 (explicit FDM, Δx_min = 0.01 from the adaptive bounds, σ(t=0.01) = 0.014);
 *  - P2 ≈ 3e-3, P3 ≈ 6e-3 (error vs the 512-cell reference run), P4 ≈ 6e-5, P5 ≈ 2e-4 (uniform λ-sampling).
 */
const LOOP_SPECS: { id: string; spec: Json; reference: string }[] = [
  {
    id: "P1",
    spec: { problem: "P1", tolerance: 0.05, params: { uniform: { h: 0.02, dt: 0.002 } } },
    reference: "analytic",
  },
  {
    id: "P2",
    spec: {
      problem: "P2",
      tolerance: 0.01,
      params: { hMin: 0.02, hMax: 0.1, uniformSteps: [0.02, 0.05], dt: 0.01 },
    },
    reference: "spectral",
  },
  {
    id: "P3",
    spec: {
      problem: "P3",
      tolerance: 0.05,
      params: { referenceNodes: 512, coarseNodes: 64, steps: 100 },
    },
    reference: "fine-grid",
  },
  {
    id: "P4",
    spec: { problem: "P4", tolerance: 1e-3, params: { grid: 24 } },
    reference: "analytic",
  },
  {
    id: "P5",
    spec: {
      problem: "P5",
      tolerance: 5e-4,
      params: { samples: 101, referenceSamples: 801, adaptiveSampling: false },
    },
    reference: "dense-scan",
  },
];

describe("adaptive loop on the real solvers (ams run)", () => {
  for (const { id, spec } of LOOP_SPECS) {
    it(`${id}: converges within the iteration bound with measured timings`, () => {
      const r = ams(["run", tmpJson(spec)]);
      expect(r.code, r.stderr).toBe(0);
      const out = JSON.parse(r.stdout);
      expect(out.status).toBe("converged");
      expect(out.solverMode).toBe("real");
      expect(out.solver).toBe("registered");
      expect(out.simulated).toBe(false);
      expect(out.note).toMatch(/real numerical solvers/i);
      expect(out.iterations).toBeGreaterThanOrEqual(1);
      expect(out.iterations).toBeLessThanOrEqual(8);
      expect(out.trace).toHaveLength(out.iterations);
      expect(out.epsilon).toBe(spec.tolerance);

      const last = out.trace.at(-1);
      expect(last.status).toBe("ok");
      expect(last.criteriaMet).toBe(true);
      expect(last.error).toBeGreaterThan(0);
      expect(last.error).toBeLessThanOrEqual(out.epsilon);

      for (const row of out.trace) {
        if (row.status !== "ok") continue;
        // measured subtask durations, not model laws; predictor forecast vs observation
        expect(row.timeMs).toBeGreaterThan(0);
        expect(row.timeMs).toBeLessThan(60_000);
        expect(row.error).toBeGreaterThan(0);
        expect(row.forecast.error).toBeGreaterThan(0);
        expect(row.forecast.timeMs).toBeGreaterThan(0);
        expect(row.ratio.error).toBeGreaterThan(0);
        expect(row.ratio.time).toBeGreaterThan(0);
        expect(row.ratio.error).toBeCloseTo(row.error / row.forecast.error, 6);
        expect(row.memoryMB).toBeGreaterThan(0);
        expect(row.subtasks).toBeGreaterThanOrEqual(1);
      }
      // iteration 0 is the coarse probe: it starts above ε, and the loop refines from there
      if (out.iterations > 1) {
        expect(out.trace[0].error).toBeGreaterThan(out.epsilon);
        expect(out.trace[0].level).toBe("L3");
      }
      expect(out.summary.results.converged).toBe(true);
    });
  }

  it("the feedback loop corrects the optimistic heuristic forecast", () => {
    // P3 probe: the heuristic believes the pilot mesh is far more accurate than it is.
    const out = amsJson(["run", tmpJson(LOOP_SPECS[2]?.spec)]);
    const first = out.trace[0];
    expect(first.ratio.error).toBeGreaterThan(3);
    // after the correction the second forecast is much closer to the observation than the first
    const second = out.trace[1];
    expect(Math.abs(Math.log(second.ratio.error))).toBeLessThan(
      Math.abs(Math.log(first.ratio.error)),
    );
  });

  for (const id of ["P3", "P4"]) {
    it(`${id}: a complex task is decomposed and every subdomain is solved for real`, () => {
      const base = LOOP_SPECS.find((s) => s.id === id)?.spec;
      const spec = { ...base, featureOverrides: { nu: 0.7, H: 0.7, G: 0.7 } };
      const out = amsJson(["run", tmpJson(spec)]);
      expect(out.status).toBe("converged");
      expect(out.simulated).toBe(false);
      const decomposed = out.trace.filter((r: Json) => r.subtasks > 1);
      expect(decomposed.length).toBeGreaterThan(0);
      for (const row of decomposed) {
        expect(["L4", "L5"]).toContain(row.level);
        expect(Object.values(row.methodMix).reduce((a: number, b) => a + (b as number), 0)).toBe(
          row.subtasks,
        );
        expect(row.timeMs).toBeGreaterThan(0);
      }
      expect(out.trace.at(-1).error).toBeLessThanOrEqual(out.epsilon);
    });
  }

  it("P6 has no executable solver: it fails clearly instead of crashing", () => {
    const r = ams(["run", "--fixture", FIXTURE]);
    expect(r.code).toBe(2);
    expect(r.stdout).toBe("");
    const err = JSON.parse(r.stderr).error;
    expect(err.code).toBe("no_executable_solver");
    expect(err.message).toMatch(/P6 has no executable solver/);
    expect(err.message).toMatch(/--solver demo/);
    expect(err.message).toMatch(/ams scaling/);
    // the demo mode still runs it, and says so
    const demo = amsJson(["run", "--solver", "demo", "--fixture", FIXTURE]);
    expect(demo.solverMode).toBe("demo");
    expect(demo.solver).toBe("synthetic");
    expect(demo.simulated).toBe(true);
    expect(demo.note).toMatch(/synthetic/i);
  });

  it("rejects an unknown --solver and failure injection without the demo mode", () => {
    const spec = tmpJson(LOOP_SPECS[1]?.spec);
    expect(ams(["run", spec, "--solver", "bogus"]).code).toBe(2);
    expect(ams(["run", spec, "--inject-failure", "1"]).code).toBe(2);
    expect(ams(["run", spec, "--fail-methods", "FDM"]).code).toBe(2);
  });
});

// ───────────────────────────── ams subtask ─────────────────────────────

/** Spec per problem for the subtask tests (the grid/step is given per call). */
const SPECS: Record<string, Json> = {
  P1: { problem: "P1", params: { uniform: { h: 0.01, dt: 0.0005 } } },
  P2: { problem: "P2", params: { hMin: 0.01, hMax: 0.1, uniformSteps: [0.01, 0.05], dt: 0.01 } },
  P3: { problem: "P3", params: { referenceNodes: 512, coarseNodes: 64, steps: 100 } },
  P4: { problem: "P4", params: { grid: 24 } },
  P5: {
    problem: "P5",
    params: { samples: 101, referenceSamples: 801, adaptiveSampling: false },
  },
};
const DOMAIN: Record<string, number[][]> = {
  P1: [[-1, 1]],
  P2: [[0, 1]],
  P3: [[0, 1]],
  P4: [
    [0, 1],
    [0, 1],
  ],
  P5: [[400, 800]],
};
const REFERENCE: Record<string, string> = {
  P1: "analytic",
  P2: "spectral",
  P3: "fine-grid",
  P4: "analytic",
  P5: "dense-scan",
};
const METHOD: Record<string, string> = {
  P1: "FDM",
  P2: "FDM",
  P3: "FDM",
  P4: "FDTD",
  P5: "TMM",
};

/** Executes one subtask through the request-JSON contract. */
function runSubtask(
  problem: string,
  subdomain: number[][],
  params: Json,
  opts: { method?: string; id?: string; spec?: Json } = {},
): Json {
  const method = opts.method ?? METHOD[problem];
  const id = opts.id ?? "S-0";
  const request = {
    spec: opts.spec ?? SPECS[problem],
    method,
    params,
    subtask: { id, subdomain, method, params, cost: 1 },
  };
  return amsJson(["subtask", tmpJson(request)]);
}

/** The result without the wall-clock fields (the only parts allowed to vary between runs). */
function deterministicPart(result: Json): Json {
  const { wallTimeMs: _wall, meta, ...rest } = result;
  const { referenceMs: _ref, ...stableMeta } = meta;
  return { ...rest, meta: stableMeta };
}

/** Step parameters of the whole-domain run at spacing h, per problem. */
function stepParams(problem: string, h: number): Json {
  switch (problem) {
    case "P1":
      return { h, tau: Math.min(10 * h * h, 0.002) }; // r = D·Δt/h² = 0.1, capped at the default Δt
    case "P2":
      return { h, tau: 40 * h * h };
    case "P4":
      return { h, tau: (0.7 * h) / (0.5 * Math.SQRT2) };
    default:
      return { h };
  }
}

/** Area-weighted L2 aggregation of subtask errors (what the loop's Result Aggregator does). */
function aggregateError(parts: Json[]): number {
  const area = parts.reduce((s, p) => s + p.scalars.area, 0);
  const e2 = parts.reduce((s, p) => s + p.scalars.area * p.scalars.error ** 2, 0) / area;
  return Math.sqrt(e2);
}

/** Splits a 1D domain at `cuts`, a 2D domain into the box grid of `cuts` × `cuts`. */
function partitionOf(problem: string, cuts: number[]): number[][][] {
  const intervals = cuts.slice(0, -1).map((c, i) => [c, cuts[i + 1] as number]);
  if (DOMAIN[problem]?.length === 1) return intervals.map((iv) => [iv]);
  return intervals.flatMap((ix) => intervals.map((iy) => [ix, iy]));
}

const CUTS: Record<string, number[]> = {
  P1: [-1, -0.5, -0.2, 0.2, 0.5, 1], // aligned with the h = 0.01 grid, the spike stays inside one piece
  P2: [0, 0.25, 0.5, 0.75, 1],
  P3: [0, 0.25, 0.5, 0.75, 1], // multiples of the coarse step 1/64
  P4: [0, 0.5, 1],
  P5: [400, 500, 600, 700, 800],
};
const WHOLE_PARAMS: Record<string, Json> = {
  P1: { h: 0.01, tau: 0.0005 }, // = the spec's own uniform grid, for the comparison with `ams solve`
  P2: stepParams("P2", 0.02),
  P3: { h: 1 / 128 },
  P4: stepParams("P4", 1 / 24),
  P5: { h: 8 },
};

describe("ams subtask — the per-subtask contract", () => {
  for (const problem of Object.keys(SPECS)) {
    it(`${problem}: returns a real ModelResult for the whole domain`, () => {
      const r = runSubtask(problem, DOMAIN[problem] as number[][], WHOLE_PARAMS[problem]);
      expect(r.problem).toBe(problem);
      expect(r.method).toBe(METHOD[problem]);
      expect(r.simulated).toBe(false);
      expect(r.meta).toMatchObject({
        subtask: "S-0",
        solver: "real",
        reference: REFERENCE[problem],
      });
      const s = r.scalars;
      for (const key of [
        "error",
        "area",
        "nodes",
        "steps",
        "nodeSteps",
        "memoryMB",
        "meshHMin",
        "meshHMax",
      ]) {
        expect(Number.isFinite(s[key]), key).toBe(true);
      }
      expect(s.area).toBeCloseTo(1, 12);
      expect(s.error).toBeGreaterThan(0);
      expect(s.error).toBeLessThan(0.5);
      expect(s.nodes).toBeGreaterThan(8);
      expect(s.steps).toBeGreaterThanOrEqual(1);
      expect(s.nodeSteps).toBeGreaterThanOrEqual(s.nodes);
      expect(s.memoryMB).toBeGreaterThan(0);
      expect(s.meshHMin).toBeGreaterThan(0);
      expect(s.meshHMax).toBeGreaterThanOrEqual(s.meshHMin);
      expect(r.wallTimeMs).toBeGreaterThan(0);
      expect(r.wallTimeMs).toBeLessThan(30_000);
    });

    it(`${problem}: is deterministic (only wall times vary)`, () => {
      const [lo, hi] = (DOMAIN[problem] as number[][])[0] as number[];
      const sub = (DOMAIN[problem] as number[][]).map(([a, b], axis) =>
        axis === 0
          ? [lo as number, (lo as number) + 0.6 * ((hi as number) - (lo as number))]
          : [a, b],
      );
      const a = runSubtask(problem, sub as number[][], WHOLE_PARAMS[problem]);
      const b = runSubtask(problem, sub as number[][], WHOLE_PARAMS[problem]);
      expect(deterministicPart(a)).toEqual(deterministicPart(b));
      expect(a.scalars.area).toBeCloseTo(0.6, 1); // P3 snaps the cut to the coarse grid
    });
  }

  /** Scalars the M2a solvers report for a whole-problem run (must stay unchanged). */
  const M2A_SCALARS: Record<string, string[]> = {
    P1: ["nodes", "steps", "nodeSteps", "relativeL2Percent", "maxRelativeErrorPercent"],
    P2: ["nodes", "steps", "nodeSteps", "maxError", "relativeL2Percent"],
    P3: ["Nx", "Nt", "nodeSteps", "kMax", "uMax"],
    P4: ["grid", "nodes", "nodeSteps", "courantNumber", "maxRelativeErrorPercent"],
    P5: ["samples", "evaluations", "Tmax", "maxEnergyDeviation", "peakErrorNm"],
  };
  for (const problem of Object.keys(SPECS)) {
    it(`${problem}: without a subtask the whole problem runs and reports the same error`, () => {
      // P5 samples the whole range with `samples` = 101 points: h = 4 nm is the same grid
      const params = problem === "P5" ? { h: 4 } : WHOLE_PARAMS[problem];
      const whole = amsJson([
        "subtask",
        tmpJson({ spec: SPECS[problem], method: METHOD[problem], params }),
      ]);
      expect(whole.meta).toMatchObject({
        subtask: null,
        solver: "real",
        reference: REFERENCE[problem],
      });
      expect(whole.simulated).toBe(false);
      expect(whole.method).toBe(METHOD[problem]);
      for (const key of M2A_SCALARS[problem] as string[]) {
        expect(Number.isFinite(whole.scalars[key]), key).toBe(true);
      }
      const sub = runSubtask(problem, DOMAIN[problem] as number[][], params);
      expect(whole.scalars.error).toBeGreaterThan(0);
      // the subtask error over the whole domain is the whole-problem error (same definition; the
      // whole-problem P2 run marches with unequal steps, the subtask with equal ones: ≈ 1e-3)
      expect(Math.abs(whole.scalars.error - sub.scalars.error)).toBeLessThan(
        1e-2 * sub.scalars.error,
      );
    });
  }

  it("the request form equals the spec + flags form", () => {
    const params = stepParams("P2", 0.05);
    const request = runSubtask("P2", [[0.2, 0.7]], params, { id: "S-7" });
    const flags = amsJson([
      "subtask",
      tmpJson(SPECS.P2),
      "--subtask",
      JSON.stringify({ id: "S-7", subdomain: [[0.2, 0.7]] }),
      "--method",
      "FDM",
      "--params",
      JSON.stringify(params),
    ]);
    expect(deterministicPart(flags)).toEqual(deterministicPart(request));
    expect(flags.meta.subtask).toBe("S-7");
  });

  const LADDERS: Record<string, number[]> = {
    P1: [0.04, 0.02, 0.01, 0.005],
    P2: [0.1, 0.05, 0.02, 0.01],
    P3: [1 / 32, 1 / 64, 1 / 128, 1 / 256], // all coarser than the 512-cell reference
    P4: [1 / 6, 1 / 12, 1 / 24, 1 / 48],
    P5: [64, 32, 16, 8, 4],
  };
  for (const [problem, hs] of Object.entries(LADDERS)) {
    it(`${problem}: a finer step does not increase the error and costs more work`, () => {
      const runs = hs.map((h) =>
        runSubtask(problem, DOMAIN[problem] as number[][], stepParams(problem, h)),
      );
      for (let i = 1; i < runs.length; i++) {
        const prev = runs[i - 1]?.scalars;
        const cur = runs[i]?.scalars;
        expect(cur.error, `${problem} h #${i}`).toBeLessThanOrEqual(prev.error * 1.001);
        expect(cur.nodes).toBeGreaterThan(prev.nodes);
        expect(cur.nodeSteps).toBeGreaterThan(prev.nodeSteps);
        expect(cur.meshHMax).toBeLessThan(prev.meshHMax);
      }
      const first = runs[0]?.scalars;
      const last = runs.at(-1)?.scalars;
      expect(last.error).toBeLessThan(first.error / 3);
    });
  }

  for (const problem of Object.keys(SPECS)) {
    it(`${problem}: a partition of the domain reproduces the whole-domain error`, () => {
      const whole = runSubtask(problem, DOMAIN[problem] as number[][], WHOLE_PARAMS[problem]);
      const parts = partitionOf(problem, CUTS[problem] as number[]).map((subdomain, i) =>
        runSubtask(problem, subdomain, WHOLE_PARAMS[problem], { id: `S-${i}` }),
      );
      const area = parts.reduce((s, p) => s + p.scalars.area, 0);
      expect(area).toBeCloseTo(1, 9);
      const e = aggregateError(parts);
      expect(e).toBeGreaterThan(0.5 * whole.scalars.error);
      expect(e).toBeLessThan(1.25 * whole.scalars.error);
      // the work splits: the pieces together cost about the whole, each costs a fraction of it
      const nodeSteps = parts.map((p) => p.scalars.nodeSteps);
      const total = nodeSteps.reduce((a, b) => a + b, 0);
      expect(total).toBeLessThan(1.5 * whole.scalars.nodeSteps);
      expect(Math.max(...nodeSteps)).toBeLessThan(0.7 * whole.scalars.nodeSteps);
    });
  }

  it("P1/P2: the partition error agrees with `ams solve` on the whole problem", () => {
    // independent code path: `ams solve` reports the dense-grid relative L2 error in percent
    const p1 = amsJson([
      "solve",
      "P1",
      "--variant",
      "uniform",
      "--params",
      JSON.stringify({ uniform: { h: 0.01, dt: 0.0005 } }),
      "--summary",
    ]);
    const parts1 = partitionOf("P1", CUTS.P1 as number[]).map((s, i) =>
      runSubtask("P1", s, WHOLE_PARAMS.P1, { id: `S-${i}` }),
    );
    // Different quadrature (midpoints vs the dense 401-point grid) on a spike of width ≈ 1.4 cells:
    // the two definitions agree within ≈ 10 %.
    const percent1 = aggregateError(parts1) * 100;
    expect(percent1).toBeGreaterThan(0.8 * p1.result.scalars.relativeL2Percent);
    expect(percent1).toBeLessThan(1.2 * p1.result.scalars.relativeL2Percent);

    const p2 = amsJson([
      "solve",
      "P2",
      "--variant",
      "uniform",
      "--params",
      JSON.stringify({ ...SPECS.P2?.params, uniformSteps: [0.02, 0.05], dt: 0.01 }),
      "--summary",
    ]);
    const parts2 = partitionOf("P2", CUTS.P2 as number[]).map((s, i) =>
      runSubtask("P2", s, { h: 0.02, tau: 0.01 }, { id: `S-${i}` }),
    );
    // Δt = 0.01 in both (CN); the subtasks use exact interface data, so slightly less error
    expect(aggregateError(parts2) * 100).toBeGreaterThan(0.7 * p2.result.scalars.relativeL2Percent);
    expect(aggregateError(parts2) * 100).toBeLessThan(1.1 * p2.result.scalars.relativeL2Percent);
  });

  it("P3: subdomain boundaries snap to the coarse grid, identically on both sides", () => {
    const left = runSubtask("P3", [[0, 0.3]], { h: 1 / 128 }, { id: "S-0" });
    const right = runSubtask("P3", [[0.3, 1]], { h: 1 / 128 }, { id: "S-1" });
    const step = 1 / 64;
    const [a0, b0] = left.meta.subdomain;
    const [a1, b1] = right.meta.subdomain;
    expect(b0).toBe(a1); // the shared boundary is the same number on both sides
    for (const x of [a0, b0, a1, b1]) expect(x / step).toBeCloseTo(Math.round(x / step), 9);
    expect(a0).toBe(0);
    expect(b1).toBe(1);
    expect(b0).toBeCloseTo(19 / 64, 12); // 0.3·64 = 19.2 → 19
    expect(left.meta.snapped).toBe(true);
    expect(left.meta.requestedSubdomain).toEqual([0, 0.3]);
    expect(left.scalars.area + right.scalars.area).toBeCloseTo(1, 12);
    // the snapped partition is exact: aggregated error ≈ the whole-domain error
    const whole = runSubtask("P3", [[0, 1]], { h: 1 / 128 });
    expect(aggregateError([left, right])).toBeGreaterThan(0.8 * whole.scalars.error);
    expect(aggregateError([left, right])).toBeLessThan(1.2 * whole.scalars.error);
  });

  it("P3: a subdomain thinner than one coarse cell is empty after snapping", () => {
    const r = runSubtask("P3", [[0.301, 0.303]], { h: 1 / 128 });
    expect(r.scalars.area).toBe(0);
    expect(r.scalars.error).toBe(0);
    expect(r.meta.empty).toBe(true);
  });

  it("AdaptiveFDM reaches the accuracy of the fine uniform mesh with fewer nodes (P3)", () => {
    const uniform = runSubtask("P3", [[0, 1]], { h: 1 / 256 });
    const adaptive = runSubtask("P3", [[0, 1]], { h: 1 / 32 }, { method: "AdaptiveFDM" });
    expect(adaptive.method).toBe("AdaptiveFDM");
    expect(adaptive.scalars.meshHMin).toBeLessThan(adaptive.scalars.meshHMax);
    expect(adaptive.scalars.error).toBeLessThan(1.5 * uniform.scalars.error);
    expect(adaptive.scalars.nodes).toBeLessThan(0.6 * uniform.scalars.nodes);
  });

  it("P4: the grid-selection analogue refines until its error estimate meets ε", () => {
    const r = runSubtask(
      "P4",
      [
        [0, 1],
        [0, 1],
      ],
      { h: 1 / 6, epsilon: 1e-3 },
      { method: "AdaptiveFDM" },
    );
    const sel = r.meta.gridSelection;
    expect(sel.converged).toBe(true);
    expect(sel.trials.length).toBeGreaterThanOrEqual(1);
    expect(sel.selectedGrid[0]).toBeGreaterThan(6);
    expect(r.scalars.error).toBeLessThan(1e-3);
    // the cost of every trial grid is included
    const fine = runSubtask(
      "P4",
      [
        [0, 1],
        [0, 1],
      ],
      { h: 1 / sel.selectedGrid[0] },
      { method: "FDM" },
    );
    expect(r.scalars.nodeSteps).toBeGreaterThan(fine.scalars.nodeSteps);
  });

  it("P5: adaptive sampling meets a tolerance with fewer samples than a uniform grid", () => {
    const adaptiveSpec = {
      problem: "P5",
      params: { samples: 101, referenceSamples: 801, adaptiveSampling: true },
    };
    const adaptive = runSubtask(
      "P5",
      [[400, 800]],
      { h: 64, epsilon: 1e-3 },
      { spec: adaptiveSpec },
    );
    expect(adaptive.meta.sampling.kind).toBe("adaptive-bisection");
    const uniform = runSubtask("P5", [[400, 800]], { h: 4 });
    expect(adaptive.scalars.error).toBeLessThan(5e-4);
    expect(adaptive.scalars.samples).toBeLessThan(uniform.scalars.samples);
    // adaptive samples are denser where the spectrum curves: spacing varies
    expect(adaptive.scalars.meshHMin).toBeLessThan(adaptive.scalars.meshHMax);
  });

  it("honours a time budget through the cancellation signal (exit 3)", () => {
    const heavy = {
      problem: "P3",
      params: { referenceNodes: 4096, coarseNodes: 256, steps: 1000 },
    };
    const r = ams([
      "subtask",
      tmpJson(heavy),
      "--subtask",
      JSON.stringify({ id: "S-0", subdomain: [[0, 1]] }),
      "--params",
      JSON.stringify({ h: 1 / 2048 }),
      "--timeout-ms",
      "0",
    ]);
    expect(r.code).toBe(3);
    expect(r.stdout).toBe("");
    expect(JSON.parse(r.stderr).error.code).toBe("aborted");
    // without the budget the same request completes
    const ok = ams([
      "subtask",
      tmpJson(SPECS.P1),
      "--subtask",
      JSON.stringify({ id: "S-0", subdomain: [[-1, 1]] }),
      "--timeout-ms",
      "60000",
    ]);
    expect(ok.code).toBe(0);
  });

  it("reports invalid input as JSON errors, never as a crash", () => {
    const sub = { id: "S-0", subdomain: [[0, 1]] };
    // P6 has no real solver
    const p6 = ams(["subtask", tmpJson({ problem: "P6" }), "--subtask", JSON.stringify(sub)]);
    expect(p6.code).toBe(2);
    expect(JSON.parse(p6.stderr).error.code).toBe("no_executable_solver");
    // a method that does not solve the problem
    const wrong = ams([
      "subtask",
      tmpJson(SPECS.P1),
      "--method",
      "TMM",
      "--subtask",
      JSON.stringify(sub),
    ]);
    expect(wrong.code).toBe(2);
    // a subdomain outside the domain
    const outside = ams([
      "subtask",
      tmpJson(SPECS.P2),
      "--subtask",
      JSON.stringify({ id: "S-0", subdomain: [[2, 3]] }),
    ]);
    expect(outside.code).toBe(1);
    expect(JSON.parse(outside.stdout).error.message).toMatch(/does not intersect/);
    // an unknown method, an invalid spec, a missing subtask
    expect(
      ams(["subtask", tmpJson(SPECS.P2), "--method", "XYZ", "--subtask", JSON.stringify(sub)]).code,
    ).toBe(1);
    expect(
      ams(["subtask", tmpJson({ problem: "P2", tolerance: -1 }), "--subtask", JSON.stringify(sub)])
        .code,
    ).toBe(1);
    expect(ams(["subtask"]).code).toBe(2);
  });
});
