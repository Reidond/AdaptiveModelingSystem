/**
 * Black-box integration tests of the M2a numerical solvers: they spawn the `ams` CLI
 * (`ams solve`, `ams experiment`, `ams metrics`) and assert on the JSON it prints — never importing
 * product code. Tolerances come from the M2a brief; independent closed forms (Gaussian, damped
 * mode, Fresnel/absentee-layer optics) are recomputed here from first principles.
 */
import { spawnSync } from "node:child_process";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import type { Json } from "./helpers.ts";

const bin = path.resolve(import.meta.dirname, "../packages/core/bin/ams.mjs");

function ams(args: string[]) {
  const t0 = performance.now();
  const r = spawnSync(process.execPath, [bin, ...args], {
    encoding: "utf8",
    maxBuffer: 256 * 1024 * 1024,
  });
  return {
    code: r.status,
    stdout: r.stdout,
    stderr: r.stderr,
    elapsedMs: performance.now() - t0,
  };
}

/** Runs a command that must succeed and returns its parsed stdout. */
function amsJson(args: string[]): Json {
  const r = ams(args);
  expect(r.stderr, `stderr of ams ${args.join(" ")}`).toBe("");
  expect(r.code, `exit code of ams ${args.join(" ")}`).toBe(0);
  return JSON.parse(r.stdout);
}

function solve(problem: string, variant: string, params: object = {}, extra: string[] = []): Json {
  return amsJson([
    "solve",
    problem,
    "--variant",
    variant,
    "--params",
    JSON.stringify(params),
    ...extra,
  ]);
}

const series = (out: Json, name: string): { x: number[]; y: number[] } =>
  out.result.series.find((s: Json) => s.name === name);

/** Wall-clock budget for one `ams experiment` run on the 8-vCPU test machine (measured ≈ 0.3–3 s). */
const EXPERIMENT_BUDGET_MS = 30_000;
/** Budget for the 4096-cell P3 reference (measured ≈ 0.1 s of solver time). */
const P3_REFERENCE_BUDGET_MS = 10_000;

// ───────────────────────────── P1 ─────────────────────────────

describe("P1 — 1D diffusion vs the analytic Gaussian", () => {
  const D = 0.01;
  const analytic = (x: number, t: number) =>
    Math.exp(-(x * x) / (4 * D * t)) / Math.sqrt(4 * Math.PI * D * t);

  for (const variant of ["uniform", "adaptive"] as const) {
    it(`${variant}: max relative error < 1 % at the reported points (t = 0.05)`, () => {
      const out = solve("P1", variant);
      const rows = out.result.meta.probes.filter((r: Json) => r.t === 0.05);
      expect(rows.map((r: Json) => r.x)).toEqual([-1, -0.5, 0, 0.5, 1]);
      for (const r of rows) {
        expect(r.relativeErrorPercent).toBeLessThan(1);
        // the reported "analytic" column is the true Gaussian
        expect(r.analytic).toBeCloseTo(analytic(r.x, 0.05), 12);
      }
      expect(out.result.meta.errorsByTime["0.05"].maxRelativeErrorPercent).toBeLessThan(1);
      // x = 0 is the only point with non-negligible u: no fallback there, the fallback elsewhere
      expect(rows.find((r: Json) => r.x === 0).fallback).toBe(false);
      expect(rows.find((r: Json) => r.x === 1).fallback).toBe(true);
      // peak value is NOT the thesis' 0.1784: D = 0.01 gives 12.6157
      expect(rows.find((r: Json) => r.x === 0).analytic).toBeCloseTo(12.6157, 3);
    });
  }

  it("adaptive uses far fewer nodes than the uniform h = 0.01 grid, with comparable accuracy", () => {
    const u = solve("P1", "uniform", {}, ["--summary"]).result;
    const a = solve("P1", "adaptive", {}, ["--summary"]).result;
    expect(u.scalars.nodes).toBe(201);
    expect(a.scalars.nodesMean).toBeLessThan(0.5 * u.scalars.nodes);
    expect(a.scalars.hMin).toBeGreaterThanOrEqual(0.01 - 1e-9);
    expect(a.scalars.hMax).toBeLessThanOrEqual(0.1 + 1e-9);
    expect(a.scalars.relativeL2Percent).toBeLessThan(2 * u.scalars.relativeL2Percent + 0.5);
  });

  it("uniform run honours h = 0.01 and Δt = 0.001 (explicit CFL ≤ 0.45)", () => {
    const u = solve("P1", "uniform", {}, ["--summary"]).result;
    expect(u.scalars.dtMax).toBeCloseTo(0.001, 12);
    expect(u.scalars.cflMax).toBeLessThanOrEqual(0.45);
    expect(u.scalars.hMin).toBeCloseTo(0.01, 9);
  });

  it("the reference variant is the analytic solution (zero error)", () => {
    const out = solve("P1", "reference");
    expect(out.result.scalars.maxRelativeErrorPercent).toBe(0);
    expect(out.result.scalars.relativeL2Percent).toBe(0);
  });
});

// ───────────────────────────── P2 ─────────────────────────────

