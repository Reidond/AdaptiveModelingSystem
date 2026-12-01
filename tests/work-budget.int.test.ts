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
    expect(b.status).toBe("converged");
    expect(b.trace.map((r: Json) => [r.method, r.level, r.subtasks])).toEqual(
      a.trace.map((r: Json) => [r.method, r.level, r.subtasks]),
    );
    expect(b.trace.map((r: Json) => r.error)).toEqual(a.trace.map((r: Json) => r.error));
  });

  it("rejects a non-positive budget", () => {
    const r = ams(["run", tmpJson({ problem: "P1" }), "--work-budget", "0"]);
    expect(r.code).toBe(2);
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
