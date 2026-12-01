/**
 * Black-box tests of the work budget through the `ams` CLI: the CPU a run may dispatch is bounded by
 * the strategy's own (h, τ) — right before dispatch, and inside the solvers — whatever coefficients
 * drive the stability-limited time step. The CLI is used with specs the platform's size caps would
 * already refuse (D = 10¹⁰ …), because the budget is the second line of defence: without it each of
 * these runs would try 10¹²-odd time steps.
 */
import { describe, expect, it } from "vitest";
import { ams, tmpJson } from "./ams-cli.ts";
import type { Json } from "./helpers.ts";

const parse = (stdout: string): Json => JSON.parse(stdout);

/** Extreme-coefficient specs of the problems whose generated τ depends on a coefficient. */
const EXTREME: [name: string, spec: Json][] = [
  ["P1 D = 1e10", { problem: "P1", params: { D: 1e10 } }],
  ["P2 D = 1e10", { problem: "P2", params: { D: 1e10 } }],
  ["P3 explicit scheme (τ from the CFL limit)", { problem: "P3", params: { scheme: "explicit" } }],
  ["P3 contrast 1e9, explicit", { problem: "P3", params: { scheme: "explicit", contrast: 1e9 } }],
  ["P4 wave speed c = 1e9", { problem: "P4", params: { c: 1e9 } }],
];

describe("work budget (ams run --work-budget)", () => {
  for (const [name, spec] of EXTREME) {
    it(`${name}: every strategy is refused before dispatch, quickly`, { timeout: 60_000 }, () => {
      const t0 = Date.now();
      const r = ams(["run", tmpJson(spec), "--work-budget", "1e8", "--max-iterations", "4"]);
      expect(Date.now() - t0).toBeLessThan(50_000); // generous: the point is that it returns at all
      expect(r.code).toBe(1);
      const out = parse(r.stdout);
      expect(out.status).toBe("failed");
      expect(out.trace.length).toBeGreaterThanOrEqual(1);
      for (const row of out.trace as Json[]) {
        expect(row.status).toBe("solver-error");
        expect(row.message).toMatch(/work budget exceeded/);
        expect(row.timeMs).toBeNull(); // nothing was executed
        expect(row.error).toBeNull();
      }
      expect(out.events.some((e: Json) => e.kind === "work-budget")).toBe(true);
      // a budget refusal is about the strategy, not about the method: nothing gets blocked
      expect(out.events.some((e: Json) => e.kind === "method-blocked")).toBe(false);
    });
  }

  it("does not touch a normal run (a generous budget changes nothing)", { timeout: 60_000 }, () => {
    const spec = {
      problem: "P3",
      tolerance: 0.05,
      params: { referenceNodes: 512, coarseNodes: 64, steps: 100 },
    };
    const plain = ams(["run", tmpJson(spec)]);
    const bounded = ams(["run", tmpJson(spec), "--work-budget", "4e8"]);
    expect(plain.code).toBe(0);
    expect(bounded.code).toBe(0);
    const a = parse(plain.stdout);
    const b = parse(bounded.stdout);
    expect(a.status).toBe("converged");
    expect(b.status).toBe("converged");
    // The baseline probe (iteration 0) is deterministic: the budget changes nothing about it.
    // (Later iterations calibrate on measured wall times, so their paths may differ between runs.)
    expect(b.trace[0].error).toBe(a.trace[0].error);
    expect(b.trace[0].subtasks).toBe(a.trace[0].subtasks);
    // no strategy of this run was refused for its work
    expect(b.events.some((e: Json) => e.kind === "work-budget")).toBe(false);
    expect(b.trace.every((r: Json) => r.status === "ok")).toBe(true);
  });

  it("rejects a non-positive budget", () => {
    const r = ams(["run", tmpJson({ problem: "P1" }), "--work-budget", "0"]);
    expect(r.code).toBe(2);
  });
});

/**
 * A stack whose transfer-matrix products overflow (cosh of 2π·κ·d/λ ≈ 10⁶ is ∞) used to yield NaN
 * spectra that the error code turned into "error 0" — a converged run on garbage. The platform's
 * caps refuse such stacks (422); this checks the solver-level rejection (the CLI has no caps).
 */
describe("non-finite numerics never become a result", () => {
  const OVERFLOW = {
    problem: "P5",
    tolerance: 0.1,
    params: { layers: [{ n: 1.5, d: 1e6, k: 100 }], samples: 101, referenceSamples: 801 },
  };

  it("ams subtask rejects the whole problem instead of reporting error 0", () => {
    const r = ams(["subtask", tmpJson(OVERFLOW)]);
    expect(r.code).toBe(1);
    const out = parse(r.stdout);
    expect(out.error.code).toBe("invalid_input");
    expect(out.error.message).toMatch(/not finite/);
    expect(out.scalars).toBeUndefined();
  });

  it("ams subtask rejects a band of the stack too", () => {
    const band = { id: "S-0", subdomain: [[400, 600]] };
    const r = ams(["subtask", tmpJson(OVERFLOW), "--subtask", JSON.stringify(band)]);
    expect(r.code).toBe(1);
    expect(parse(r.stdout).error.message).toMatch(/not finite/);
  });

  it("ams run fails with the reason; no iteration reports error 0", { timeout: 60_000 }, () => {
    const r = ams(["run", tmpJson(OVERFLOW), "--max-iterations", "3"]);
    expect(r.code).toBe(1);
    const out = parse(r.stdout);
    expect(out.status).toBe("failed");
    expect(out.trace.length).toBeGreaterThanOrEqual(1);
    for (const row of out.trace as Json[]) {
      expect(row.status).toBe("solver-error");
      expect(row.message).toMatch(/not finite/);
      expect(row.error).not.toBe(0);
    }
  });

  it("a healthy stack still reports a real, finite error", () => {
    const ok = { problem: "P5", params: { samples: 101, referenceSamples: 801 } };
    const r = ams(["subtask", tmpJson(ok)]);
    expect(r.code).toBe(0);
    const err = parse(r.stdout).scalars.error;
    expect(Number.isFinite(err)).toBe(true);
    expect(err).toBeGreaterThanOrEqual(0);
  });
});

describe("work meter inside the solvers (ams subtask --max-node-steps)", () => {
  it("stops a diffusion solve whose projected work exceeds the budget", () => {
    // D = 1e10 makes the explicit-stable step astronomically small: the projection refuses at once.
    const r = ams([
      "subtask",
      tmpJson({ problem: "P2", params: { D: 1e10, scheme: "explicit" } }),
      "--max-node-steps",
      "1e7",
    ]);
    expect(r.code).toBe(1);
    const out = parse(r.stdout);
    expect(out.error.code).toBe("work_budget");
    expect(out.error.message).toMatch(/work budget exceeded/);
  });

  it("stops a wave solve whose projected work exceeds the budget", () => {
    const r = ams([
      "subtask",
      tmpJson({ problem: "P4", params: { c: 1e9 } }),
      "--method",
      "FDTD",
      "--max-node-steps",
      "1e7",
    ]);
    expect(r.code).toBe(1);
    expect(parse(r.stdout).error.code).toBe("work_budget");
  });

  it("runs normally when the work is within the budget", () => {
    const spec = { problem: "P1", params: { uniform: { h: 0.02, dt: 0.002 } } };
    const r = ams(["subtask", tmpJson(spec), "--max-node-steps", "1e9"]);
    expect(r.code).toBe(0);
    expect(parse(r.stdout).scalars.error).toBeGreaterThanOrEqual(0);
  });
});