describe("P2 — 1D diffusion with adaptive cells", () => {
  const uniform = solve("P2", "uniform", {}, ["--summary"]).result;
  const coarse = solve("P2", "coarse", {}, ["--summary"]).result;
  const adaptive = solve("P2", "adaptive", {}, ["--summary"]).result;

  it("uniform grids have 101 and 21 nodes (h = 0.01 / 0.05)", () => {
    expect(uniform.scalars.nodes).toBe(101);
    expect(coarse.scalars.nodes).toBe(21);
  });

  it("adaptive uses fewer nodes than uniform h = 0.01", () => {
    expect(adaptive.scalars.nodesMax).toBeLessThan(uniform.scalars.nodes);
    expect(adaptive.scalars.nodesMean).toBeLessThan(uniform.scalars.nodes);
  });

  it("adaptive max error ≤ 2× the fine-grid error and < the h = 0.05 error", () => {
    expect(adaptive.scalars.maxError).toBeLessThanOrEqual(2 * uniform.scalars.maxError);
    expect(adaptive.scalars.maxError).toBeLessThan(coarse.scalars.maxError);
    // nodal error as well (the error definition used by the thesis' table 4.6)
    expect(adaptive.scalars.maxNodalError).toBeLessThanOrEqual(2 * uniform.scalars.maxNodalError);
    expect(adaptive.scalars.maxNodalError).toBeLessThan(coarse.scalars.maxNodalError);
  });

  it("the mesh respects h_min = 0.01 and h_max = 0.1", () => {
    expect(adaptive.scalars.hMin).toBeGreaterThanOrEqual(0.01 - 1e-9);
    expect(adaptive.scalars.hMax).toBeLessThanOrEqual(0.1 + 1e-9);
    expect(adaptive.meta.grid.splitThreshold).toBe(0.05);
    expect(adaptive.meta.grid.mergeThreshold).toBe(0.01);
  });

  it("the spectral reference reproduces the initial mass decay (error 0 by definition)", () => {
    const ref = solve("P2", "reference", {}, ["--summary"]).result;
    expect(ref.scalars.maxError).toBe(0);
  });

  it("halving h reduces the error ~4× (second order)", () => {
    const e = (h: number) =>
      solve("P2", "uniform", { uniformSteps: [h, 0.05] }, ["--summary"]).result.scalars
        .maxNodalError;
    const ratio = e(0.02) / e(0.01);
    expect(ratio).toBeGreaterThan(2.5);
    expect(ratio).toBeLessThan(6);
  });
});

// ───────────────────────────── P3 ─────────────────────────────

