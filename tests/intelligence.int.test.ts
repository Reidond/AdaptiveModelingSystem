/**
 * Black-box tests of the intelligence core (M2b): they spawn the `ams` CLI and assert on JSON.
 * Covered: fixture tier classification, monotonicity of C(X), tier switching by thresholds,
 * χ rejecting strategies that exceed the resources, DAG validity of decomposition and schedules,
 * the adaptive loop (convergence, strategy switches, error handling) and kNN in the KB.
 */
import { describe, expect, it } from "vitest";
import { ams, amsJson, FIXTURE, fixtureSpec, isAcyclic, tmpJson } from "./ams-cli.ts";
import type { Json } from "./helpers.ts";

const C = (spec: unknown, extra: string[] = []): number =>
  amsJson(["analyze", tmpJson(spec), ...extra]).complexity.value;

describe("Problem Analyzer + Complexity Estimator", () => {
  it("lists the named fixtures", () => {
    const out = amsJson(["fixtures"]);
    expect(out.fixtures.map((f: Json) => f.name)).toContain(FIXTURE);
  });

  it("classifies the thesis dashboard example as Intelligent with defaults", () => {
    const out = amsJson(["analyze", "--fixture", FIXTURE]);
    expect(out.tier).toBe("intelligent");
    expect(out.config.defaultsUsed).toBe(true);
    expect(out.config.thresholds).toEqual({ C1: 0.35, C2: 0.65 });
    expect(out.complexity.value).toBeGreaterThanOrEqual(0.65);
    // derived from the features, close to (but not copied from) the 0.680 reported in the thesis
    expect(out.complexity.value).toBeCloseTo(0.68, 1);
    expect(out.features).toMatchObject({
      nu: 0.75,
      H: 0.72,
      coupling: 0.68,
      dimension: 2,
      N: 14400,
    });
    const w = out.config.weights;
    expect(w.N + w.G + w.H + w.nu + w.R).toBeCloseTo(1, 12);
    const n = out.complexity.normalized;
    for (const v of Object.values(n)) expect(v as number).toBeGreaterThanOrEqual(0);
    for (const v of Object.values(n)) expect(v as number).toBeLessThanOrEqual(1);
  });

  it("gives every catalog problem a feature set, a complexity in [0,1] and a tier", () => {
    const problems = amsJson(["catalog", "problems"]) as Json[];
    for (const p of problems) {
      const out = amsJson(["analyze", tmpJson(p.defaultSpec)]);
      expect(out.problem).toBe(p.id);
      expect(out.complexity.value).toBeGreaterThanOrEqual(0);
      expect(out.complexity.value).toBeLessThanOrEqual(1);
      expect(["base", "adaptive", "intelligent"]).toContain(out.tier);
      expect(out.features.N).toBeGreaterThan(0);
      expect(Object.keys(out.featureSources)).toEqual(
        expect.arrayContaining(["N", "G", "H", "nu", "R"]),
      );
    }
  });

  it("C(X) increases with nonlinearity and with heterogeneity", () => {
    for (const key of ["nu", "H"]) {
      const values = [0, 0.2, 0.4, 0.6, 0.8, 1].map((t) => C(fixtureSpec({}, { [key]: t })));
      for (let i = 1; i < values.length; i++) {
        expect(values[i] as number, `${key} step ${i}`).toBeGreaterThan(values[i - 1] as number);
      }
    }
  });

  it("C(X) decreases when more resources are available", () => {
    const spec = tmpJson(fixtureSpec());
    const values = [1, 2, 4, 8, 16].map(
      (cores) => amsJson(["analyze", spec, "--cores", String(cores)]).complexity.value,
    );
    for (let i = 1; i < values.length; i++)
      expect(values[i] as number).toBeLessThan(values[i - 1] as number);
  });

  it("switches tier when the thresholds are crossed", () => {
    // Raise geometry, heterogeneity and nonlinearity together on a trivially easy 1D problem.
    const spec = (t: number) => ({
      problem: "P1",
      featureOverrides: { G: t, H: t, nu: t },
    });
    const tiers = [0, 0.25, 0.5, 0.75, 1].map((t) => amsJson(["analyze", tmpJson(spec(t))]).tier);
    expect(tiers[0]).toBe("base");
    expect(tiers.at(-1)).toBe("intelligent");
    expect(new Set(tiers)).toEqual(new Set(["base", "adaptive", "intelligent"]));
    const rank = { base: 0, adaptive: 1, intelligent: 2 } as Record<string, number>;
    for (let i = 1; i < tiers.length; i++)
      expect(rank[tiers[i] as string]).toBeGreaterThanOrEqual(
        rank[tiers[i - 1] as string] as number,
      );

    // The same task changes tier when only the thresholds move.
    const f = tmpJson(fixtureSpec());
    expect(amsJson(["analyze", f, "--thresholds", "0.9,0.95"]).tier).toBe("base");
    expect(amsJson(["analyze", f, "--thresholds", "0.3,0.9"]).tier).toBe("adaptive");
    expect(amsJson(["analyze", f, "--thresholds", "0.05,0.1"]).tier).toBe("intelligent");
    expect(amsJson(["analyze", f]).tier).toBe("intelligent");
  });

  it("rejects invalid configuration with a usage error", () => {
    const r = ams(["analyze", "--fixture", FIXTURE, "--thresholds", "0.9,0.2"]);
    expect(r.code).toBe(2);
    expect(JSON.parse(r.stderr).error.code).toBe("usage");
    const bad = ams(["analyze", tmpJson({ problem: "P9" })]);
    expect(bad.code).toBe(1);
    expect(JSON.parse(bad.stdout).valid).toBe(false);
  });
});

