/**
 * Black-box tests of the finite-element methods (M2c): FEM and AdaptiveFEM as executable methods of
 * P1–P4. Everything goes through the `ams` CLI (the per-subtask contract the platform mirrors:
 * `ams subtask`, the adaptive loop `ams run`, the Decision Engine `ams decide` / `ams predict`) and
 * asserts on JSON — no product import.
 *
 * Accuracy is measured with the solvers' own `scalars.error` (relative L2 against the analytic
 * solution of P1/P4, the spectral solution of P2 and the fine-grid reference of P3); convergence
 * orders are the observed ratios of that error under mesh refinement. Only work-based quantities
 * (nodes, node-steps) and orders are asserted — never wall times.
 */
import { describe, expect, it } from "vitest";
import { ams, amsJson, tmpJson } from "./ams-cli.ts";
import type { Json } from "./helpers.ts";

type Problem = "P1" | "P2" | "P3" | "P4";

const WHOLE: Record<Problem, number[][]> = {
  P1: [[-1, 1]],
  P2: [[0, 1]],
  P3: [[0, 1]],
  P4: [
    [0, 1],
    [0, 1],
  ],
};

/** One subtask through the request-JSON contract of `ams subtask`. */
function solve(
  spec: Json,
  method: string,
  params: Json,
  subdomain: number[][] = WHOLE[spec.problem as Problem],
): Json {
  const request = {
    spec,
    method,
    params,
    subtask: { id: "S-0", subdomain, method, params, cost: 1 },
  };
  return amsJson(["subtask", tmpJson(request)]);
}

/** Observed orders log₂(e_i / e_{i+1}) of errors under repeated halving of h. */
function orders(errors: number[]): number[] {
  return errors.slice(1).map((e, i) => Math.log2((errors[i] as number) / e));
}

function expectOrders(errors: number[], lo: number, hi: number): void {
  expect(errors.every((e) => e > 0 && Number.isFinite(e))).toBe(true);
  for (const p of orders(errors)) {
    expect(p).toBeGreaterThanOrEqual(lo);
    expect(p).toBeLessThanOrEqual(hi);
  }
}

const P1: Json = { problem: "P1" };
const P2: Json = { problem: "P2" };
const P3A: Json = { problem: "P3", params: { profile: "A" } };
const P3C: Json = { problem: "P3", params: { profile: "C" } };
const P4: Json = { problem: "P4" };
/** P2 whose baseline underperforms its forecast, so the loop moves FDM → FEM (see the loop tests). */
const LOOPS_P2: Json = {
  problem: "P2",
  tolerance: 0.002,
  params: { hMin: 0.02, uniformSteps: [0.02, 0.05] },
};