describe("P3 — heterogeneous heat conduction", () => {
  for (const profile of ["A", "B", "C", "D"] as const) {
    describe(`profile ${profile}`, () => {
      const coarse = solve("P3", "coarse", { profile }, ["--summary"]).result;
      const adaptive = solve("P3", "adaptive", { profile }, ["--summary"]).result;

      it("adaptive L2 error < coarse L2 error (against the 4096-cell reference)", () => {
        expect(coarse.scalars.l2ErrorPercent).toBeGreaterThan(0);
        expect(adaptive.scalars.l2ErrorPercent).toBeLessThan(coarse.scalars.l2ErrorPercent);
        expect(adaptive.scalars.maxErrorPercent).toBeLessThan(coarse.scalars.maxErrorPercent);
      });

      it("adaptive effective Nx < reference Nx, within the dyadic Δx bounds", () => {
        expect(adaptive.scalars.Nx).toBeLessThan(4096);
        expect(adaptive.scalars.Nx).toBeGreaterThan(coarse.scalars.Nx);
        expect(adaptive.scalars.dxMax).toBeLessThanOrEqual(1 / 256 + 1e-12);
        expect(adaptive.scalars.dxMin).toBeGreaterThanOrEqual(1 / 2048 - 1e-12);
        expect(adaptive.scalars.Nt).toBe(1000);
        // Work-based speedup (reference node-steps / adaptive node-steps) is deterministic; wall-clock
        // speedup is reported but not asserted, because it is noisy on shared CI runners.
        expect(adaptive.scalars.costRatio).toBeGreaterThan(1);
        expect(adaptive.scalars.speedup).toBeGreaterThan(0);
      });

      it("reports the coarse run's table columns (Nx, Δx, N_t, time, errors, speedup)", () => {
        expect(coarse.scalars.Nx).toBe(256);
        expect(coarse.scalars.dxMin).toBeCloseTo(1 / 256, 12);
        expect(coarse.scalars.dxMax).toBeCloseTo(1 / 256, 12);
        expect(coarse.scalars.Nt).toBe(1000);
        expect(coarse.wallTimeMs).toBeGreaterThan(0);
        expect(coarse.scalars.costRatio).toBeGreaterThan(1);
        expect(coarse.scalars.speedup).toBeGreaterThan(0);
      });
    });
  }

  it("reference (4096 cells) runs within the documented time budget", () => {
    const r = ams(["solve", "P3", "--variant", "reference", "--summary"]);
    expect(r.code).toBe(0);
    const out = JSON.parse(r.stdout).result;
    expect(out.scalars.Nx).toBe(4096);
    expect(out.scalars.dxMin).toBeCloseTo(1 / 4096, 12);
    expect(out.wallTimeMs).toBeLessThan(P3_REFERENCE_BUDGET_MS);
    expect(r.elapsedMs).toBeLessThan(P3_REFERENCE_BUDGET_MS);
  });

  it("the explicit scheme respects αΔt/Δx² ≤ 0.45 (uniform and adaptive)", () => {
    for (const variant of ["coarse", "adaptive"]) {
      const out = solve("P3", variant, { scheme: "explicit" }, [
        "--summary",
        "--no-compare",
      ]).result;
      expect(out.scalars.cflMax).toBeLessThanOrEqual(0.45 + 1e-12);
      expect(out.scalars.cflMax).toBeGreaterThan(0.4); // the step is CFL-limited, not tiny
    }
    // a tighter limit is honoured as well
    const tight = solve("P3", "coarse", { scheme: "explicit", cflLimit: 0.2 }, [
      "--summary",
      "--no-compare",
    ]);
    expect(tight.result.scalars.cflMax).toBeLessThanOrEqual(0.2 + 1e-12);
  });

  it("honours the time-step override τ (--tau): implicit N_t = ⌈T/τ⌉, explicit τ only lowers the CFL step", () => {
    const run = (params: object, tau?: number) =>
      solve("P3", "coarse", params, [
        "--summary",
        "--no-compare",
        ...(tau === undefined ? [] : ["--tau", String(tau)]),
      ]).result;
    // implicit (Crank–Nicolson): the step is τ instead of T/steps (T = 1)
    const base = run({});
    expect(base.scalars.Nt).toBe(1000);
    const fine = run({}, 1 / 4000);
    const rough = run({}, 0.01);
    expect(rough.scalars.Nt).toBe(100);
    expect(rough.scalars.dtMax).toBeCloseTo(0.01, 12);
    expect(fine.scalars.Nt).toBe(4000);
    expect(fine.scalars.nodeSteps).toBeGreaterThan(base.scalars.nodeSteps);
    expect(rough.scalars.nodeSteps).toBeLessThan(base.scalars.nodeSteps);
    expect(rough.scalars.uMax).not.toBe(base.scalars.uMax); // the discretisation really changed
    // explicit: τ is an upper bound for the CFL-limited step, never a way past CFL ≤ 0.45
    const free = run({ scheme: "explicit" });
    const tau = free.scalars.dtMax / 4;
    const capped = run({ scheme: "explicit" }, tau);
    expect(capped.scalars.dtMax).toBeLessThanOrEqual(tau * (1 + 1e-9));
    expect(capped.scalars.Nt).toBeGreaterThanOrEqual(free.scalars.Nt * 3.5);
    expect(capped.scalars.cflMax).toBeLessThanOrEqual(0.45 + 1e-12);
    const loose = run({ scheme: "explicit" }, free.scalars.dtMax * 100);
    expect(loose.scalars.Nt).toBe(free.scalars.Nt);
    expect(loose.scalars.cflMax).toBeLessThanOrEqual(0.45 + 1e-12);
  });

  it("rejects a non-positive --tau (usage) and --tau for problems without a time step override", () => {
    expect(ams(["solve", "P3", "--tau", "0"]).code).toBe(2);
    expect(ams(["solve", "P3", "--tau", "abc"]).code).toBe(2);
    const p4 = ams(["solve", "P4", "--tau", "0.01"]);
    expect(p4.code).toBe(1);
    expect(JSON.parse(p4.stdout).error.code).toBe("unsupported_option");
  });

  it("is deterministic and seeded (profile D)", () => {
    const strip = (o: Json) => ({
      s: o.result.series,
      c: { ...o.result.scalars, speedup: 0, referenceWallTimeMs: 0 },
    });
    const a = solve("P3", "coarse", { profile: "D", seed: 7 }, ["--no-compare"]);
    const b = solve("P3", "coarse", { profile: "D", seed: 7 }, ["--no-compare"]);
    const c = solve("P3", "coarse", { profile: "D", seed: 8 }, ["--no-compare"]);
    expect(strip(a)).toEqual(strip(b));
    expect(series(a, "k(x)").y).not.toEqual(series(c, "k(x)").y);
    // correlated: neighbouring dense samples (Δx = 0.0025) differ by far less than the spread
    const k = series(a, "k(x)").y;
    const mean = k.reduce((s, v) => s + v, 0) / k.length;
    const sd = Math.sqrt(k.reduce((s, v) => s + (v - mean) ** 2, 0) / k.length);
    const step = Math.max(...k.slice(1).map((v, i) => Math.abs(v - (k[i] as number))));
    expect(step).toBeLessThan(sd);
  });

  it("k(x) profiles have the documented structure (A two-layer, B three-layer, C sinusoid)", () => {
    const kA = series(solve("P3", "coarse", { profile: "A" }, ["--no-compare"]), "k(x)");
    const levelsA = new Set(kA.y.map((v) => v.toPrecision(6)));
    expect(levelsA.size).toBe(2);
    expect(Math.max(...kA.y) / Math.min(...kA.y)).toBeCloseTo(10, 9);
    const kB = series(solve("P3", "coarse", { profile: "B" }, ["--no-compare"]), "k(x)");
    expect(new Set(kB.y.map((v) => v.toPrecision(6))).size).toBe(3);
    const kC = series(solve("P3", "coarse", { profile: "C" }, ["--no-compare"]), "k(x)");
    const k0 = 5e-6;
    kC.x.forEach((x, i) => {
      expect(kC.y[i]).toBeCloseTo(k0 * (1 + 0.8 * Math.sin(6 * Math.PI * x)), 15);
    });
  });
});

// ───────────────────────────── P4 ─────────────────────────────