describe("multi-level decomposition", () => {
  it("splits the fixture into 9×9 = 81 subdomains with per-subdomain h and τ", () => {
    const out = amsJson(["decompose", "--fixture", FIXTURE]);
    expect(out.tier).toBe("intelligent");
    expect(out.level).toBe("L5");
    expect(out.split).toEqual([9, 9]);
    expect(out.subtaskCount).toBe(81);
    expect(out.subdomains).toHaveLength(81);
    expect(out.levels.map((l: Json) => l.level)).toEqual(["L1", "L2", "L3", "L4", "L5"]);
    expect(out.levels.every((l: Json) => l.applied)).toBe(true);
    const hs = out.subdomains.map((s: Json) => s.h as number);
    expect(Math.max(...hs)).toBeGreaterThan(Math.min(...hs)); // refined where complexity is high
    for (const s of out.subdomains) {
      expect(s.tau).toBeGreaterThan(0);
      expect(s.localComplexity).toBeGreaterThanOrEqual(0);
      expect(s.localComplexity).toBeLessThanOrEqual(1);
    }
    // finer cells exactly where the local complexity is higher
    const sorted = [...out.subdomains].sort(
      (a: Json, b: Json) => a.localComplexity - b.localComplexity,
    );
    expect(sorted.at(-1).h).toBeLessThan(sorted[0].h);
    // complexity matrix: N subtasks × K criteria
    expect(out.matrix.subtaskIds).toHaveLength(81);
    expect(out.matrix.values).toHaveLength(81);
    for (const row of out.matrix.values) expect(row).toHaveLength(out.matrix.criteria.length);
  });

  it("produces an acyclic DAG whose edges only reference known subtasks", () => {
    for (const extra of [[], ["--windows", "3"], ["--level", "L4"], ["--level", "L3"]]) {
      const out = amsJson(["decompose", "--fixture", FIXTURE, ...extra]);
      const ids = out.graph.nodes.map((n: Json) => n.id as string);
      expect(new Set(ids).size).toBe(ids.length);
      expect(isAcyclic(ids, out.graph.edges), extra.join(" ")).toBe(true);
      expect(out.validation.acyclic).toBe(true);
      // topological order puts every parent before its children
      const pos = new Map<string, number>(
        out.validation.topologicalOrder.map((id: string, i: number) => [id, i]),
      );
      for (const e of out.graph.edges)
        expect(pos.get(e.from) as number).toBeLessThan(pos.get(e.to) as number);
    }
    expect(amsJson(["decompose", "--fixture", FIXTURE, "--windows", "3"]).subtaskCount).toBe(243);
  });

  it("covers 1D (equidistributed intervals) and every catalog problem", () => {
    const p1 = amsJson([
      "decompose",
      tmpJson({ problem: "P1", featureOverrides: { G: 0.9, H: 0.9, nu: 0.9 } }),
    ]);
    expect(p1.split).toHaveLength(1);
    expect(p1.subtaskCount).toBeGreaterThan(1);
    const widths = p1.subdomains.map((s: Json) => s.bounds[0][1] - s.bounds[0][0]);
    expect(Math.min(...widths)).toBeLessThan(Math.max(...widths)); // narrow where the indicator peaks
    for (const p of amsJson(["catalog", "problems"]) as Json[]) {
      const out = amsJson(["decompose", tmpJson(p.defaultSpec)]);
      expect(
        isAcyclic(
          out.graph.nodes.map((n: Json) => n.id),
          out.graph.edges,
        ),
      ).toBe(true);
    }
  });
});

