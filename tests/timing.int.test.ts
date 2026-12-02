/**
 * Black-box tests of the timing contract (docs/PLATFORM.md "Timing"): every time the platform shows
 * is non-zero and states where it comes from.
 *
 * In production a Worker's clock does not advance during CPU work, so solver CPU time can only be
 * seen by the *caller*, as the round trip of an awaited RPC (`timing: "edge-roundtrip"`), and
 * experiment run times are the calibrated work model (`timing: "work-model"`). `cf dev` (workerd)
 * has a continuous clock, so these tests cannot reproduce the frozen clock itself; they pin the
 * contract instead — source labels and non-zero values on every path, which are the same
 * deterministic code path locally and deployed (`E2E_BASE_URL`).
 *
 * Never asserts speedups or absolute timings (shared CI runners are noisy): only `> 0`, labels and
 * agreement between the numbers of one response.
 */
import { describe, expect, it } from "vitest";
import { amsJson } from "./ams-cli.ts";
import type { Json } from "./helpers.ts";
import { api, createRun, SMALL, waitForRun } from "./platform-helpers.ts";

const RUN_TIMEOUT = 150_000;

/** ~2 M node-steps of real P3 work: far more than a frozen clock can show as 0. */
const HEAVY_P3 = {
  problem: "P3",
  tolerance: 0.1,
  params: { referenceNodes: 4096, coarseNodes: 1024, steps: 2000 },
};

async function finished(spec: Json, options: Json): Promise<{ run: Json; events: Json[] }> {
  const created = await createRun(spec, options);
  expect(created.status).toBe(202);
  const id = created.json.id as string;
  const run = await waitForRun(id, RUN_TIMEOUT - 10_000);
  expect(run.status).toBe("succeeded");
  const events = (await api("GET", `/api/runs/${id}/events`)).json.events as Json[];
  return { run, events };
}