describe("P4 — 2D damped wave", () => {
  const c = 0.5;
  const gamma = 0.5;
  const w = c * Math.PI * Math.SQRT2;
  const wd = Math.sqrt(w * w - (gamma / 2) ** 2);
  const analytic = (t: number) =>
    Math.exp((-gamma * t) / 2) * (Math.cos(wd * t) + (gamma / (2 * wd)) * Math.sin(wd * t));

  for (const variant of ["uniform", "adaptive"] as const) {
    it(`${variant}: amplitude relative error < 2 % at t = 0.1 … 0.5`, () => {
      const out = solve("P4", variant, {}, ["--summary"]).result;
      const table = out.meta.table;
      expect(table.map((r: Json) => r.t)).toEqual([0.1, 0.2, 0.3, 0.4, 0.5]);
      for (const r of table) {
        expect(r.analytic).toBeCloseTo(analytic(r.t), 12);
        expect(r.relativeErrorPercent).toBeLessThan(2);
        expect((Math.abs(r.numeric - r.analytic) / Math.abs(r.analytic)) * 100).toBeCloseTo(
          r.relativeErrorPercent,
          9,
        );
      }
      expect(out.scalars.maxRelativeErrorPercent).toBeLessThan(2);
    });
  }

  it("default amplitudes decay monotonically from ≈ 0.98 over t = 0.1…0.5 (like thesis table 4.4)", () => {
    for (const variant of ["reference", "uniform", "adaptive"]) {
      const table = solve("P4", variant, {}, ["--summary"]).result.meta.table;
      const a: number[] = table.map((r: Json) => r.numeric);
      expect(a[0]).toBeGreaterThan(0.96);
      expect(a[0]).toBeLessThan(1);
      expect(a.at(-1)).toBeGreaterThan(0.3);
      expect(a.at(-1)).toBeLessThan(0.55);
      for (let i = 1; i < a.length; i++) expect(a[i]).toBeLessThan(a[i - 1] as number);
      expect(a.every((v) => v > 0)).toBe(true);
    }
  });

  it("is second-order accurate in space/time (error(16)/error(32) ≈ 4)", () => {
    const err = (grid: number) => {
      const t = solve("P4", "uniform", { grid }, ["--summary"]).result.meta.table;
      return Math.max(...t.map((r: Json) => Math.abs(r.numeric - r.analytic)));
    };
    const ratio = err(16) / err(32);
    expect(ratio).toBeGreaterThan(3);
    expect(ratio).toBeLessThan(6);
  });

  it("adaptive grid selection is cheaper than the fixed fine grid, including all trials", () => {
    const u = solve("P4", "uniform", {}, ["--summary"]).result;
    const a = solve("P4", "adaptive", {}, ["--summary"]).result;
    expect(a.scalars.nodeSteps).toBeLessThan(u.scalars.nodeSteps);
    expect(a.scalars.grid).toBeLessThanOrEqual(u.scalars.grid);
    const trials = a.meta.gridSelection.trials;
    expect(trials.length).toBeGreaterThanOrEqual(1);
    expect(trials.at(-1).estimate).toBeLessThanOrEqual(a.meta.gridSelection.epsilon);
    expect(trials.at(-1).refinedGrid).toBe(a.scalars.grid);
    expect(a.meta.gridSelection.selectedGrid).toBe(a.scalars.grid);
  });

  it("report times never dictate Δt: [0.1, 0.123456789] runs a CFL-sized step count", () => {
    const last = 0.123456789;
    const times = [0.1, last];
    // CFL step from first principles: unit square, 64 intervals, c = 0.5, courant 0.7 (defaults)
    const dtCfl = 1 / (0.5 * Math.sqrt(2 * 64 * 64));
    const expectedSteps = Math.ceil(last / (0.7 * dtCfl));
    for (const variant of ["uniform", "adaptive"]) {
      // generous budget: before the fix this asked for ~1.2e8 steps and aborted here
      const out = solve("P4", variant, { times }, ["--summary", "--timeout-ms", "60000"]).result;
      if (variant === "uniform") {
        expect(out.scalars.steps).toBeGreaterThanOrEqual(expectedSteps);
        expect(out.scalars.steps).toBeLessThanOrEqual(expectedSteps + 1);
        expect(out.scalars.dt).toBeLessThanOrEqual(0.7 * dtCfl * (1 + 1e-9));
        expect(out.scalars.courantNumber).toBeLessThanOrEqual(0.7 + 1e-9);
      } else {
        expect(out.scalars.nodeSteps).toBeLessThan(1e8);
      }
      expect(out.meta.table.map((r: Json) => r.t)).toEqual(times);
      for (const r of out.meta.table) {
        expect(r.analytic).toBeCloseTo(analytic(r.t), 12);
        expect(r.relativeErrorPercent).toBeLessThan(2);
      }
    }
  });

  it("interpolated report times stay second-order accurate for arbitrary t", () => {
    const times = [0.037, 0.0912345678, 0.2718281828, 0.4999999999, 0.5];
    const err = (grid: number) => {
      const t = solve("P4", "uniform", { grid, times }, ["--summary"]).result.meta.table;
      return Math.max(...t.map((r: Json) => Math.abs(r.numeric - analytic(r.t))));
    };
    const e32 = err(32);
    expect(e32).toBeLessThan(0.02);
    expect(e32 / err(64)).toBeGreaterThan(3);
  });

  it("duplicate report times each get the same, non-zero amplitude", () => {
    for (const variant of ["uniform", "adaptive"]) {
      const times = [0.2, 0.1, 0.1, 0.2, 0.2];
      const table = solve("P4", variant, { times }, ["--summary"]).result.meta.table;
      expect(table.map((r: Json) => r.t)).toEqual([0.1, 0.1, 0.2, 0.2, 0.2]);
      expect(table[1].numeric).toBe(table[0].numeric);
      expect(table[3].numeric).toBe(table[2].numeric);
      expect(table[4].numeric).toBe(table[2].numeric);
      for (const r of table) {
        expect(r.numeric).toBeGreaterThan(0.5);
        expect(r.relativeErrorPercent).toBeLessThan(2);
      }
    }
  });

  it("returns the final field and handles other modes / damping regimes", () => {
    const out = solve("P4", "uniform", { mode: { m: 2, n: 1 }, gamma: 12, grid: 32 });
    expect(out.result.fields[0].shape).toEqual([33, 33]);
    expect(out.result.fields[0].data).toHaveLength(33 * 33);
    expect(out.result.scalars.maxRelativeErrorPercent).toBeLessThan(2);
    const over = solve("P4", "reference", { gamma: 40 }, ["--summary"]).result;
    expect(over.meta.table.every((r: Json) => Number.isFinite(r.analytic))).toBe(true);
  });
});

// ───────────────────────────── P5 ─────────────────────────────