describe("Decision Engine", () => {
  it("returns every candidate with scores and rejection reasons, and selects the argmax of Q among admissible", () => {
    const out = amsJson(["decide", "--fixture", FIXTURE]);
    expect(out.tier).toBe("intelligent");
    expect(out.counts.total).toBe(out.candidates.length);
    expect(out.candidates.length).toBeGreaterThan(50);
    const w = out.criteriaWeights;
    expect(w.accuracy + w.time + w.resources + w.method + w.prior).toBeCloseTo(1, 9);
    const admissible = out.candidates.filter((c: Json) => c.admissible);
    expect(admissible.length).toBe(out.counts.admissible);
    expect(admissible.length).toBeGreaterThan(0);
    const best = admissible.reduce((a: Json, b: Json) => (b.Q > a.Q ? b : a));
    expect(out.selected.id).toBe(best.id);
    expect(out.selected.Q).toBeCloseTo(best.Q, 6);
    for (const c of out.candidates) {
      expect(typeof c.Q).toBe("number");
      expect(c.admissible).toBe(c.rejections.length === 0);
      for (const r of c.rejections) expect(r.message).toMatch(/\S/);
      for (const k of ["accuracy", "time", "resources", "method", "prior"])
        expect(c.criteria[k]).toBeGreaterThanOrEqual(0);
    }
    // catalog-only methods are listed and rejected as not executable
    for (const id of ["FVM", "BEM", "RCWA"]) {
      const c = out.candidates.find((x: Json) => x.method === id);
      expect(c.admissible, id).toBe(false);
      expect(
        c.rejections.map((r: Json) => r.code),
        id,
      ).toContain("not-executable");
    }
    // the unavailable GPU and the simulated cluster are rejected, never silently used
    const codes = new Set(
      out.candidates.flatMap((c: Json) => c.rejections.map((r: Json) => r.code)),
    );
    expect(codes.has("unavailable")).toBe(true);
    expect(codes.has("simulated")).toBe(true);
    // table 2.1: the intelligent tier uses L5 on at least two resources
    expect(out.selected.level).toBe("L5");
    expect(out.selected.resources.length).toBeGreaterThanOrEqual(2);
    expect(out.selected.decomposition.subtasks).toBeGreaterThan(1);
    expect(out.selected.rationale.length).toBeGreaterThan(0);
  });

  it("DecisionEngine interface: decide(state, spec) then correct(previous, state) works (--correct)", () => {
    const out = amsJson(["decide", "--fixture", FIXTURE, "--correct", "--top", "1"]);
    const c = out.correction;
    expect(c.assumedEfficiency.admissible).toBe(false);
    expect(c.previous.correction).toBe(false);
    expect(c.corrected.correction).toBe(true);
    expect(typeof c.corrected.method).toBe("string");
    // other problems go through the same interface path
    for (const problem of ["P1", "P3", "P4"]) {
      const o = amsJson(["decide", tmpJson({ problem }), "--correct", "--top", "1"]);
      expect(o.correction.corrected.correction, problem).toBe(true);
    }
  });

  it("accepts user priorities (--weights) and changes the objective weights", () => {
    const base = amsJson(["decide", "--fixture", FIXTURE, "--top", "1"]);
    const timeFirst = amsJson([
      "decide",
      "--fixture",
      FIXTURE,
      "--weights",
      "0.1,1,0.1",
      "--top",
      "1",
    ]);
    expect(timeFirst.objectives).toEqual({ alpha: 0.1, beta: 1, gamma: 0.1 });
    expect(timeFirst.criteriaWeights.time).toBeGreaterThan(base.criteriaWeights.time);
    expect(timeFirst.criteriaWeights.accuracy).toBeLessThan(base.criteriaWeights.accuracy);
    expect(ams(["decide", "--fixture", FIXTURE, "--weights", "1,2"]).code).toBe(2);
  });

  it("χ rejects strategies that exceed the available resources", () => {
    const tight = tmpJson(fixtureSpec({ timeBudgetMs: 300, tolerance: 1e-3 }));
    for (const cores of [1, 2, 4]) {
      const out = amsJson(["decide", tight, "--cores", String(cores)]);
      const rejected = out.candidates.filter((c: Json) =>
        c.rejections.some((r: Json) => r.code === "resources"),
      );
      expect(rejected.length, `cores=${cores}`).toBeGreaterThan(0);
      for (const c of rejected) {
        expect(c.admissible).toBe(false);
        expect(c.requiredUnits).toBeGreaterThan(c.effectiveUnits);
      }
      expect(out.selected).not.toBeNull();
      expect(out.selected.requiredUnits).toBeLessThanOrEqual(out.selected.effectiveUnits);
      expect(out.selected.admissible).toBe(true);
    }
    // fewer resources never accepts a strategy with more units than exist
    const one = amsJson(["decide", tight, "--cores", "1"]);
    const four = amsJson(["decide", tight, "--cores", "4"]);
    const units = (o: Json) => o.selected.resources.reduce((n: number, r: Json) => n + r.units, 0);
    expect(units(one)).toBeLessThanOrEqual(units(four));
  });

  it("only uses the simulated virtual cluster when explicitly allowed", () => {
    const hasSimulatedRejection = (o: Json) =>
      o.candidates.some((c: Json) => c.rejections.some((r: Json) => r.code === "simulated"));
    expect(hasSimulatedRejection(amsJson(["decide", "--fixture", FIXTURE]))).toBe(true);
    expect(
      hasSimulatedRejection(amsJson(["decide", "--fixture", FIXTURE, "--allow-simulated"])),
    ).toBe(false);
  });
});

