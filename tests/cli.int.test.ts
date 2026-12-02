/**
 * Black-box tests of the `ams` CLI: spawn it as a process, assert on stdout JSON and exit codes.
 */
import { spawnSync } from "node:child_process";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { beforeAll, describe, expect, it } from "vitest";
import type { Json } from "./helpers.ts";

const bin = path.resolve(import.meta.dirname, "../packages/core/bin/ams.mjs");

function ams(args: string[], input?: string) {
  const r = spawnSync(process.execPath, [bin, ...args], { encoding: "utf8", input });
  return { code: r.status, stdout: r.stdout, stderr: r.stderr };
}

let dir: string;
function fixture(name: string, content: unknown): string {
  const file = path.join(dir, name);
  writeFileSync(file, typeof content === "string" ? content : JSON.stringify(content));
  return file;
}

beforeAll(() => {
  dir = mkdtempSync(path.join(tmpdir(), "ams-cli-"));
});

describe("ams catalog", () => {
  it("lists problems P1–P6 with bilingual names, normalized defaults and param schemas", () => {
    const r = ams(["catalog", "problems"]);
    expect(r.code).toBe(0);
    const problems = JSON.parse(r.stdout) as Json[];
    expect(problems.map((p) => p.id)).toEqual(["P1", "P2", "P3", "P4", "P5", "P6"]);
    for (const p of problems) {
      expect(p.name.uk).toMatch(/\S/);
      expect(p.name.en).toMatch(/\S/);
      expect(p.defaultSpec.problem).toBe(p.id);
      expect(p.paramSchema.type).toBe("object");
      expect(Object.keys(p.paramSchema.properties).length).toBeGreaterThan(0);
    }
  });

  it("carries the SPEC §4 defaults", () => {
    const problems = JSON.parse(ams(["catalog", "problems"]).stdout) as Json[];
    const byId = Object.fromEntries(problems.map((p) => [p.id, p.defaultSpec.params]));
    expect(byId.P1.D).toBe(0.01);
    expect(byId.P1.uniform).toEqual({ h: 0.01, dt: 0.001 });
    expect(byId.P2.hMin).toBe(0.01);
    expect(byId.P2.hMax).toBe(0.1);
    expect(byId.P2.splitThreshold).toBe(0.05);
    expect(byId.P2.mergeThreshold).toBe(0.01);
    expect(byId.P3.referenceNodes).toBe(4096);
    expect(byId.P3.coarseNodes).toBe(256);
    expect(byId.P3.cflLimit).toBe(0.45);
    expect(byId.P5.lambda).toEqual([400, 800]);
    expect(byId.P5.layers).toEqual([
      { n: 1.5, d: 100 },
      { n: 2.0, d: 50 },
      { n: 1.7, d: 200 },
    ]);
    expect(byId.P5.harmonics).toBe(15);
    expect(byId.P6.processors).toEqual([1, 2, 4, 8, 16, 32]);
  });

  it("lists the method catalog with an executable flag", () => {
    const r = ams(["catalog", "methods"]);
    expect(r.code).toBe(0);
    const methods = JSON.parse(r.stdout) as Array<{ id: string; executable: boolean }>;
    const ids = methods.map((m) => m.id);
    for (const id of ["FDM", "FEM", "FVM", "BEM", "FDTD", "TMM", "AdaptiveFDM"]) {
      expect(ids).toContain(id);
    }
    const flag = (id: string) => methods.find((m) => m.id === id)?.executable;
    expect(flag("FDM")).toBe(true);
    expect(flag("TMM")).toBe(true);
    // M2c: FEM and AdaptiveFEM are executable; FVM, BEM and RCWA stay catalog references.
    expect(flag("FEM")).toBe(true);
    expect(flag("AdaptiveFEM")).toBe(true);
    expect(flag("FVM")).toBe(false);
    expect(flag("BEM")).toBe(false);
    expect(flag("RCWA")).toBe(false);
  });
});