describe("P5 — multilayer optics (TMM)", () => {
  const tr = (out: Json) => {
    const T = series(out, "T(λ)");
    const R = series(out, "R(λ)");
    return { lambda: T.x, T: T.y, R: R.y };
  };

  it("R + T = 1 within 1e-9 for lossless stacks (default and random)", () => {
    const stacks: object[] = [
      {},
      { layers: [{ n: 1.38, d: 90 }], nSubstrate: 1.52 },
      {
        layers: [
          { n: 2.3, d: 65 },
          { n: 1.38, d: 109 },
          { n: 1.9, d: 333 },
          { n: 1.2, d: 41 },
        ],
        nSubstrate: 3.5,
        angleDeg: 35,
      },
    ];
    for (const layersAndMore of stacks) {
      for (const variant of ["uniform", "adaptive"]) {
        const { T, R } = tr(solve("P5", variant, layersAndMore));
        for (let i = 0; i < T.length; i++) {
          expect(Math.abs((T[i] as number) + (R[i] as number) - 1)).toBeLessThan(1e-9);
        }
      }
    }
  });

  it("a lossy layer absorbs: R + T < 1", () => {
    const out = solve("P5", "uniform", { layers: [{ n: 1.5, k: 0.05, d: 300 }] });
    const { T, R } = tr(out);
    expect(Math.max(...T.map((t, i) => t + (R[i] as number)))).toBeLessThan(1 - 1e-3);
    expect(out.result.meta.stack.layers[0].k).toBe(0.05);
  });

  it("quarter-wave anti-reflection coating gives R ≈ 0 at the design wavelength", () => {
    const ns = 1.52;
    const n = Math.sqrt(ns); // ideal single-layer AR index
    const out = solve("P5", "uniform", {
      layers: [{ n, d: 600 / (4 * n) }],
      nSubstrate: ns,
    });
    const { lambda, R } = tr(out);
    const i = lambda.indexOf(600);
    expect(i).toBeGreaterThanOrEqual(0);
    expect(R[i]).toBeLessThan(1e-9);
    // bare glass reflects (ns−1)²/(ns+1)² = 4.3 %; the coating stays below that over the band
    expect(Math.max(...R)).toBeLessThan(0.0426);
    expect(R[0]).toBeGreaterThan(R[i] as number);
  });

  it("matches Fresnel and the half-wave 'absentee layer' closed forms", () => {
    // vanishing layer → single interface air/substrate
    const thin = tr(solve("P5", "uniform", { layers: [{ n: 1.5, d: 1e-6 }], nSubstrate: 1.4 }));
    const fresnel = ((1 - 1.4) / (1 + 1.4)) ** 2;
    for (const r of thin.R) expect(r).toBeCloseTo(fresnel, 8);
    // half-wave layer at 600 nm: reflectance equals that of the bare substrate, whatever its index
    const absentee = tr(
      solve("P5", "uniform", { layers: [{ n: 2.0, d: 600 / (2 * 2.0) }], nSubstrate: 1.5 }),
    );
    const i = absentee.lambda.indexOf(600);
    expect(absentee.R[i]).toBeCloseTo(((1 - 1.5) / (1 + 1.5)) ** 2, 9);
  });

  it("outputs T, R, the |E(z,λ)| map with 100 points per layer, and n(z)", () => {
    const out = solve("P5", "uniform");
    expect(out.result.method).toBe("TMM");
    const field = out.result.fields[0];
    expect(field.shape).toEqual([401, 300]);
    expect(field.data).toHaveLength(401 * 300);
    expect(field.data.every((v: number) => Number.isFinite(v) && v >= 0)).toBe(true);
    expect(series(out, "λ of |E| map").y).toEqual(series(out, "T(λ)").x);
    // the dense reference scan keeps the map at the uniform 401-wavelength grid
    const ref = solve("P5", "reference", {}, ["--summary"]).result;
    expect(ref.scalars.samples).toBe(4001);
    expect(ref.fields[0].shape).toEqual([401, 300]);
    const nz = series(out, "n(z)");
    expect(nz.y.filter((n) => n === 1.5)).toHaveLength(2);
    expect(new Set(nz.y)).toEqual(new Set([1, 1.5, 2, 1.7, 1.4]));
    // |E| at the first interface, λ = 600: |1 + r| — compare with the field map's first depth point
    const { lambda, R } = tr(out);
    const i = lambda.indexOf(600);
    expect(field.data[i * 300]).toBeLessThanOrEqual(1 + Math.sqrt(R[i] as number) + 1e-6);
  });

  it("recommendations follow the thesis JSON schema", () => {
    const rec = solve("P5", "uniform", {}, ["--summary"]).result.meta.recommendations;
    expect(Object.keys(rec).sort()).toEqual(
      ["add_intermediate_layer", "broadband_optimization", "optimize_layers"].sort(),
    );
    const thicken = rec.optimize_layers.find(
      (l: Json) => l.reason === "increase_field_localization",
    );
    expect(thicken.layer_index).toBe(2); // the n = 2.0 layer
    expect(thicken.current_thickness_nm).toBe(50);
    expect(thicken.recommended_thickness_range_nm).toEqual([75, 100]);
    expect(
      rec.optimize_layers.some((l: Json) => l.recommendation === "match_quarter_wave_condition"),
    ).toBe(true);
    expect(rec.add_intermediate_layer.between_layers).toHaveLength(2);
    expect(rec.broadband_optimization.target_range_nm).toEqual([400, 800]);
    expect(rec.broadband_optimization.reference_wavelength_nm).toBe(600);
    // an ideal quarter-wave single layer needs no thickness advice
    const ideal = solve("P5", "uniform", { layers: [{ n: 1.5, d: 100 }], nSubstrate: 1.5 }, [
      "--summary",
    ]);
    expect(ideal.result.meta.recommendations.optimize_layers).toEqual([]);
  });

  it("adaptive sampling uses fewer wavelengths than the uniform grid and keeps the peaks", () => {
    const u = solve("P5", "uniform", {}, ["--summary"]).result;
    const a = solve("P5", "adaptive", {}, ["--summary"]).result;
    expect(a.scalars.samples).toBeLessThan(u.scalars.samples);
    expect(a.scalars.peakErrorNm).toBeGreaterThanOrEqual(0);
    expect(a.scalars.peakErrorNm).toBeLessThan(1);
    expect(a.scalars.missedPeaks).toBe(0);
  });

  it("sampling study: adaptive reaches the same peak-position accuracy with fewer points", () => {
    const exp = amsJson(["experiment", "optics", "--summary"]);
    const table = exp.tables.find((t: Json) => t.id === "optics-sampling");
    expect(table.rows).toHaveLength(2);
    for (const row of table.rows) {
      expect(row.uniformPoints).not.toBeNull();
      expect(row.adaptivePoints).not.toBeNull();
      expect(row.uniformPeakErrorNm).toBeLessThanOrEqual(row.peakToleranceNm);
      expect(row.adaptivePeakErrorNm).toBeLessThanOrEqual(row.peakToleranceNm);
      expect(row.adaptivePoints).toBeLessThan(row.uniformPoints);
    }
    const cavity = table.rows[1];
    expect(cavity.savingFactor).toBeGreaterThan(1.5);
    expect(exp.extras.recommendations.optimize_layers.length).toBeGreaterThan(0);
  });
});