describe("method catalog (M2c)", () => {
  it("FEM and AdaptiveFEM are executable for P1–P4; FVM, BEM and RCWA stay catalog references", () => {
    const methods = amsJson(["catalog", "methods"]) as Json[];
    const byId = (id: string) => methods.find((m) => m.id === id);
    for (const id of ["FEM", "AdaptiveFEM"]) {
      expect(byId(id).executable, id).toBe(true);
      expect(byId(id).problems.sort(), id).toEqual(["P1", "P2", "P3", "P4"]);
      expect(byId(id).family).toBe("finite-element");
    }
    expect(byId("FEM").adaptive).toBe(false);
    expect(byId("AdaptiveFEM").adaptive).toBe(true);
    for (const id of ["FVM", "BEM", "RCWA"]) expect(byId(id).executable, id).toBe(false);
    // the reasons are part of the catalog text, in both languages
    expect(byId("FVM").description.en).toMatch(/flux-form AdaptiveFDM/);
    expect(byId("BEM").description.en).toMatch(/Green's function/);
    expect(byId("RCWA").description.en).toMatch(/TMM/);
    expect(byId("FVM").description.uk).toMatch(/AdaptiveFDM/);
    expect(byId("BEM").description.uk).toMatch(/Гріна/);
    const problems = amsJson(["catalog", "problems"]) as Json[];
    for (const id of ["P1", "P2", "P3", "P4"]) {
      const methodsOf = problems.find((p) => p.id === id).methods;
      expect(methodsOf).toContain("FEM");
      expect(methodsOf).toContain("AdaptiveFEM");
    }
    expect(problems.find((p) => p.id === "P5").methods).not.toContain("FEM");
  });
});

describe("FEM convergence under mesh refinement (ams subtask)", () => {
  it("P1: second order in space against the analytic solution (Crank–Nicolson, consistent mass)", () => {
    const errors = [0.005, 0.0025, 0.00125].map(
      (h) => solve(P1, "FEM", { h, tau: 0.1 * h }).scalars.error,
    );
    expectOrders(errors, 1.7, 2.4);
    expect(errors[2]).toBeLessThan(2e-3);
  });

  it("P2: second order against the spectral solution; consistent mass beats the lumped one", () => {
    const hs = [0.05, 0.025, 0.0125, 0.00625];
    const run = (mass: string) =>
      hs.map((h) => solve(P2, "FEM", { h, tau: Math.min(0.01, 0.4 * h), mass }).scalars.error);
    const consistent = run("consistent");
    const lumped = run("lumped");
    expectOrders(consistent, 1.8, 2.3);
    expectOrders(lumped, 1.7, 2.3);
    for (let i = 0; i < hs.length; i++) {
      expect(consistent[i] as number).toBeLessThan(lumped[i] as number);
    }
  });

  for (const [label, spec] of [
    ["A (two-layer jump on a mesh node)", P3A],
    ["C (smooth k(x))", P3C],
  ] as const) {
    it(`P3 profile ${label}: second order against the fine reference`, () => {
      const errors = [1 / 128, 1 / 256, 1 / 512].map(
        (h) => solve(spec, "FEM", { h }).scalars.error,
      );
      expectOrders(errors, 1.7, 2.5);
    });
  }

  it("P4: second order in space against the analytic mode (Newmark, small fixed Δt)", () => {
    const errors = [1 / 8, 1 / 16, 1 / 32].map(
      (h) => solve(P4, "FEM", { h, tau: 0.002 }).scalars.error,
    );
    expectOrders(errors, 1.8, 2.3);
  });

  it("P4: with the finite-difference time step the FEM error is below FDTD's at every mesh", () => {
    for (const h of [1 / 16, 1 / 32]) {
      const tau = (0.7 * h) / (0.5 * Math.SQRT2);
      const fem = solve(P4, "FEM", { h, tau });
      const fd = solve(P4, "FDTD", { h, tau });
      expect(fem.scalars.error).toBeLessThan(fd.scalars.error);
      expect(fem.meta.scheme).toBe("newmark-average-acceleration");
      expect(fem.scalars.cgIterations).toBeGreaterThan(0);
    }
  });

  it("P4: the explicit central difference (lumped mass) is second order and CG-free", () => {
    const runs = [1 / 8, 1 / 16, 1 / 32].map((h) => solve(P4, "FEM", { h, scheme: "leapfrog" }));
    expectOrders(
      runs.map((r) => r.scalars.error),
      1.8,
      2.3,
    );
    for (const r of runs) {
      expect(r.meta.scheme).toBe("central-difference");
      expect(r.meta.mass).toBe("lumped");
      expect(r.scalars.cgIterations).toBe(0);
    }
  });
});

describe("AdaptiveFEM (h-refinement by an element residual / flux-jump indicator)", () => {
  it("P3: matches the accuracy of a fine uniform FEM mesh with a fraction of the nodes", () => {
    const uniform = solve(P3A, "FEM", { h: 1 / 256 });
    const adaptive = solve(P3A, "AdaptiveFEM", { h: 1 / 32 });
    expect(adaptive.method).toBe("AdaptiveFEM");
    expect(adaptive.meta.grid.kind).toBe("adaptive-dyadic");
    expect(adaptive.meta.grid.indicator).toBe("residual+flux-jump");
    expect(adaptive.scalars.meshHMin).toBeLessThan(adaptive.scalars.meshHMax);
    expect(adaptive.scalars.remeshes).toBeGreaterThan(0);
    expect(adaptive.scalars.error).toBeLessThan(1.5 * uniform.scalars.error);
    expect(adaptive.scalars.nodes).toBeLessThan(0.6 * uniform.scalars.nodes);
  });

  it("P2: the adaptive mesh is graded 2:1 and finer where the bump is", () => {
    const uniform = solve(P2, "FEM", { h: 0.0125, tau: 0.01 });
    const adaptive = solve(P2, "AdaptiveFEM", { h: 0.1, tau: 0.01 });
    expect(adaptive.scalars.error).toBeLessThan(1.5 * uniform.scalars.error);
    expect(adaptive.scalars.nodes).toBeLessThan(0.85 * uniform.scalars.nodes);
    const x: number[] = adaptive.series[0].x;
    const cells = x.slice(1).map((v, i) => v - (x[i] as number));
    for (let i = 1; i < cells.length; i++) {
      const ratio = (cells[i] as number) / (cells[i - 1] as number);
      expect(ratio).toBeLessThan(2 + 1e-9);
      expect(ratio).toBeGreaterThan(0.5 - 1e-9);
    }
    // the finest cells sit around the bump centre x = 0.5
    const finest = Math.min(...cells);
    const at = cells.indexOf(finest);
    expect(Math.abs(((x[at] as number) + (x[at + 1] as number)) / 2 - 0.5)).toBeLessThan(0.3);
  });

  it("`etaMax` and `remeshes` describe the run, not the initial adaptation", () => {
    const frozen = solve(
      { problem: "P3", params: { profile: "A", adaptive: { remeshEvery: 100000 } } },
      "AdaptiveFEM",
      { h: 1 / 32 },
    );
    expect(frozen.scalars.remeshes).toBe(0);
    expect(frozen.scalars.etaMax).toBe(0);
    const live = solve(P3A, "AdaptiveFEM", { h: 1 / 32 });
    expect(live.scalars.etaMax).toBeGreaterThan(0);
  });

  it("P1: refines around the spike against the analytic solution", () => {
    const r = solve(P1, "AdaptiveFEM", { h: 0.1 });
    expect(r.scalars.meshHMin).toBeLessThan(0.02);
    expect(r.scalars.nodes).toBeLessThan(120);
    expect(r.scalars.error).toBeLessThan(0.1);
  });

  it("P4: solve → estimate → mark → refine until the estimate meets ε, counting every trial", () => {
    const r = solve(P4, "AdaptiveFEM", { h: 1 / 8, epsilon: 1e-4 });
    const mr = r.meta.meshRefinement;
    expect(r.method).toBe("AdaptiveFEM");
    expect(mr.indicator).toMatch(/gradient-jump/);
    expect(mr.converged).toBe(true);
    expect(mr.trials.length).toBeGreaterThanOrEqual(2);
    expect(mr.trials.at(-1).estimate).toBeLessThanOrEqual(1e-4);
    expect(mr.trials[0].refinedStripsX).toBeGreaterThanOrEqual(1);
    expect(r.scalars.error).toBeLessThan(1e-4);
    const [nx, ny] = mr.selectedGrid;
    expect(nx).toBeGreaterThan(8);
    // all trial meshes are in the cost: more than one run on the final mesh
    const fine = solve(P4, "FEM", { h: 1 / nx });
    expect(r.scalars.nodeSteps).toBeGreaterThan(fine.scalars.nodeSteps);
    expect(r.fields[0].shape).toEqual([nx + 1, ny + 1]);
    expect(r.meta.nodesX).toHaveLength(nx + 1);
    // a looser tolerance stops earlier
    const loose = solve(P4, "AdaptiveFEM", { h: 1 / 8, epsilon: 1e-2 });
    expect(loose.meta.meshRefinement.trials.length).toBeLessThan(mr.trials.length);
  });
});

describe("AdaptiveFEM mesh bounds Θ.hMin / Θ.hMax (P4)", () => {
  it("never bisects a strip below hMin", () => {
    const free = solve(P4, "AdaptiveFEM", { h: 1 / 8, epsilon: 1e-4 });
    const capped = solve(P4, "AdaptiveFEM", { h: 1 / 8, hMin: 1 / 16, epsilon: 1e-4 });
    expect(free.scalars.meshHMin).toBeLessThan(1 / 16);
    expect(capped.scalars.meshHMin).toBeGreaterThanOrEqual(1 / 16 - 1e-12);
    expect(capped.meta.meshRefinement.selectedGrid[0]).toBeLessThanOrEqual(16);
    expect(capped.scalars.nodeSteps).toBeLessThan(free.scalars.nodeSteps);
    // hMin equal to the start spacing: no refinement is allowed at all
    const none = solve(P4, "AdaptiveFEM", { h: 1 / 8, hMin: 1 / 8, epsilon: 1e-4 });
    expect(none.meta.meshRefinement.trials).toEqual([]);
    expect(none.meta.meshRefinement.selectedGrid).toEqual([8, 8]);
    expect(none.meta.meshRefinement.converged).toBe(false);
  });

  it("P3: hMax caps the base spacing of AdaptiveFEM too", () => {
    const free = solve(P3A, "AdaptiveFEM", { h: 1 / 16 });
    const capped = solve(P3A, "AdaptiveFEM", { h: 1 / 16, hMax: 1 / 128 });
    expect(free.scalars.meshHMax).toBeGreaterThan(1 / 128);
    expect(capped.scalars.meshHMax).toBeLessThanOrEqual(1 / 128 + 1e-12);
    // a plain FEM request ignores the adaptive bound
    expect(solve(P3A, "FEM", { h: 1 / 16, hMax: 1 / 128 }).scalars.meshHMax).toBeCloseTo(
      1 / 16,
      12,
    );
  });

  it("starts no coarser than hMax", () => {
    const r = solve(P4, "AdaptiveFEM", { h: 1 / 4, hMax: 1 / 8, epsilon: 1 });
    expect(r.meta.meshRefinement.trials[0].nx).toBe(8);
    expect(r.scalars.meshHMax).toBeLessThanOrEqual(1 / 8 + 1e-12);
  });
});

describe("FEM subtask contract", () => {
  const cases: [Problem, Json, Json, string][] = [
    ["P1", P1, { h: 0.01, tau: 0.001 }, "analytic"],
    ["P2", P2, { h: 0.025, tau: 0.01 }, "spectral"],
    ["P3", P3A, { h: 1 / 64 }, "fine-grid"],
    ["P4", P4, { h: 1 / 16 }, "analytic"],
  ];
  for (const [problem, spec, params, reference] of cases) {
    it(`${problem}: returns the same ModelResult contract as the finite-difference solvers`, () => {
      const r = solve(spec, "FEM", params);
      expect(r.problem).toBe(problem);
      expect(r.method).toBe("FEM");
      expect(r.simulated).toBe(false);
      expect(r.meta).toMatchObject({ subtask: "S-0", solver: "real", reference });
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
        expect(Number.isFinite(r.scalars[key]), key).toBe(true);
      }
      expect(r.scalars.area).toBeCloseTo(1, 12);
      expect(r.scalars.error).toBeGreaterThan(0);
      expect(r.scalars.error).toBeLessThan(0.5);
      expect(r.scalars.nodeSteps).toBeGreaterThanOrEqual(r.scalars.nodes);
      expect(r.wallTimeMs).toBeGreaterThan(0);
      expect(r.meta.errorDefinition).toMatch(/RMS/);
    });
  }

  it("is deterministic: two runs agree bit for bit (except the wall time)", () => {
    for (const [spec, params] of [
      [P2, { h: 0.025, tau: 0.01 }],
      [P4, { h: 1 / 16 }],
    ] as const) {
      const strip = (r: Json) => ({ ...r, wallTimeMs: 0, meta: { ...r.meta, referenceMs: 0 } });
      expect(strip(solve(spec, "AdaptiveFEM", params))).toEqual(
        strip(solve(spec, "AdaptiveFEM", params)),
      );
    }
  });

  it("without a subtask, `ams subtask` solves the whole problem as one task", () => {
    const r = amsJson(["subtask", tmpJson(P2), "--method", "FEM", "--params", '{"h":0.025}']);
    expect(r.meta.subtask).toBeNull();
    expect(r.scalars.area).toBeCloseTo(1, 12);
    expect(r.scalars.error).toBeGreaterThan(0);
  });

  it("subdomains take the interface data of the reference: the aggregate error is of the whole one's size", () => {
    const aggregate = (parts: Json[]) => {
      const area = parts.reduce((s, p) => s + p.scalars.area, 0);
      return Math.sqrt(parts.reduce((s, p) => s + p.scalars.area * p.scalars.error ** 2, 0) / area);
    };
    // Fixing the exact nodal value at the cut changes the Galerkin solution next to it (it is no
    // longer the energy-optimal one): the aggregate is of the same size, not identical (≈ 1.6× at
    // the peak of the P2 bump; the finite-difference solvers show ≈ 1.15×).
    const p2 = { h: 0.025, tau: 0.01 };
    const whole = solve(P2, "FEM", p2);
    const halves = [solve(P2, "FEM", p2, [[0, 0.5]]), solve(P2, "FEM", p2, [[0.5, 1]])];
    expect(aggregate(halves)).toBeGreaterThan(0.5 * whole.scalars.error);
    expect(aggregate(halves)).toBeLessThan(2 * whole.scalars.error);
    const p3 = { h: 1 / 128 };
    const whole3 = solve(P3A, "FEM", p3);
    const halves3 = [solve(P3A, "FEM", p3, [[0, 0.5]]), solve(P3A, "FEM", p3, [[0.5, 1]])];
    expect(aggregate(halves3)).toBeGreaterThan(0.5 * whole3.scalars.error);
    expect(aggregate(halves3)).toBeLessThan(2 * whole3.scalars.error);
    // P4: boxes take the analytic boundary data, so refining the decomposition never raises the error
    const boxes = [0, 0.5].flatMap((x) =>
      [0, 0.5].map((y) =>
        solve(P4, "FEM", { h: 1 / 16 }, [
          [x, x + 0.5],
          [y, y + 0.5],
        ]),
      ),
    );
    expect(aggregate(boxes)).toBeLessThan(1.1 * solve(P4, "FEM", { h: 1 / 16 }).scalars.error);
  });
});