describe("run timings (edge)", () => {
  it("times a lone real subtask by the awaited round trip and labels it", {
    timeout: RUN_TIMEOUT,
  }, async () => {
    const { run, events } = await finished(HEAVY_P3, {
      execution: "edge",
      solver: "real",
      maxIterations: 1,
    });
    // E.timeMs and Z.wallTimeMs are measured and say how.
    expect(run.efficiency.timeMs).toBeGreaterThan(0);
    expect(run.efficiency.timing).toBe("edge-roundtrip");
    expect(run.summary.results.timing).toBe("edge-roundtrip");
    const z = (await api("GET", `/api/runs/${run.id}/result`)).json;
    expect(z.result.wallTimeMs).toBeGreaterThan(0);
    expect(z.result.timing).toBe("edge-roundtrip");
    expect(z.efficiency.timing).toBe("edge-roundtrip");

    // Every subtask ran behind the binding (even a lone one) and ends with a labelled duration.
    const ends = events.filter((e) => e.type === "subtask.end");
    expect(ends.length).toBeGreaterThanOrEqual(1);
    for (const e of ends) {
      expect(e.ok).toBe(true);
      expect(e.executedOn).toBe("fanout");
      expect(e.resource).toMatch(/^edge-cpu#\d+$/);
      expect(e.wallMs).toBeGreaterThan(0);
      expect(e.timing).toBe("edge-roundtrip");
    }

    // The same numbers on the iteration rows.
    const its = (await api("GET", `/api/runs/${run.id}/iterations`)).json.iterations as Json[];
    expect(its.length).toBeGreaterThanOrEqual(1);
    for (const r of its.filter((x) => x.status === "ok")) {
      expect(r.timeMs).toBeGreaterThan(0);
      expect(r.execution.timing).toBe("edge-roundtrip");
      expect(r.execution.executedOn.fanout).toBe(r.subtasks);
      expect(r.execution.wallMs).toBeGreaterThan(0);
      for (const [, , ms] of r.execution.timings as [string, string, number][]) {
        expect(ms).toBeGreaterThan(0);
      }
    }
  });

  it("keeps the demo solver's modelled durations and labels them simulated", {
    timeout: RUN_TIMEOUT,
  }, async () => {
    const { run, events } = await finished(
      { problem: "P6", tolerance: 1e-3 },
      { execution: "edge", solver: "demo", maxIterations: 2 },
    );
    expect(run.simulated).toBe(true);
    expect(run.efficiency.timing).toBe("simulated");
    const ends = events.filter((e) => e.type === "subtask.end");
    expect(ends.length).toBeGreaterThanOrEqual(1);
    for (const e of ends) expect(e.timing).toBe("simulated");
  });

  it("labels the other real problems the same way (decomposed runs too)", {
    timeout: RUN_TIMEOUT,
  }, async () => {
    const spec = {
      ...(SMALL.P3?.spec as Json),
      tolerance: 0.05,
      featureOverrides: { nu: 0.7, H: 0.8, G: 0.6 },
    };
    const { run, events } = await finished(spec, {
      execution: "edge",
      solver: "real",
      maxIterations: 4,
    });
    expect(run.efficiency.timeMs).toBeGreaterThan(0);
    expect(run.efficiency.timing).toBe("edge-roundtrip");
    for (const e of events.filter((x) => x.type === "subtask.end" && x.ok)) {
      expect(e.wallMs).toBeGreaterThan(0);
      expect(e.timing).toBe("edge-roundtrip");
    }
  });
});

/** Every column that declares a timing source holds non-zero numbers in every row. */
function expectTimedColumns(result: Json, source: string): number {
  let checked = 0;
  for (const table of result.tables as Json[]) {
    for (const col of table.columns as Json[]) {
      if (col.timing === undefined) continue;
      expect(col.timing, `${table.id}.${col.key}`).toBe(source);
      for (const row of table.rows as Json[]) {
        expect(typeof row[col.key], `${table.id}.${col.key}`).toBe("number");
        expect(row[col.key], `${table.id}.${col.key}`).toBeGreaterThan(0);
        checked++;
      }
    }
  }
  return checked;
}

describe("experiment timings (edge)", () => {
  for (const [id, minCells] of [
    ["t4.3", 16],
    ["t4.6", 3],
    ["t4.2", 2],
    ["t4.4", 2],
  ] as const) {
    it(`${id}: time columns are non-zero and state their source`, {
      timeout: 120_000,
    }, async () => {
      // `refresh` recomputes with the code under test (a local dev cache outlives code changes).
      const r = await api("GET", `/api/experiments/${id}?refresh=1`);
      expect(r.status).toBe(200);
      // Per-run times: the calibrated work model (a Worker's clock stands still during CPU work),
      // so ratios in this response are ratios of modelled work — it says so.
      expect(r.json.timing).toBe("work-model");
      expect(r.json.summary.timing).toBe("work-model");
      expect(JSON.stringify(r.json.notes)).toMatch(/work model/i);
      expect(expectTimedColumns(r.json, "work-model")).toBeGreaterThanOrEqual(minCells);
      // The experiment's own compute time is the awaited round trip, measured by the caller.
      expect(r.json.wallTimeSource).toBe("edge-roundtrip");
      expect(r.json.wallTimeMs).toBeGreaterThan(0);
    });
  }

  it("optics: summary times are non-zero and labelled", { timeout: 120_000 }, async () => {
    const r = await api("GET", "/api/experiments/optics?refresh=1");
    expect(r.status).toBe(200);
    expect(r.json.timing).toBe("work-model");
    expect(r.json.summary.timeMsUniform).toBeGreaterThan(0);
    expect(r.json.summary.timeMsAdaptive).toBeGreaterThan(0);
    expect(r.json.wallTimeSource).toBe("edge-roundtrip");
    expect(r.json.wallTimeMs).toBeGreaterThan(0);
  });

  it("t4.3 rows keep the shape the UI reads (times, speedup, thesis reference)", {
    timeout: 120_000,
  }, async () => {
    const r = await api("GET", "/api/experiments/t4.3?refresh=1");
    const rows = r.json.tables[0].rows as Json[];
    expect(rows.length).toBeGreaterThanOrEqual(16);
    for (const row of rows) {
      expect(row.timeS).toBeGreaterThan(0);
      expect(row.speedup).toBeGreaterThan(0);
      expect(row).toHaveProperty("reportedInThesis");
    }
    // The reference row is the denominator of every speedup.
    for (const row of rows.filter((x) => x.variant === "reference")) expect(row.speedup).toBe(1);
  });

  it("the virtual-cluster scaling study stays labelled simulated, with a measured compute time", async () => {
    const r = await api("GET", "/api/experiments/scaling?refresh=1");
    expect(r.status).toBe(200);
    expect(r.json.timing).toBe("simulated");
    expect(r.json.summary.simulated).toBe(true);
    expect(r.json.wallTimeSource).toBe("edge-roundtrip");
    expect(r.json.wallTimeMs).toBeGreaterThan(0);
  });
});

describe("experiment timings (CLI)", () => {
  it("measures real Node wall times and says so", { timeout: 120_000 }, () => {
    const r = amsJson(["experiment", "t4.6", "--summary", "--repeat", "3"]);
    expect(r.timing).toBe("node");
    expect(r.wallTimeSource).toBe("node");
    expect(r.wallTimeMs).toBeGreaterThan(0);
    expect(expectTimedColumns(r, "node")).toBeGreaterThanOrEqual(3);
    expect(JSON.stringify(r.notes)).not.toMatch(/not clock readings/);
  });
});