// ───────────────────────────── experiments ─────────────────────────────

/** Fails on any `null` (a NaN/∞ that JSON serialised away), except inside `reportedInThesis`. */
function expectNoNulls(value: unknown, where: string): void {
  if (value === null) throw new Error(`unexpected null at ${where}`);
  if (Array.isArray(value)) {
    for (let i = 0; i < value.length; i++) expectNoNulls(value[i], `${where}[${i}]`);
  } else if (value && typeof value === "object") {
    for (const [k, v] of Object.entries(value)) {
      if (k !== "reportedInThesis") expectNoNulls(v, `${where}.${k}`);
    }
  }
}

describe("ams experiment — thesis tables recomputed", () => {
  const ids = ["t4.1", "t4.2", "t4.3", "t4.4", "t4.6", "optics"];
  const cache = new Map<string, Json>();
  const experiment = (id: string): Json => {
    let out = cache.get(id);
    if (!out) {
      out = amsJson(["experiment", id, "--summary"]);
      cache.set(id, out);
    }
    return out;
  };

  for (const id of ids) {
    it(`${id}: table-shaped, finite, within the performance budget`, () => {
      const r = ams(["experiment", id, "--summary"]);
      expect(r.code).toBe(0);
      expect(r.elapsedMs).toBeLessThan(EXPERIMENT_BUDGET_MS);
      const out = JSON.parse(r.stdout);
      cache.set(id, out);
      expect(out.experiment).toBe(id);
      expect(out.tables.length).toBeGreaterThan(0);
      for (const t of out.tables) {
        expect(t.columns.length).toBeGreaterThan(0);
        expect(t.rows.length).toBeGreaterThan(0);
        for (const col of t.columns) {
          expect(col.label.uk).toMatch(/\S/);
          expect(col.label.en).toMatch(/\S/);
        }
        expectNoNulls(t.rows, `${id}.${t.id}.rows`);
      }
      expectNoNulls(out.summary, `${id}.summary`);
    });
  }

  it("t4.1: computed numbers differ from the thesis' (reference only)", () => {
    const row = experiment("t4.1").tables[0].rows.find((r: Json) => r.x === 0);
    expect(row.analytic).toBeCloseTo(12.6157, 3);
    expect(row.reportedInThesis.analytic).toBe(0.1784);
    expect(row.relativeErrorPercent).toBeLessThan(1);
    for (const r of experiment("t4.1").tables[0].rows) {
      expect(r.relativeErrorPercent).toBeLessThan(1);
      expect(r.reportedInThesis.relativeErrorPercent).toBeGreaterThan(0);
    }
  });

  it("t4.2: adaptive saves nodes against the fine uniform reference", () => {
    const s = experiment("t4.2").summary;
    expect(s.nodesAdaptiveMean).toBeLessThan(s.nodesUniform);
    expect(s.nodesSavingPercent).toBeGreaterThan(50);
    for (const r of experiment("t4.2").tables[0].rows)
      expect(r.relativeErrorPercent).toBeLessThan(1);
  });

  it("t4.3: A–D × reference/coarse/adaptive with the thesis columns", () => {
    const rows: Json[] = experiment("t4.3").tables[0].rows;
    for (const profile of ["A", "B", "C", "D"]) {
      const get = (v: string) => rows.find((r) => r.profile === profile && r.variant === v);
      const ref = get("reference");
      const coarse = get("coarse");
      const adaptive = get("adaptive");
      expect(ref.Nx).toBe(4096);
      expect(ref.l2Percent).toBe(0);
      expect(adaptive.l2Percent).toBeLessThan(coarse.l2Percent);
      expect(adaptive.Nx).toBeLessThan(ref.Nx);
      expect(adaptive.costRatio).toBeGreaterThan(1);
      expect(adaptive.speedup).toBeGreaterThan(0);
      expect(adaptive.meanReward).toBeGreaterThan(coarse.meanReward);
      // equal-node uniform baseline is worse than the adaptive mesh
      expect(get("uniform-equal-nodes").l2Percent).toBeGreaterThan(adaptive.l2Percent);
      // thesis values travel along, untouched
      expect(ref.reportedInThesis.Nt).toBe(18000);
      expect(coarse.reportedInThesis.Nx).toBe(256);
      expect(adaptive.reportedInThesis.meanReward).toBeLessThan(0);
    }
    expect(rows).toHaveLength(16);
  });

  it("t4.4: amplitude errors < 2 % for uniform and adaptive", () => {
    for (const r of experiment("t4.4").tables[0].rows) {
      expect(r.relativeErrorPercent).toBeLessThan(2);
      expect(r.adaptiveRelativeErrorPercent).toBeLessThan(2);
      expect(r.reportedInThesis.model).toBeGreaterThan(0);
    }
  });

  it("t4.6: three variants with the thesis' node counts as reference", () => {
    const rows: Json[] = experiment("t4.6").tables[0].rows;
    expect(rows.map((r) => r.nodes)).toEqual([101, 21, expect.stringMatching(/\d+–\d+/)]);
    expect(rows[2].maxError).toBeLessThanOrEqual(2 * rows[0].maxError);
    expect(rows[2].maxError).toBeLessThan(rows[1].maxError);
    expect(rows[2].reportedInThesis.nodes).toBe("35–70 (variable)");
    expect(rows[0].nodeSteps).toBeGreaterThan(rows[2].nodeSteps);
  });

  it("unknown experiment ids and flags are rejected", () => {
    const bad = ams(["experiment", "t9.9"]);
    expect(bad.code).toBe(1);
    expect(JSON.parse(bad.stdout).error.code).toBe("unknown_experiment");
    expect(ams(["experiment"]).code).toBe(2);
    expect(ams(["experiment", "t4.1", "--nope"]).code).toBe(2);
  });
});