describe("FEM input validation", () => {
  const request = (spec: Json, method: string, params: Json) =>
    tmpJson({
      spec,
      method,
      params,
      subtask: { id: "S-0", method, params, cost: 1 },
    });

  it("refuses combinations it cannot run, with exit code 1 and a reason", () => {
    for (const [spec, params, pattern] of [
      [P4, { h: 1 / 16, scheme: "explicit" }, /scheme 'explicit' is not defined for FEM on P4/],
      [P4, { h: 1 / 16, scheme: "leapfrog", mass: "consistent" }, /needs the lumped mass/],
      [P3A, { h: 1 / 64, scheme: "leapfrog" }, /leapfrog.*not defined/],
    ] as const) {
      const r = ams(["subtask", request(spec, "FEM", params)]);
      expect(r.code, r.stderr).toBe(1);
      expect(JSON.parse(r.stderr || r.stdout).error.message).toMatch(pattern);
    }
  });

  it("P2: a wave scheme falls back to the problem's own scheme, as AdaptiveFDM does", () => {
    const wave = solve(P2, "FEM", { h: 0.05, tau: 0.01, scheme: "leapfrog" });
    const own = solve(P2, "FEM", { h: 0.05, tau: 0.01 });
    expect(wave.meta.scheme).toBe("crank-nicolson");
    expect(wave.scalars.error).toBe(own.scalars.error);
  });

  it("has no solver for P5 (a stationary spectral problem): exit code 2", () => {
    const r = ams(["subtask", request({ problem: "P5" }, "FEM", {})]);
    expect(r.code).toBe(2);
    expect(JSON.parse(r.stderr).error.code).toBe("no_executable_solver");
  });

  it("explicit forward Euler is clamped to the stable step (no blow-up)", () => {
    const r = solve({ problem: "P2", params: { scheme: "explicit" } }, "FEM", {
      h: 0.0125,
      tau: 0.01,
    });
    expect(r.scalars.error).toBeLessThan(0.05);
    expect(r.scalars.dtMax).toBeLessThan(0.01);
    expect(r.meta.scheme).toBe("explicit");
  });
});

