/**
 * Golden outputs for the Python parity work (M3b): the committed JSON files must match what the
 * `ams` CLI produces today (relative tolerance 1e-9), stay below 200 KB, and be self-consistent.
 * The comparison runs `scripts/generate-golden.mjs --check` as a process (black box).
 */
import { spawnSync } from "node:child_process";
import { readFileSync, statSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import type { Json } from "./helpers.ts";

const core = path.resolve(import.meta.dirname, "../packages/core");
const golden = (name: string): Json =>
  JSON.parse(readFileSync(path.join(core, "golden", name), "utf8"));
const FILES = [
  "p3-A-coarse.json",
  "p3-B-coarse.json",
  "p3-C-coarse.json",
  "p3-D-coarse.json",
  "p5-default.json",
];

describe("golden outputs", () => {
  it("are up to date with the CLI (golden:check)", () => {
    const r = spawnSync(
      process.execPath,
      [path.join(core, "scripts/generate-golden.mjs"), "--check"],
      {
        encoding: "utf8",
        maxBuffer: 256 * 1024 * 1024,
      },
    );
    expect(r.stderr).toBe("");
    expect(r.status).toBe(0);
    expect(r.stdout).toContain("up to date");
  });

  it("are small (< 200 KB), deterministic (no wall times) and self-consistent", () => {
    for (const f of FILES) {
      expect(statSync(path.join(core, "golden", f)).size).toBeLessThan(200 * 1024);
      const g = golden(f);
      expect(g.schema).toBe("ams-golden/1");
      expect(JSON.stringify(g)).not.toMatch(/wallTimeMs|referenceWallTimeMs/);
    }
    for (const profile of ["A", "B", "C", "D"]) {
      const g = golden(`p3-${profile}-coarse.json`);
      expect(g.params.profile).toBe(profile);
      expect(g.variant).toBe("coarse");
      expect(g.series["u(x,T)"].x).toHaveLength(257);
      expect(g.series["u(x,T)"].y).toHaveLength(257);
      expect(g.series["u(x,T)"].y[0]).toBe(0); // Dirichlet ends
      expect(g.series["u(x,T)"].y[256]).toBe(0);
      expect(g.scalars.Nx).toBe(256);
    }
    const p5 = golden("p5-default.json");
    expect(p5.series["T(λ)"].x).toHaveLength(401);
    expect(p5.fieldAbsE.lambdaNm).toEqual([400, 450, 500, 550, 600, 650, 700, 750, 800]);
    expect(p5.fieldAbsE.data).toHaveLength(9 * 300);
    const T: number[] = p5.series["T(λ)"].y;
    const R: number[] = p5.series["R(λ)"].y;
    for (let i = 0; i < T.length; i++) {
      expect(Math.abs((T[i] as number) + (R[i] as number) - 1)).toBeLessThan(1e-9);
    }
  });
});