describe("Scheduler", () => {
  for (const mode of ["static", "dynamic", "dynamic-ml"]) {
    it(`${mode}: every task once, parents before children, no overlap per unit`, () => {
      const dec = amsJson(["decompose", "--fixture", FIXTURE]);
      const out = amsJson(["schedule", "--fixture", FIXTURE, "--mode", mode, "--p", "8"]);
      expect(out.mode).toBe(mode);
      expect(out.simulated).toBe(true);
      expect(out.processors).toBe(8);
      expect(out.validation).toMatchObject({ valid: true, acyclic: true, violations: [] });
      const a = new Map<string, Json>(out.plan.assignments.map((x: Json) => [x.subtaskId, x]));
      expect(a.size).toBe(dec.graph.nodes.length);
      for (const n of dec.graph.nodes) expect(a.has(n.id)).toBe(true);
      for (const e of dec.graph.edges) {
        expect((a.get(e.to) as Json).start).toBeGreaterThanOrEqual(
          (a.get(e.from) as Json).finish - 1e-9,
        );
      }
      const byUnit = new Map<string, Json[]>();
      for (const x of out.plan.assignments)
        byUnit.set(x.resourceId, [...(byUnit.get(x.resourceId) ?? []), x]);
      for (const list of byUnit.values()) {
        list.sort((p: Json, q: Json) => p.start - q.start);
        for (let i = 1; i < list.length; i++)
          expect(list[i].start).toBeGreaterThanOrEqual(list[i - 1].finish - 1e-9);
      }
      expect(out.plan.makespan).toBeCloseTo(
        Math.max(...out.plan.assignments.map((x: Json) => x.finish)),
        6,
      );
      expect(out.stats.speedup).toBeGreaterThan(1);
      expect(out.stats.efficiency).toBeLessThanOrEqual(1 + 1e-9);
      for (const u of out.stats.perUnit) {
        expect(u.utilization).toBeGreaterThanOrEqual(0);
        expect(u.utilization).toBeLessThanOrEqual(1);
      }
    });
  }

  it("dynamic scheduling is at least as fast as the static partition on the same graph", () => {
    const t = (mode: string) =>
      amsJson(["schedule", "--fixture", FIXTURE, "--mode", mode, "--p", "8"]).stats
        .makespan as number;
    expect(t("dynamic")).toBeLessThanOrEqual(t("static") + 1e-9);
    expect(t("dynamic-ml")).toBeLessThanOrEqual(t("static") + 1e-9);
  });

  it("rebalancing never breaks DAG order and never lengthens the plan", () => {
    const out = amsJson([
      "schedule",
      "--fixture",
      FIXTURE,
      "--mode",
      "static",
      "--p",
      "8",
      "--rebalance",
    ]);
    expect(out.rebalance.validation.valid).toBe(true);
    expect(out.rebalance.makespanAfter).toBeLessThanOrEqual(out.rebalance.makespanBefore + 1e-9);
    expect(out.rebalance.makespanAfter).toBeLessThan(out.rebalance.makespanBefore); // imbalanced static plan improves
  });

  it("zero-cost tasks complete at their start: setup(0) → compute(1) schedules in every mode", () => {
    const node = (id: string, cost: number) => ({
      id,
      method: "FDM",
      params: { epsilon: 0.001, r: 1 },
      cost,
      parallelizable: true,
    });
    const graphs = {
      "setup → compute": {
        nodes: [node("setup", 0), node("compute", 1)],
        edges: [{ from: "setup", to: "compute" }],
      },
      "zero-cost fan-out, join and tail": {
        nodes: [node("a", 0), node("b", 1), node("c", 2), node("d", 0), node("e", 1)],
        edges: [
          { from: "a", to: "b" },
          { from: "a", to: "c" },
          { from: "b", to: "d" },
          { from: "c", to: "d" },
          { from: "d", to: "e" },
        ],
      },
      "only zero-cost tasks": {
        nodes: [node("x", 0), node("y", 0)],
        edges: [{ from: "x", to: "y" }],
      },
    };
    for (const [label, graph] of Object.entries(graphs)) {
      for (const mode of ["static", "dynamic", "dynamic-ml"]) {
        const out = amsJson(["schedule", tmpJson(graph), "--mode", mode, "--p", "2"]);
        const where = `${label} / ${mode}`;
        expect(out.validation.valid, where).toBe(true);
        expect(out.plan.assignments.length, where).toBe(graph.nodes.length);
        const a = new Map<string, Json>(out.plan.assignments.map((x: Json) => [x.subtaskId, x]));
        for (const e of graph.edges)
          expect((a.get(e.to) as Json).start, where).toBeGreaterThanOrEqual(
            (a.get(e.from) as Json).finish - 1e-9,
          );
        // the makespan lies between the critical path and the serial total (comm. overheads aside)
        const critical = label === "setup → compute" ? 1 : label === "only zero-cost tasks" ? 0 : 3;
        const total = label === "setup → compute" ? 1 : label === "only zero-cost tasks" ? 0 : 4;
        expect(out.plan.makespan, where).toBeGreaterThanOrEqual(critical - 1e-9);
        expect(out.plan.makespan, where).toBeLessThan(total + 1);
      }
    }
  });

  it("accepts an explicit task graph and rejects a cyclic one", () => {
    const node = (id: string, cost: number) => ({
      id,
      method: "FDM",
      params: { epsilon: 0.001, r: 1 },
      cost,
      parallelizable: true,
    });
    const graph = {
      nodes: [node("a", 1), node("b", 2), node("c", 2), node("d", 1)],
      edges: [
        { from: "a", to: "b" },
        { from: "a", to: "c" },
        { from: "b", to: "d" },
        { from: "c", to: "d" },
      ],
    };
    const ok = amsJson(["schedule", tmpJson(graph), "--mode", "dynamic", "--p", "2"]);
    expect(ok.validation.valid).toBe(true);
    expect(ok.plan.makespan).toBeGreaterThanOrEqual(4);
    const cyclic = { ...graph, edges: [...graph.edges, { from: "d", to: "a" }] };
    const bad = ams(["schedule", tmpJson(cyclic), "--mode", "dynamic", "--p", "2"]);
    expect(bad.code).toBe(70);
    expect(JSON.parse(bad.stderr).error.message).toMatch(/cycle/);
  });
});

