#!/usr/bin/env node
/**
 * Generates the golden outputs for the later Python parity work (M3b) by driving the `ams` CLI
 * (black box, like the tests). Writes small JSON files (< 200 KB each) to `packages/core/golden/`:
 *
 *   p3-{A,B,C,D}-coarse.json   P3 coarse uniform variant: u(x,T), k(x) + scalars, per profile
 *   p5-default.json            P5 default stack, uniform 401-point scan: T(λ), R(λ), n(z) + |E| at
 *                              nine wavelengths (every 50 nm)
 *
 * Usage:
 *   node scripts/generate-golden.mjs          build the CLI, (re)write the files
 *   node scripts/generate-golden.mjs --check  build the CLI, compare with the committed files
 *                                             (relative tolerance 1e-9), exit 1 on any difference
 *
 * Wall-clock times are removed so the files are deterministic.
 */
import { execFileSync } from "node:child_process";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const bin = path.join(root, "bin", "ams.mjs");
const goldenDir = path.join(root, "golden");
const check = process.argv.includes("--check");
const TOL = 1e-9;

execFileSync("pnpm", ["run", "build"], { cwd: root, stdio: ["ignore", "ignore", "inherit"] });

function ams(args) {
  const out = execFileSync(process.execPath, [bin, ...args], {
    encoding: "utf8",
    maxBuffer: 256 * 1024 * 1024,
  });
  return JSON.parse(out);
}

const WALL_KEYS = new Set(["wallTimeMs", "referenceWallTimeMs", "speedup"]);
function scalarsWithoutTiming(scalars) {
  return Object.fromEntries(Object.entries(scalars).filter(([k]) => !WALL_KEYS.has(k)));
}

const files = {};

for (const profile of ["A", "B", "C", "D"]) {
  const out = ams([
    "solve",
    "P3",
    "--variant",
    "coarse",
    "--no-compare",
    "--params",
    JSON.stringify({ profile }),
  ]);
  const series = (name) => out.result.series.find((s) => s.name === name);
  files[`p3-${profile}-coarse.json`] = {
    schema: "ams-golden/1",
    generatedBy: `ams solve P3 --variant coarse --no-compare --params '{"profile":"${profile}"}'`,
    problem: "P3",
    variant: "coarse",
    params: out.spec.params,
    scalars: scalarsWithoutTiming(out.result.scalars),
    series: {
      "u(x,T)": { x: series("u(x,T)").x, y: series("u(x,T)").y },
      "k(x)": { x: series("k(x)").x, y: series("k(x)").y },
    },
  };
}

{
  const out = ams(["solve", "P5", "--variant", "uniform"]);
  const series = (name) => out.result.series.find((s) => s.name === name);
  const field = out.result.fields[0];
  const [nl, nz] = field.shape;
  const lambda = series("T(λ)").x;
  const pick = [];
  for (let i = 0; i < nl; i++) if (Math.round(lambda[i] - 400) % 50 === 0) pick.push(i);
  files["p5-default.json"] = {
    schema: "ams-golden/1",
    generatedBy: "ams solve P5 --variant uniform",
    problem: "P5",
    variant: "uniform",
    params: out.spec.params,
    scalars: scalarsWithoutTiming(out.result.scalars),
    series: {
      "T(λ)": { x: lambda, y: series("T(λ)").y },
      "R(λ)": { x: lambda, y: series("R(λ)").y },
      "n(z)": { x: series("n(z)").x, y: series("n(z)").y },
      "z grid": { x: series("z grid").y },
    },
    fieldAbsE: {
      description:
        "|E(z,λ)| (TE, incident amplitude 1) at selected wavelengths; rows = lambdaNm, columns = z grid",
      lambdaNm: pick.map((i) => lambda[i]),
      shape: [pick.length, nz],
      data: pick.flatMap((i) => field.data.slice(i * nz, (i + 1) * nz)),
    },
    recommendations: out.result.meta.recommendations,
  };
}

function differs(a, b, where, errors) {
  if (typeof a === "number" && typeof b === "number") {
    const denom = Math.max(Math.abs(a), Math.abs(b), 1e-300);
    if (Math.abs(a - b) / denom > TOL && Math.abs(a - b) > 1e-14) {
      errors.push(`${where}: ${a} vs ${b}`);
    }
    return;
  }
  if (Array.isArray(a) && Array.isArray(b)) {
    if (a.length !== b.length) errors.push(`${where}: length ${a.length} vs ${b.length}`);
    else for (let i = 0; i < a.length; i++) differs(a[i], b[i], `${where}[${i}]`, errors);
    return;
  }
  if (a && b && typeof a === "object" && typeof b === "object") {
    const keys = new Set([...Object.keys(a), ...Object.keys(b)]);
    for (const k of keys) differs(a[k], b[k], `${where}.${k}`, errors);
    return;
  }
  if (a !== b) errors.push(`${where}: ${JSON.stringify(a)} vs ${JSON.stringify(b)}`);
}

if (check) {
  const errors = [];
  for (const [name, fresh] of Object.entries(files)) {
    let committed;
    try {
      committed = JSON.parse(readFileSync(path.join(goldenDir, name), "utf8"));
    } catch (e) {
      errors.push(`${name}: cannot read committed file (${e.message})`);
      continue;
    }
    differs(JSON.parse(JSON.stringify(fresh)), committed, name, errors);
  }
  if (errors.length > 0) {
    process.stderr.write(`${errors.slice(0, 20).join("\n")}\n`);
    process.stderr.write(`golden files are stale (${errors.length} differences)\n`);
    process.exit(1);
  }
  process.stdout.write(`golden files up to date (${Object.keys(files).length})\n`);
} else {
  mkdirSync(goldenDir, { recursive: true });
  for (const [name, content] of Object.entries(files)) {
    const text = `${JSON.stringify(content)}\n`;
    if (text.length > 200 * 1024) throw new Error(`${name} exceeds 200 KB`);
    writeFileSync(path.join(goldenDir, name), text);
    process.stdout.write(`wrote golden/${name} (${(text.length / 1024).toFixed(1)} KB)\n`);
  }
}