// ───────────────────────────── metrics ─────────────────────────────

describe("ams metrics", () => {
  it("computes point errors, L2 / relative L2 and max error", () => {
    const out = amsJson(["metrics", JSON.stringify({ num: [1, 2, 3], ref: [1, 2, 4] })]);
    expect(out.pointErrors.map((p: Json) => p.relativePercent)).toEqual([0, 0, 25]);
    expect(out.field.l2).toBeCloseTo(Math.sqrt(1 / 3), 12);
    expect(out.field.relativeL2).toBeCloseTo(Math.sqrt(1 / 3) / Math.sqrt(21 / 3), 12);
    expect(out.field.max).toBe(1);
  });

  it("falls back to a scaled absolute error where the reference is ≈ 0", () => {
    const out = amsJson(["metrics", JSON.stringify({ num: [0.001, 2], ref: [0, 2] })]);
    expect(out.pointErrors[0].fallback).toBe(true);
    expect(out.pointErrors[0].relativePercent).toBeCloseTo((0.001 / 2) * 100, 12); // scale = max|ref| = 2
    expect(out.pointErrors[1].fallback).toBe(false);
    const scaled = amsJson(["metrics", JSON.stringify({ num: [0.001], ref: [0], scale: 0.5 })]);
    expect(scaled.pointErrors[0].relativePercent).toBeCloseTo(0.2, 12);
  });

  it("computes speedup, parallel efficiency and the integral efficiency η", () => {
    const out = amsJson([
      "metrics",
      JSON.stringify({
        speedup: { t1: 10, tp: 2, p: 8 },
        integral: { eBase: 5.8, eAdaptive: 1.4, tBase: 1, tAdaptive: 0.13 },
      }),
    ]);
    expect(out.speedup).toEqual({ speedup: 5, parallelEfficiency: 0.625 });
    expect(out.integralEfficiency).toBeCloseTo(31.87, 2); // SPEC §3.9: ≈ 31
    const wave = amsJson([
      "metrics",
      JSON.stringify({ integral: { eBase: 6.2, eAdaptive: 1.45, tBase: 1, tAdaptive: 0.16 } }),
    ]);
    expect(wave.integralEfficiency).toBeCloseTo(26.72, 2); // SPEC §3.9: ≈ 26
  });

  it("rejects invalid input with Zod issues", () => {
    const r = ams(["metrics", JSON.stringify({ num: [1, 2], ref: [1] })]);
    expect(r.code).toBe(1);
    const err = JSON.parse(r.stdout).error;
    expect(err.code).toBe("validation_error");
    expect(err.issues.length).toBeGreaterThan(0);
    expect(ams(["metrics", "{}"]).code).toBe(1);
    expect(ams(["metrics", "not json"]).code).toBe(1);
    expect(ams(["metrics"]).code).toBe(2);
  });
});

// ───────────────────────────── CLI surface ─────────────────────────────