describe("virtual cluster scaling", () => {
  const rowsOf = (out: Json, mode: string) => out.rows.filter((r: Json) => r.mode === mode);
  for (const scenario of ["hotspots", "multilayer", "multiphysics"]) {
    it(`${scenario}: dynamic ≥ static and dynamic-ml ≥ dynamic at p=16; efficiency ≤ 1; labelled simulated`, () => {
      const out = amsJson(["scaling", scenario, "--p", "1,2,4,8,16,32"]);
      expect(out.simulated).toBe(true);
      expect(out.scenario).toBe(scenario);
      expect(out.rows).toHaveLength(18);
      const at16 = (mode: string) => rowsOf(out, mode).find((r: Json) => r.p === 16) as Json;
      expect(at16("dynamic").speedup).toBeGreaterThanOrEqual(at16("static").speedup);
      expect(at16("dynamic-ml").speedup).toBeGreaterThanOrEqual(at16("dynamic").speedup);
      for (const r of out.rows) {
        expect(r.simulated).toBe(true);
        expect(r.efficiency).toBeLessThanOrEqual(1 + 1e-9);
        expect(r.efficiency).toBeGreaterThan(0);
        expect(r.speedup).toBeCloseTo(r.efficiency * r.p, 2);
        expect(r.loadBalance).toBeGreaterThan(0);
        expect(r.loadBalance).toBeLessThanOrEqual(1 + 1e-9);
        expect(r.commImbalance).toBeGreaterThanOrEqual(1 - 1e-9);
      }
      for (const mode of ["static", "dynamic", "dynamic-ml"]) {
        const rows = rowsOf(out, mode);
        expect(rows[0].speedup).toBeCloseTo(1, 6); // p = 1
        for (let i = 1; i < rows.length; i++) expect(rows[i].time).toBeLessThan(rows[i - 1].time);
      }
      // computed numbers are shown next to the thesis table 4.5 reference, clearly labelled
      expect(out.comparison.table).toBe("4.5");
      expect(out.comparison.p).toBe(16);
      expect(out.comparison.reference).toMatch(/reported in thesis/);
      expect(out.comparison.rows).toHaveLength(3);
      for (const r of out.comparison.rows) {
        expect(r.computed.speedup).toBeGreaterThan(0);
        expect(r.reportedInThesis.speedup).toBeGreaterThan(0);
      }
    });
  }

  it("is deterministic and responds to the scenario parameters", () => {
    const a = amsJson([
      "scaling",
      "multilayer",
      "--p",
      "4,16",
      "--layers",
      "50",
      "--contrast",
      "1000",
    ]);
    const b = amsJson([
      "scaling",
      "multilayer",
      "--p",
      "4,16",
      "--layers",
      "50",
      "--contrast",
      "1000",
    ]);
    expect(a).toEqual(b);
    const c = amsJson(["scaling", "multilayer", "--p", "4,16", "--layers", "300"]);
    expect(c.tasks).toBeGreaterThan(a.tasks);
    expect(ams(["scaling", "bogus"]).code).toBe(2);
  });
});