describe("FEM work is charged in budget units (planner = solver)", () => {
  const request = (spec: Json, method: string, params: Json) =>
    tmpJson({ spec, method, params, subtask: { id: "S-0", method, params, cost: 1 } });
  const P4_BIG = { h: 1 / 128 };

  it("a P4 FEM subtask that exceeds the budget in work units is refused by the solver", () => {
    // 129² nodes × 65 steps ≈ 1.1·10⁶ node-steps: well within 10⁷ as plain node-steps for FDTD …
    const fd = ams(["subtask", request(P4, "FDTD", P4_BIG), "--max-node-steps", "1e7"]);
    expect(fd.code, fd.stderr).toBe(0);
    // … but 12 budget units per FEM node-step make it 1.3·10⁷: FEM is stopped (work_budget, exit 1)
    const fem = ams(["subtask", request(P4, "FEM", P4_BIG), "--max-node-steps", "1e7"]);
    expect(fem.code).toBe(1);
    expect(JSON.parse(fem.stderr || fem.stdout).error.code).toBe("work_budget");
    // with room for 12 units per node-step it runs, and reports plain node-steps
    const ok = amsJson(["subtask", request(P4, "FEM", P4_BIG), "--max-node-steps", "5e8"]);
    expect(ok.scalars.nodeSteps).toBeGreaterThan(1e6);
    expect(ok.scalars.cgIterations).toBeGreaterThan(0);
  });

  it("AdaptiveFEM refines only as far as the budget allows instead of throwing mid-march", () => {
    const spec = { ...P4, tolerance: 1e-6 };
    const params = { h: 1 / 8, epsilon: 1e-6 };
    const free = amsJson(["subtask", request(spec, "AdaptiveFEM", params)]);
    const nominal = amsJson(["subtask", request(spec, "FEM", { h: 1 / 8 })]);
    expect(free.meta.meshRefinement.trials.length).toBeGreaterThan(1);
    // room for the start mesh and a little more: the refinement stops, the run still returns
    const budget = String(Math.ceil((nominal.scalars.nodeSteps * 12) / 1000) * 1000 * 3);
    const capped = amsJson([
      "subtask",
      request(spec, "AdaptiveFEM", params),
      "--max-node-steps",
      budget,
    ]);
    expect(capped.meta.meshRefinement.converged).toBe(false);
    expect(capped.scalars.nodeSteps).toBeLessThan(free.scalars.nodeSteps);
    expect(capped.meta.meshRefinement.trials.length).toBeLessThan(
      free.meta.meshRefinement.trials.length,
    );
    expect(capped.scalars.error).toBeGreaterThan(0);
  });

  it("the refinement trials share one budget: charged work never exceeds it, no trial throws", () => {
    // sub-box with nonzero Dirichlet data (CG needs more than the nominal 12 units there)
    const box = [
      [0.1, 0.9],
      [0.1, 0.9],
    ];
    const params = { h: 0.2, epsilon: 1e-8 };
    const run = (budget?: number) => {
      const req = {
        spec: P4,
        method: "AdaptiveFEM",
        params,
        subtask: { id: "S-0", subdomain: box, method: "AdaptiveFEM", params, cost: 1 },
      };
      return amsJson([
        "subtask",
        tmpJson(req),
        ...(budget === undefined ? [] : ["--max-node-steps", String(budget)]),
      ]);
    };
    const free = run();
    expect(free.meta.meshRefinement.trials.length).toBeGreaterThan(1);
    const first = free.scalars.work as number;
    expect(first).toBeGreaterThan(0);
    // budgets between "start mesh only" and "everything": whatever fits is returned, never more
    for (const share of [0.15, 0.3, 0.5, 0.7, 0.9]) {
      const budget = Math.ceil(first * share);
      const r = ams([
        "subtask",
        tmpJson({
          spec: P4,
          method: "AdaptiveFEM",
          params,
          subtask: { id: "S-0", subdomain: box, method: "AdaptiveFEM", params, cost: 1 },
        }),
        "--max-node-steps",
        String(budget),
      ]);
      if (r.code === 0) {
        const out = JSON.parse(r.stdout);
        expect(out.scalars.work, `share ${share}`).toBeLessThanOrEqual(budget);
      } else {
        // only the start mesh itself may exceed the budget (refused up front, exit 1)
        expect(JSON.parse(r.stderr || r.stdout).error.code, `share ${share}`).toBe("work_budget");
      }
    }
  });

  it("a loop under a work budget never loses an iteration to a WorkBudgetError inside the solver", () => {
    // P4 rough task: the engine picks AdaptiveFEM at iteration 1 (12 budget units per node-step)
    const spec = {
      problem: "P4",
      tolerance: 1e-3,
      params: { grid: 24 },
      featureOverrides: { nu: 0.7, H: 0.7, G: 0.7 },
    };
    for (const budget of ["3e7", "3e6"]) {
      const out = amsJson(["run", tmpJson(spec), "--work-budget", budget, "--max-iterations", "6"]);
      const thrown = out.events.filter(
        (e: Json) => e.kind === "solver-error" && /work budget exceeded/.test(e.message ?? ""),
      );
      expect(thrown, budget).toEqual([]);
      expect(
        out.trace.some((row: Json) => row.status === "ok"),
        budget,
      ).toBe(true);
      // what the planner refuses is refused before dispatch, with the planned units in the message
      const planned = out.events.filter((x: Json) => x.kind === "work-budget");
      for (const e of planned) expect(e.message).toMatch(/work budget exceeded: .* plans /);
      // … and a refused strategy is not proposed again over another resource set
      expect(planned.length, budget).toBeLessThanOrEqual(1);
    }
  });
});