describe("ams solve — CLI behaviour and error handling", () => {
  it("--help lists the new commands", () => {
    const out = amsJson(["--help"]);
    const text = out.usage.join("\n");
    expect(text).toContain("ams solve");
    expect(text).toContain("ams experiment");
    expect(text).toContain("ams metrics");
    // the M2b commands (merged on the same CLI) are still listed
    for (const cmd of ["ams analyze", "ams decide", "ams schedule", "ams run"]) {
      expect(text).toContain(cmd);
    }
  });

  it("invalid params → non-zero exit and Zod issues JSON", () => {
    const r = ams(["solve", "P1", "--params", JSON.stringify({ D: -1, times: [] })]);
    expect(r.code).toBe(1);
    const err = JSON.parse(r.stdout).error;
    expect(err.code).toBe("validation_error");
    const paths = err.issues.map((i: Json) => i.path);
    expect(paths).toContain("params.D");
    expect(paths).toContain("params.times");
    for (const i of err.issues) {
      expect(i.code).toMatch(/\S/);
      expect(i.message).toMatch(/\S/);
    }
  });

  it("rejects an unknown problem, variant, malformed JSON and unsupported combinations", () => {
    const unknownProblem = ams(["solve", "P9"]);
    expect(unknownProblem.code).toBe(1);
    expect(JSON.parse(unknownProblem.stdout).error.issues[0].path).toBe("problem");

    const unknownVariant = ams(["solve", "P1", "--variant", "fancy"]);
    expect(unknownVariant.code).toBe(1);
    expect(JSON.parse(unknownVariant.stdout).error.issues[0].path).toBe("variant");

    expect(ams(["solve", "P1", "--variant", "coarse"]).code).toBe(1); // not defined for P1
    expect(ams(["solve", "P5", "--variant", "coarse"]).code).toBe(1);

    const badJson = ams(["solve", "P1", "--params", "{oops"]);
    expect(badJson.code).toBe(1);
    expect(JSON.parse(badJson.stdout).error.code).toBe("invalid_json");

    const notObject = ams(["solve", "P1", "--params", "[1]"]);
    expect(notObject.code).toBe(1);

    const p6 = ams(["solve", "P6"]);
    expect(p6.code).toBe(1);
    expect(JSON.parse(p6.stdout).error.code).toBe("unsupported_problem");

    // P5: the layer index must be positive (nested issue path)
    const nested = ams(["solve", "P5", "--params", JSON.stringify({ layers: [{ n: -1, d: 10 }] })]);
    expect(nested.code).toBe(1);
    expect(JSON.parse(nested.stdout).error.issues[0].path).toBe("params.layers.0.n");
  });

  it("rejects parameter combinations the solvers cannot run (exit 1, invalid_input)", () => {
    const cases: Array<[string[], string]> = [
      [["solve", "P2", "--params", JSON.stringify({ domain: [0, 2] })], "P2 supports the domain"],
      [["solve", "P1", "--params", JSON.stringify({ domain: [-0.1, 0.1] })], "must contain 0"],
      [["solve", "P1", "--params", JSON.stringify({ times: [0.0005] })], "must exceed t0"],
      [["solve", "P1", "--params", JSON.stringify({ probes: [3] })], "outside"],
      [
        [
          "solve",
          "P2",
          "--variant",
          "adaptive",
          "--params",
          JSON.stringify({ hMin: 0.5, hMax: 0.1 }),
        ],
        "hMin",
      ],
    ];
    for (const [args, fragment] of cases) {
      const r = ams(args);
      expect(r.code, args.join(" ")).toBe(1);
      const err = JSON.parse(r.stdout).error;
      expect(err.code).toBe("invalid_input");
      expect(err.message).toContain(fragment);
    }
  });

  it("a time budget also stops long P4 runs (--timeout-ms)", () => {
    const r = ams([
      "solve",
      "P4",
      "--variant",
      "uniform",
      "--params",
      JSON.stringify({ grid: 700 }),
      "--timeout-ms",
      "100",
    ]);
    expect(r.code).toBe(3);
    expect(r.elapsedMs).toBeLessThan(15_000);
  });

  it("usage errors exit 2 with JSON on stderr", () => {
    const missing = ams(["solve"]);
    expect(missing.code).toBe(2);
    expect(JSON.parse(missing.stderr).error.code).toBe("usage");
    expect(ams(["solve", "P1", "--bogus"]).code).toBe(2);
    expect(ams(["solve", "P1", "--params"]).code).toBe(2);
    expect(ams(["solve", "P1", "--params", "@/definitely/not/here.json"]).code).toBe(2);
  });

  it("a time budget aborts the run: --timeout-ms 0 → exit 3", () => {
    const r = ams(["solve", "P3", "--variant", "reference", "--timeout-ms", "0"]);
    expect(r.code).toBe(3);
    expect(JSON.parse(r.stderr).error.code).toBe("aborted");
  });

  it("--summary drops bulky arrays but keeps names, sizes and scalars", () => {
    const full = amsJson(["solve", "P3", "--variant", "coarse"]).result;
    const sum = amsJson(["solve", "P3", "--variant", "coarse", "--summary"]).result;
    expect(full.series[0].x.length).toBe(257);
    expect(sum.series[0]).toEqual({ name: "u(x,T)", points: 257 });
    expect(Object.keys(sum.scalars)).toEqual(Object.keys(full.scalars));
    const p5 = amsJson(["solve", "P5", "--variant", "uniform", "--summary"]).result;
    expect(p5.fields[0]).toEqual({ name: "|E|(λ,z)", shape: [401, 300] });
  });

  it("returns schema-valid ModelResults (array lengths, finite numbers)", () => {
    for (const p of ["P1", "P2", "P3", "P4", "P5"]) {
      const out = amsJson(["solve", p]);
      expect(out.problem).toBe(p);
      expect(out.spec.problem).toBe(p);
      const r = out.result;
      expect(r.problem).toBe(p);
      expect(r.wallTimeMs).toBeGreaterThanOrEqual(0);
      expect(r.simulated).toBe(false);
      for (const v of Object.values(r.scalars)) expect(Number.isFinite(v)).toBe(true);
      for (const s of r.series) expect(s.x.length).toBe(s.y.length);
      for (const f of r.fields) {
        expect(f.data).toHaveLength(f.shape.reduce((a: number, b: number) => a * b, 1));
      }
    }
  });

  it("accepts --params @file and --tolerance", () => {
    const dir = mkdtempSync(path.join(tmpdir(), "ams-solve-"));
    const file = path.join(dir, "p2.json");
    writeFileSync(file, JSON.stringify({ D: 0.02, T: 0.05 }));
    const r = ams([
      "solve",
      "P2",
      "--variant",
      "uniform",
      "--summary",
      "--params",
      `@${file}`,
      "--tolerance",
      "1e-4",
    ]);
    expect(r.code).toBe(0);
    const out = JSON.parse(r.stdout);
    expect(out.spec.tolerance).toBe(1e-4);
    expect(out.spec.params.D).toBe(0.02);
    expect(out.spec.params.T).toBe(0.05);
  });
});