describe("adaptive loop (demo mode: SyntheticSolver)", () => {
  it("converges on the fixture within the iteration bound and switches strategy", () => {
    const r = ams(["run", "--solver", "demo", "--fixture", FIXTURE]);
    expect(r.code).toBe(0);
    const out = JSON.parse(r.stdout);
    expect(out.status).toBe("converged");
    expect(out.simulated).toBe(true);
    expect(out.solver).toBe("synthetic");
    expect(out.iterations).toBeLessThanOrEqual(out.maxIterations);
    expect(out.trace.length).toBe(out.iterations);
    const last = out.trace.at(-1);
    expect(last.error).toBeLessThanOrEqual(out.epsilon);
    expect(last.criteriaMet).toBe(true);
    expect(out.trace[0].error).toBeGreaterThan(out.epsilon); // starts above ε …
    expect(out.trace[1].error).toBeLessThan(out.trace[0].error); // … and drops
    expect(out.strategySwitches).toBeGreaterThanOrEqual(1);
    const methods = new Set(out.trace.map((t: Json) => t.method));
    expect(methods.size).toBeGreaterThanOrEqual(2); // e.g. FDM → AdaptiveFDM
    expect(out.trace[0].level).toBe("L3");
    expect(out.trace[0].correction).toBe("initial");
    // the thesis history screen (Д5) columns
    for (const row of out.trace) {
      for (const k of [
        "iteration",
        "method",
        "h",
        "level",
        "subtasks",
        "resources",
        "error",
        "timeMs",
        "criteriaMet",
        "utilization",
        "tier",
        "complexity",
      ]) {
        expect(row).toHaveProperty(k);
      }
      expect(row.resources.length).toBeGreaterThan(0);
    }
    expect(out.trace.map((t: Json) => t.iteration)).toEqual(
      out.trace.map((_: Json, i: number) => i),
    );
    // changing tier (table 2.1) and growing resources are visible in the trace
    expect(new Set(out.trace.map((t: Json) => t.tier)).size).toBeGreaterThanOrEqual(2);
    expect(Math.max(...out.trace.map((t: Json) => t.threads))).toBeGreaterThan(
      out.trace[0].threads,
    );
    // dashboard summary (Д1)
    expect(out.summary.task.tier).toBeDefined();
    expect(out.summary.strategy.subtasks).toBeGreaterThan(1);
    expect(out.summary.results.converged).toBe(true);
    expect(out.summary.results.gpuPercent).toBeNull(); // no GPU is available: reported as n/a, never faked
  });

  it("is deterministic", () => {
    expect(amsJson(["run", "--solver", "demo", "--fixture", FIXTURE])).toEqual(
      amsJson(["run", "--solver", "demo", "--fixture", FIXTURE]),
    );
  });

  it("recovers from a transient solver failure by retrying with a smaller step", () => {
    const r = ams(["run", "--solver", "demo", "--fixture", FIXTURE, "--inject-failure", "1"]);
    expect(r.code).toBe(0);
    const out = JSON.parse(r.stdout);
    expect(out.status).toBe("converged");
    const kinds = out.events.map((e: Json) => e.kind);
    expect(kinds).toContain("solver-error");
    expect(kinds).toContain("retry");
    expect(out.events.find((e: Json) => e.kind === "solver-error").iteration).toBe(1);
  });

  it("routes around a persistently failing method without crashing", () => {
    const r = ams([
      "run",
      "--solver",
      "demo",
      "--fixture",
      FIXTURE,
      "--fail-methods",
      "AdaptiveFDM",
    ]);
    expect([0, 1]).toContain(r.code); // never an internal error
    const out = JSON.parse(r.stdout);
    expect(out.events.map((e: Json) => e.kind)).toContain("method-blocked");
    const failedAt = out.trace.findIndex((t: Json) => t.status === "solver-error");
    expect(failedAt).toBeGreaterThanOrEqual(0);
    for (const row of out.trace.slice(failedAt + 1)) {
      expect(row.status).toBe("ok");
      expect(row.method).not.toBe("AdaptiveFDM");
    }
    expect(out.trace.length).toBeLessThanOrEqual(out.maxIterations);
  });

  it("accepts a pluggable RL controller whose proposals still pass χ", () => {
    const r = ams(["run", "--solver", "demo", "--fixture", FIXTURE, "--rl", "threshold"]);
    expect(r.code).toBe(0);
    const out = JSON.parse(r.stdout);
    expect(out.status).toBe("converged");
    for (const row of out.trace)
      expect(["heuristic", "rl", "kb", "ml", "user"]).toContain(row.source);
    expect(ams(["run", "--solver", "demo", "--fixture", FIXTURE, "--rl", "ppo"]).code).toBe(2);
  });

  it("stops at the iteration bound and reports it", () => {
    const r = ams(["run", "--solver", "demo", "--fixture", FIXTURE, "--max-iterations", "1"]);
    expect(r.code).toBe(1);
    const out = JSON.parse(r.stdout);
    expect(out.status).toBe("max-iterations");
    expect(out.iterations).toBe(1);
  });

  it("runs every catalog problem to completion", () => {
    for (const p of amsJson(["catalog", "problems"]) as Json[]) {
      const r = ams(["run", "--solver", "demo", tmpJson(p.defaultSpec)]);
      expect([0, 1], `${p.id}: ${r.stderr}`).toContain(r.code);
      const out = JSON.parse(r.stdout);
      expect(out.trace.length).toBeGreaterThan(0);
      expect(out.trace.length).toBeLessThanOrEqual(out.maxIterations);
    }
  });
});