describe("Decision Engine: FEM and AdaptiveFEM among the executable methods", () => {
  const decide = (spec: Json): Json =>
    amsJson(["decide", "--solver", "real", tmpJson(spec), "--top", "400"]);
  const admissible = (out: Json, id: string): boolean =>
    out.candidates.some((c: Json) => c.method === id && c.admissible);

  it("lists them with F(m) scores; FVM, BEM and RCWA stay rejected as not executable", () => {
    const out = decide(P4);
    const scores = (id: string) => out.methodScores.find((m: Json) => m.method === id);
    for (const id of ["FEM", "AdaptiveFEM"]) {
      expect(scores(id).eligible, id).toBe(true);
      for (const k of ["A", "T", "R", "S", "F"]) expect(Number.isFinite(scores(id)[k])).toBe(true);
      expect(out.candidates.some((c: Json) => c.method === id)).toBe(true);
    }
    for (const id of ["FVM", "BEM", "RCWA"]) {
      expect(scores(id).eligible, id).toBe(false);
      const c = out.candidates.find((x: Json) => x.method === id);
      expect(c.admissible).toBe(false);
      expect(c.rejections.map((r: Json) => r.code)).toContain("not-executable");
    }
  });

  it("the default specs of P1–P5 and the thesis fixture choose what they chose before FEM existed", () => {
    // M2c must not change the choice of a task where FEM is not competitive: FEM only moves the
    // floor of the method-fit scale (a constant for every method), never the scale itself.
    const expected: Record<string, [string, string]> = {
      P1: ["FDM", "L3"],
      P2: ["FDM", "L3"],
      P3: ["FDM", "L3"],
      P4: ["FDTD", "L3"],
      P5: ["TMM", "L4"],
    };
    for (const [problem, [method, level]] of Object.entries(expected)) {
      for (const extra of [[], ["--solver", "real"]]) {
        const out = amsJson(["decide", tmpJson({ problem }), ...extra]);
        expect([out.selected.method, out.selected.level], `${problem} ${extra}`).toEqual([
          method,
          level,
        ]);
      }
    }
    const thesis = amsJson(["decide", "--fixture", "thesis-dashboard-example"]);
    expect(thesis.selected.method).toBe("AdaptiveFDM");
    expect(thesis.selected.level).toBe("L5");
  });

  it("table 2.1: FEM is admissible in every tier, AdaptiveFEM from the adaptive tier on", () => {
    const base = decide(P4);
    expect(base.tier).toBe("base");
    expect(admissible(base, "FEM")).toBe(true);
    expect(admissible(base, "AdaptiveFEM")).toBe(false);
    const reasons = base.candidates
      .filter((c: Json) => c.method === "AdaptiveFEM")
      .flatMap((c: Json) => c.rejections.map((r: Json) => r.code));
    expect(reasons).toContain("tier-policy");
    const rough = decide({ ...P3A, featureOverrides: { nu: 0.75, H: 0.72, coupling: 0.68 } });
    expect(rough.tier).toBe("adaptive");
    expect(admissible(rough, "FEM")).toBe(true);
    expect(admissible(rough, "AdaptiveFEM")).toBe(true);
  });

  it("F(m) ranks FEM above FDM only for rough tasks, and costs it more time and resources", () => {
    const smooth = decide(P2).methodScores;
    const rough = decide({
      ...P2,
      featureOverrides: { nu: 0.75, H: 0.72, coupling: 0.68 },
    }).methodScores;
    const get = (scores: Json[], id: string) => scores.find((m: Json) => m.method === id);
    expect(get(smooth, "FEM").F).toBeLessThan(get(smooth, "FDM").F);
    expect(get(rough, "FEM").F).toBeGreaterThan(get(rough, "FDM").F);
    for (const scores of [smooth, rough]) {
      expect(get(scores, "FEM").T).toBeGreaterThan(get(scores, "FDM").T);
      expect(get(scores, "FEM").R).toBeGreaterThan(get(scores, "FDM").R);
      expect(get(scores, "AdaptiveFEM").T).toBeGreaterThan(get(scores, "AdaptiveFDM").T);
    }
  });

  it("FEM is not offered for the stationary optics problem P5", () => {
    const out = amsJson(["decide", "--solver", "real", tmpJson({ problem: "P5" }), "--top", "400"]);
    const fem = out.candidates.find((c: Json) => c.method === "FEM");
    expect(fem.admissible).toBe(false);
    expect(out.selected.method).toBe("TMM");
  });

  it("`ams predict` takes hMax as the nominal step of AdaptiveFEM, like AdaptiveFDM", () => {
    for (const method of ["AdaptiveFDM", "AdaptiveFEM"]) {
      const r = amsJson([
        "predict",
        "--fixture",
        "layered-heat",
        "--strategy",
        JSON.stringify({ method, hMin: 0.0005, hMax: 0.004 }),
      ]);
      expect(r.strategy.params.h, method).toBe(0.004);
    }
  });

  it("a forecast rescaled to the trained model's level is labelled `anchored`, never `ml`", () => {
    const out = amsJson(["run", tmpJson(LOOPS_P2), "--predictor", "bundled"]);
    const sources = new Set(out.trace.map((row: Json) => row.forecast.source));
    expect(sources.has("ml")).toBe(true); // FDM rows: the trained model
    const fe = out.trace.filter((row: Json) => /FEM$/.test(row.method));
    expect(fe.length).toBeGreaterThan(0);
    for (const row of fe) expect(row.forecast.source).toBe("anchored");
    // without a trained model nothing is rescaled: plain heuristic, as before
    const plain = amsJson(["run", tmpJson(LOOPS_P2)]);
    for (const row of plain.trace) expect(row.forecast.source).toBe("heuristic");
  });

  it("the ML Predictor is trained on FDM/AdaptiveFDM only: FEM falls back to the heuristic", () => {
    for (const method of ["FEM", "AdaptiveFEM", "AdaptiveFDM"]) {
      const r = amsJson([
        "predict",
        "--fixture",
        "layered-heat",
        "--strategy",
        JSON.stringify({ method, hMin: 0.0005, hMax: 0.004 }),
      ]);
      expect(r.forecast.source, method).toBe(method === "AdaptiveFDM" ? "ml" : "heuristic");
      for (const k of ["timeMs", "error", "memoryMB", "nodes"]) {
        expect(r.forecast[k]).toBeGreaterThan(0);
      }
    }
  });
});

