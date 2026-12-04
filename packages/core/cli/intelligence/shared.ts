/** Shared helpers of the intelligence CLI commands: flags, spec loading, JSON output. */
import { readFileSync } from "node:fs";
import {
  type ComplexityConfig,
  type ComplexityConfigInput,
  defaultResources,
  fixtureSpec,
  type ProblemSpec,
  type Resource,
  resolveComplexityConfig,
  type SolverMode,
  validateProblemSpec,
} from "../../src/index.ts";

export class CliError extends Error {
  constructor(
    readonly code: string,
    message: string,
    /** Exit code: 1 = input read but invalid, 2 = usage / IO error. */
    readonly exit: 1 | 2 = 2,
    readonly details?: unknown,
  ) {
    super(message);
  }
}

/** Round to `digits` decimals (JSON-friendly numbers). */
export function round(x: number, digits = 6): number {
  const f = 10 ** digits;
  return Math.round(x * f) / f;
}

export function print(value: unknown): void {
  process.stdout.write(`${JSON.stringify(value, null, 2)}\n`);
}

export interface Parsed {
  positional: string[];
  flags: Map<string, string>;
}

const BOOLEAN_FLAGS = new Set([
  "allow-simulated",
  "no-probe",
  "kb",
  "rebalance",
  "correct",
  "help",
  "no-warm-start",
  "per-task",
  "summary",
]);

/** `--key value`, `--key=value` and boolean `--flag`. */
export function parseArgs(args: readonly string[]): Parsed {
  const positional: string[] = [];
  const flags = new Map<string, string>();
  for (let i = 0; i < args.length; i++) {
    const a = args[i] as string;
    if (a === "-") {
      positional.push(a);
    } else if (a.startsWith("--")) {
      const eq = a.indexOf("=");
      if (eq > 0) flags.set(a.slice(2, eq), a.slice(eq + 1));
      else {
        const key = a.slice(2);
        if (BOOLEAN_FLAGS.has(key)) flags.set(key, "true");
        else {
          const next = args[i + 1];
          if (next === undefined) throw new CliError("usage", `flag --${key} needs a value`);
          flags.set(key, next);
          i++;
        }
      }
    } else positional.push(a);
  }
  return { positional, flags };
}

export function numberFlag(p: Parsed, name: string): number | undefined {
  const v = p.flags.get(name);
  if (v === undefined) return undefined;
  const n = Number(v);
  if (!Number.isFinite(n)) throw new CliError("usage", `--${name} must be a number, got "${v}"`);
  return n;
}

export function listFlag(p: Parsed, name: string): string[] | undefined {
  const v = p.flags.get(name);
  return v === undefined
    ? undefined
    : v
        .split(",")
        .map((s) => s.trim())
        .filter(Boolean);
}

export function numberListFlag(p: Parsed, name: string): number[] | undefined {
  return listFlag(p, name)?.map((s) => {
    const n = Number(s);
    if (!Number.isFinite(n))
      throw new CliError("usage", `--${name} must be a comma-separated list of numbers`);
    return n;
  });
}

export function readText(path: string): string {
  try {
    return readFileSync(path === "-" ? 0 : path, "utf8");
  } catch (e) {
    throw new CliError(
      "io_error",
      `cannot read ${path === "-" ? "stdin" : path}: ${(e as Error).message}`,
    );
  }
}

export function readJson(path: string): unknown {
  try {
    return JSON.parse(readText(path));
  } catch (e) {
    if (e instanceof CliError) throw e;
    throw new CliError("invalid_json", (e as Error).message, 1);
  }
}

/** Load a ProblemSpec from `--fixture <name>` or the first positional (file, `-`, or `fixture:<name>`). */
export function loadSpec(p: Parsed): { spec: ProblemSpec; fixture?: string; raw: unknown } {
  const fixtureFlag = p.flags.get("fixture");
  const arg = p.positional[0];
  const fixture =
    fixtureFlag ?? (arg?.startsWith("fixture:") ? arg.slice("fixture:".length) : undefined);
  if (fixture !== undefined) {
    try {
      const spec = fixtureSpec(fixture);
      return { spec, fixture, raw: spec };
    } catch (e) {
      throw new CliError("unknown_fixture", (e as Error).message);
    }
  }
  if (!arg) throw new CliError("usage", "expected a spec file (or `-`, or --fixture <name>)");
  const raw = readJson(arg);
  const result = validateProblemSpec(raw);
  if (!result.valid) {
    throw new CliError(
      "validation_error",
      `${result.issues.length} validation issue(s)`,
      1,
      result.issues,
    );
  }
  return { spec: result.spec, raw };
}

/** Resource inventory from `--cores n`, `--unavailable id,id` and `--allow-simulated`. */
export function loadResources(p: Parsed): { resources: Resource[]; allowSimulated: boolean } {
  const cores = numberFlag(p, "cores");
  const base = defaultResources(cores === undefined ? {} : { cores });
  const off = new Set(listFlag(p, "unavailable") ?? []);
  for (const id of off) {
    if (!base.some((r) => r.id === id))
      throw new CliError(
        "usage",
        `--unavailable: unknown resource "${id}" (use ${base.map((r) => r.id).join(", ")})`,
      );
  }
  return {
    resources: base.map((r) => (off.has(r.id) ? { ...r, available: false } : r)),
    allowSimulated: p.flags.has("allow-simulated"),
  };
}

/** Complexity configuration overrides: `--thresholds C1,C2`, `--c-weights N,G,H,nu,R`. */
export function loadComplexityConfig(p: Parsed): ComplexityConfig {
  const input: ComplexityConfigInput = {};
  const th = numberListFlag(p, "thresholds");
  if (th) {
    if (th.length !== 2) throw new CliError("usage", "--thresholds expects C1,C2");
    input.thresholds = { C1: th[0] as number, C2: th[1] as number };
  }
  const w = numberListFlag(p, "c-weights");
  if (w) {
    if (w.length !== 5) throw new CliError("usage", "--c-weights expects N,G,H,nu,R");
    input.weights = { N: w[0], G: w[1], H: w[2], nu: w[3], R: w[4] };
  }
  try {
    return resolveComplexityConfig(input);
  } catch (e) {
    throw new CliError("usage", (e as Error).message);
  }
}

/** Objective weights `--weights alpha,beta,gamma`. */
export function loadObjectives(
  p: Parsed,
): { alpha?: number; beta?: number; gamma?: number } | undefined {
  const w = numberListFlag(p, "weights");
  if (!w) return undefined;
  if (w.length !== 3 || w.some((x) => x < 0) || w.every((x) => x === 0)) {
    throw new CliError(
      "usage",
      "--weights expects alpha,beta,gamma (non-negative, at least one positive)",
    );
  }
  return { alpha: w[0], beta: w[1], gamma: w[2] };
}

/** `--solver real|demo`: the numerical solvers or the synthetic stand-ins. */
export function solverMode(p: Parsed, fallback: SolverMode = "real"): SolverMode {
  const v = p.flags.get("solver");
  if (v === undefined) return fallback;
  if (v !== "real" && v !== "demo")
    throw new CliError(
      "usage",
      "--solver must be `real` (numerical solvers) or `demo` (synthetic)",
    );
  return v;
}