describe("Knowledge Base", () => {
  it("kNN returns the nearest seeded record for every seed (features nudged by 1%)", () => {
    const out = amsJson(["kb", "demo"]);
    expect(out.size).toBe(out.seeded.length);
    expect(out.seeded.length).toBeGreaterThanOrEqual(8);
    expect(out.queries.length).toBe(out.seeded.length);
    for (const q of out.queries) {
      expect(q.nearestIsExpected, q.label).toBe(true);
      expect(q.neighbours[0].id).toBe(q.expectedNearest);
      const d = q.neighbours.map((n: Json) => n.distance as number);
      expect([...d].sort((a, b) => a - b)).toEqual(d);
    }
  });

  it("returns the exact seeded record at distance 0 for its own features", () => {
    const seeds = amsJson(["kb", "demo"]).seeded as Json[];
    for (const seed of [seeds[2], seeds[5], seeds.at(-1)] as Json[]) {
      const out = amsJson(["kb", "demo", "--query", JSON.stringify(seed.features), "--k", "2"]);
      const n = out.queries[0].neighbours;
      expect(n).toHaveLength(2);
      expect(n[0].id).toBe(seed.id);
      expect(n[0].distance).toBe(0);
      expect(n[1].distance).toBeGreaterThan(0);
    }
  });

  it("feeds neighbours to the Decision Engine as priors without letting the KB decide", () => {
    const out = amsJson(["kb", "demo"]);
    expect(out.priors.neighbours.length).toBeGreaterThan(0);
    expect(out.priors.neighbours[0].distance).toBe(0); // the fixture is itself a seed
    expect(out.priors.selectedWithPriors).toBeTruthy();
    expect(out.priors.kbCandidates.length).toBeGreaterThan(0);
    for (const c of out.priors.kbCandidates) expect(typeof c.admissible).toBe("boolean"); // χ still applies
  });

  it("adopts KB strategies only on the current inventory (capacity clamped, unavailable dropped)", () => {
    const check = (flags: string[], maxUnits: number, allowed: string[]) => {
      const out = amsJson(["kb", "demo", ...flags]);
      expect(out.priors.kbCandidates.length, flags.join(" ")).toBeGreaterThan(0);
      for (const c of out.priors.kbCandidates) {
        expect(c.resources.length).toBeGreaterThan(0);
        for (const r of c.resources) {
          expect(allowed, `${c.id} uses ${r.id}`).toContain(r.id);
          expect(r.available).toBe(true);
          expect(r.units, `${c.id} on ${r.id}`).toBeLessThanOrEqual(maxUnits);
        }
      }
      return out;
    };
    // the seeds were recorded on 4 edge + 4 browser units: a 1-core inventory must clamp them
    check(["--cores", "1"], 1, ["edge-cpu", "browser-cpu"]);
    check(["--cores", "2"], 2, ["edge-cpu", "browser-cpu"]);
    // hardware that is no longer available is dropped from the adopted strategy
    check(["--cores", "2", "--unavailable", "browser-cpu"], 2, ["edge-cpu"]);
    // and a strategy whose hardware is all gone is not a candidate at all
    const gone = amsJson(["kb", "demo", "--unavailable", "edge-cpu,browser-cpu"]);
    expect(gone.priors.kbCandidates).toEqual([]);
    expect(
      gone.priors.selectedWithPriors === null || !gone.priors.selectedWithPriors.startsWith("kb:"),
    ).toBe(true);
  });

  it("run --kb uses neighbours and stores the outcome", () => {
    const out = amsJson(["run", "--solver", "demo", "--fixture", FIXTURE, "--kb"]);
    expect(out.kb.neighbours).toBeGreaterThan(0);
    expect(out.kb.stored).toMatch(/^kb-P6-/);
  });
});