describe("adaptive loop on a high-complexity task (ams run)", () => {
  const rough = (spec: Json): Json => ({
    ...spec,
    featureOverrides: { nu: 0.75, H: 0.72, coupling: 0.68 },
  });
  const LOOPS: Record<string, Json> = {
    P1: rough({ problem: "P1", tolerance: 0.06 }),
    P2: rough({
      problem: "P2",
      tolerance: 0.01,
      params: { hMin: 0.02, uniformSteps: [0.02, 0.05] },
    }),
    P3: rough({
      problem: "P3",
      tolerance: 0.01,
      params: { profile: "B", contrast: 100, referenceNodes: 512, coarseNodes: 64, steps: 100 },
    }),
  };

  for (const [id, spec] of Object.entries(LOOPS)) {
    it(`${id}: the Decision Engine chooses a finite-element method and the history shows it`, () => {
      const out = amsJson(["run", tmpJson(spec)]);
      expect(["converged", "max-iterations"]).toContain(out.status);
      expect(out.simulated).toBe(false);
      // table 2.1: C ≥ C₁ → the adaptive tier (local decomposition) or higher
      expect(["adaptive", "intelligent"]).toContain(out.trace[0].tier);
      // iteration 0 is the classic baseline probe with the best F(m): a rough task favours FEM
      expect(out.trace[0].method).toBe("FEM");
      expect(out.trace[0].level).toBe("L3");
      const fe = out.trace.filter((row: Json) => /FEM$/.test(row.method));
      expect(fe.length).toBeGreaterThan(0);
      for (const row of out.trace) {
        expect(["ok", "solver-error"]).toContain(row.status);
        for (const method of Object.keys(row.methodMix)) {
          expect(["FDM", "AdaptiveFDM", "FEM", "AdaptiveFEM"]).toContain(method);
        }
      }
      for (const row of fe) {
        expect(row.status).toBe("ok");
        expect(row.error).toBeGreaterThan(0);
        expect(row.forecast.error).toBeGreaterThan(0);
        expect(row.ratio.error).toBeGreaterThan(0);
        expect(row.memoryMB).toBeGreaterThan(0);
      }
      if (out.status === "converged") {
        expect(out.trace.at(-1).error).toBeLessThanOrEqual(out.epsilon);
      }
    });
  }

  it("with the trained predictor the FEM forecast keeps the model's scale: smooth P1/P4 stay on FDM/FDTD", () => {
    // The ML predictor does not cover FEM; its heuristic fallback is anchored to the learned scale
    // of the FDM twin (orders of magnitude optimistic otherwise, which would hand FEM every task).
    for (const spec of [
      { problem: "P1", tolerance: 0.05 },
      { problem: "P4", tolerance: 1e-3, params: { grid: 24 } },
    ]) {
      const out = amsJson(["run", tmpJson(spec), "--predictor", "bundled"]);
      expect(out.status).toBe("converged");
      for (const row of out.trace) expect(["FDM", "FDTD"]).toContain(row.method);
    }
  });

  it("a plain smooth task still starts with the finite-difference baseline", () => {
    const out = amsJson(["run", tmpJson({ problem: "P1", tolerance: 0.05 })]);
    expect(out.trace[0].method).toBe("FDM");
    expect(out.trace[0].tier).toBe("base");
  });

  it("the thesis history FDM → FEM appears when the baseline underperforms its forecast (P2)", () => {
    const out = amsJson([
      "run",
      tmpJson({
        problem: "P2",
        tolerance: 0.002,
        params: { hMin: 0.02, uniformSteps: [0.02, 0.05] },
      }),
    ]);
    const methods = out.trace.map((row: Json) => row.method);
    expect(methods[0]).toBe("FDM");
    expect(methods).toContain("FEM");
    expect(out.status).toBe("converged");
  });

  it("different subdomains get different methods (SPEC §3.3): FEM in smooth regions, AdaptiveFEM near interfaces", () => {
    const spec = {
      problem: "P3",
      params: { profile: "B", contrast: 100 },
      featureOverrides: { nu: 0.9, H: 0.9, G: 0.9, N: 100000 },
    };
    const out = amsJson(["decompose", tmpJson(spec), "--level", "L5", "--method", "AdaptiveFEM"]);
    expect(out.tier).toBe("intelligent");
    const bySubdomain: Json[] = out.subdomains;
    const methods = new Set(bySubdomain.map((s) => s.method));
    expect([...methods].sort()).toEqual(["AdaptiveFEM", "FEM"]);
    const local = (m: string) =>
      bySubdomain.filter((s) => s.method === m).map((s) => s.localComplexity as number);
    // the adaptive method takes the high-gradient subdomains, the plain one the smooth ones
    expect(Math.min(...local("AdaptiveFEM"))).toBeGreaterThan(Math.max(...local("FEM")));
  });
});

describe("FEM through the platform pieces that carry methods", () => {
  it("`ams subtask` records the FEM method and the discretisation in the result meta", () => {
    const r = solve(P3A, "AdaptiveFEM", { h: 1 / 32 });
    expect(r.method).toBe("AdaptiveFEM");
    expect(r.meta.discretisation).toBe("linear-lagrange-fem");
    expect(r.meta.conductivity).toMatch(/element-wise/);
    const p4 = solve(P4, "FEM", { h: 1 / 8 });
    expect(p4.meta.discretisation).toBe("bilinear-q1-fem");
  });
});