describe("ams validate", () => {
  it("normalizes a minimal valid spec (exit 0)", () => {
    const r = ams(["validate", fixture("p1.json", { problem: "P1" })]);
    expect(r.code).toBe(0);
    const out = JSON.parse(r.stdout);
    expect(out.valid).toBe(true);
    expect(out.spec.problem).toBe("P1");
    expect(out.spec.params.D).toBe(0.01);
    expect(out.spec.tolerance).toBe(0.001);
    expect(out.spec.objectives).toEqual({ alpha: 1, beta: 0.1, gamma: 0.1 });
  });

  it("accepts overrides and reads stdin with `-`", () => {
    const r = ams(
      ["validate", "-"],
      JSON.stringify({
        problem: "P3",
        params: { profile: "C", coarseNodes: 128 },
        tolerance: 0.01,
      }),
    );
    expect(r.code).toBe(0);
    const out = JSON.parse(r.stdout);
    expect(out.spec.params.profile).toBe("C");
    expect(out.spec.params.coarseNodes).toBe(128);
    expect(out.spec.params.referenceNodes).toBe(4096);
    expect(out.spec.tolerance).toBe(0.01);
  });

  it("rejects invalid parameters with issues and a non-zero exit code", () => {
    const r = ams([
      "validate",
      fixture("bad.json", { problem: "P1", params: { D: -1, times: [] } }),
    ]);
    expect(r.code).toBe(1);
    const out = JSON.parse(r.stdout);
    expect(out.valid).toBe(false);
    expect(out.error.code).toBe("validation_error");
    const paths = out.error.issues.map((i: { path: string }) => i.path);
    expect(paths).toContain("params.D");
    expect(paths).toContain("params.times");
  });

  it("rejects an unknown problem id", () => {
    const r = ams(["validate", fixture("p9.json", { problem: "P9" })]);
    expect(r.code).toBe(1);
    expect(JSON.parse(r.stdout).error.issues[0].path).toBe("problem");
  });

  it("rejects a P5 stack with a non-positive layer", () => {
    const spec = { problem: "P5", params: { layers: [{ n: 1.5, d: 0 }] } };
    const r = ams(["validate", fixture("p5.json", spec)]);
    expect(r.code).toBe(1);
    expect(JSON.parse(r.stdout).error.issues[0].path).toBe("params.layers.0.d");
  });

  it("reports malformed JSON as invalid_json (exit 1)", () => {
    const r = ams(["validate", fixture("broken.json", "{nope")]);
    expect(r.code).toBe(1);
    expect(JSON.parse(r.stdout).error.code).toBe("invalid_json");
  });

  it("reports a missing file as a usage/IO error (exit 2, JSON on stderr)", () => {
    const r = ams(["validate", path.join(dir, "missing.json")]);
    expect(r.code).toBe(2);
    expect(JSON.parse(r.stderr).error.code).toBe("io_error");
  });

  it("every catalog default spec validates and is a fixed point of normalization", () => {
    const problems = JSON.parse(ams(["catalog", "problems"]).stdout) as Json[];
    for (const p of problems) {
      const r = ams(["validate", fixture(`${p.id}.json`, p.defaultSpec)]);
      expect(r.code, `${p.id}: ${r.stdout}`).toBe(0);
      expect(JSON.parse(r.stdout).spec).toEqual(p.defaultSpec);
    }
  });
});

describe("ams usage", () => {
  it("prints the version", () => {
    const r = ams(["--version"]);
    expect(r.code).toBe(0);
    expect(JSON.parse(r.stdout)).toMatchObject({
      name: "ams",
      version: expect.stringMatching(/^\d+\.\d+\.\d+/),
    });
  });

  it("fails on an unknown command with exit 2", () => {
    const r = ams(["frobnicate"]);
    expect(r.code).toBe(2);
    expect(JSON.parse(r.stderr).error.code).toBe("usage");
  });

  it("fails when no command is given", () => {
    expect(ams([]).code).toBe(2);
  });
});
