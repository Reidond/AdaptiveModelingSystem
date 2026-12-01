/**
 * `ams solve <P1|P2|P3|P4|P5> [--params <json|@file>] [--variant <reference|uniform|coarse|adaptive>]
 *            [--tolerance <ε>] [--tau <Δt>] [--timeout-ms <ms>] [--no-compare] [--summary]`
 *
 * `--tau` overrides the time step of P1–P3 (`MethodParams.tau`; P3: the implicit step, or the upper
 * bound of the CFL-limited explicit step).
 *
 * Prints `{ problem, variant, spec, result }` where `result` is a `ModelResult` (scalars, series,
 * fields, wall time, meta). `--summary` drops series/field arrays (keeps their names and sizes).
 */
import {
  type ModelResult,
  ModelResultSchema,
  PROBLEM_VARIANTS,
  SOLVABLE_PROBLEMS,
  SolveAbortedError,
  SolverInputError,
  solveProblem,
  VARIANTS,
  type Variant,
  validateProblemSpec,
} from "../../src/index.ts";
import {
  checkKnownFlags,
  FlagError,
  invalidInput,
  parseArgs,
  print,
  readJsonArg,
  usageError,
} from "./shared.ts";

const VALUE_FLAGS = ["params", "variant", "tolerance", "tau", "timeout-ms"] as const;
const KNOWN_FLAGS = [...VALUE_FLAGS, "summary", "no-compare"] as const;

/** Replaces bulky arrays by their descriptors. */
export function summarizeResult(result: ModelResult): unknown {
  return {
    ...result,
    series: result.series.map((s) => ({ name: s.name, points: s.x.length, unit: s.unit })),
    fields: result.fields.map((f) => ({ name: f.name, shape: f.shape })),
  };
}

export async function runSolve(argv: string[]): Promise<number> {
  let args: ReturnType<typeof parseArgs>;
  try {
    args = parseArgs(argv, VALUE_FLAGS);
    checkKnownFlags(args, KNOWN_FLAGS);
  } catch (e) {
    if (e instanceof FlagError) return usageError("usage", e.message);
    throw e;
  }
  const id = args.positional[0];
  if (!id || args.positional.length > 1) {
    return usageError(
      "usage",
      "usage: ams solve <P1|P2|P3|P4|P5> [--params <json|@file>] [--variant <variant>] [--summary]",
    );
  }

  // params
  let params: unknown = {};
  const rawParams = args.flags.get("params");
  if (typeof rawParams === "string") {
    try {
      params = readJsonArg(rawParams);
    } catch (e) {
      if (rawParams.startsWith("@") && (e as NodeJS.ErrnoException).code) {
        return usageError("io_error", `cannot read ${rawParams.slice(1)}: ${(e as Error).message}`);
      }
      return invalidInput("invalid_json", `--params is not valid JSON: ${(e as Error).message}`);
    }
    if (typeof params !== "object" || params === null || Array.isArray(params)) {
      return invalidInput("invalid_params", "--params must be a JSON object");
    }
  }

  // spec
  const tolerance = args.flags.get("tolerance");
  const candidate: Record<string, unknown> = { problem: id, params };
  if (typeof tolerance === "string") candidate.tolerance = Number(tolerance);
  const validated = validateProblemSpec(candidate);
  if (!validated.valid) {
    return invalidInput(
      "validation_error",
      `${validated.issues.length} validation issue(s)`,
      validated.issues,
    );
  }
  const spec = validated.spec;
  if (!(SOLVABLE_PROBLEMS as readonly string[]).includes(spec.problem)) {
    return invalidInput(
      "unsupported_problem",
      `problem ${spec.problem} is not solvable by 'ams solve' (P1–P5)`,
    );
  }

  // variant
  const rawVariant = args.flags.get("variant");
  let variant: Variant | undefined;
  if (typeof rawVariant === "string") {
    if (!(VARIANTS as readonly string[]).includes(rawVariant)) {
      return invalidInput("validation_error", "1 validation issue(s)", [
        {
          path: "variant",
          code: "invalid_value",
          message: `variant must be one of ${VARIANTS.join(", ")}`,
        },
      ]);
    }
    variant = rawVariant as Variant;
    const allowed = PROBLEM_VARIANTS[spec.problem as keyof typeof PROBLEM_VARIANTS];
    if (!allowed.includes(variant)) {
      return invalidInput("validation_error", "1 validation issue(s)", [
        {
          path: "variant",
          code: "invalid_value",
          message: `variant '${variant}' is not defined for ${spec.problem} (use ${allowed.join("|")})`,
        },
      ]);
    }
  }

  // time-step override
  const rawTau = args.flags.get("tau");
  let tau: number | undefined;
  if (typeof rawTau === "string") {
    tau = Number(rawTau);
    if (!(Number.isFinite(tau) && tau > 0))
      return usageError("usage", "--tau must be a positive number");
    if (!["P1", "P2", "P3"].includes(spec.problem)) {
      return invalidInput("unsupported_option", `--tau is not defined for ${spec.problem} (P1–P3)`);
    }
  }

  // run
  const started = performance.now();
  const controller = new AbortController();
  const timeoutMs = args.flags.get("timeout-ms");
  const budget = typeof timeoutMs === "string" ? Number(timeoutMs) : undefined;
  if (budget !== undefined && !(budget >= 0)) {
    return usageError("usage", "--timeout-ms must be a non-negative number");
  }
  try {
    const out = await solveProblem(
      spec,
      {
        ...(variant ? { variant } : {}),
        compare: args.flags.get("no-compare") !== true,
        ...(tau === undefined ? {} : { overrides: { tau } }),
      },
      {
        now: () => performance.now(),
        signal: controller.signal,
        onProgress: () => {
          if (budget !== undefined && performance.now() - started > budget) controller.abort();
        },
      },
    );
    const checked = ModelResultSchema.safeParse(out.result);
    if (!checked.success) {
      process.stderr.write(
        `${JSON.stringify({ error: { code: "internal_error", message: `solver produced an invalid ModelResult: ${checked.error.issues[0]?.message} at ${checked.error.issues[0]?.path.join(".")}` } })}\n`,
      );
      return 70;
    }
    print({
      problem: out.problem,
      variant: out.variant,
      spec,
      result: args.flags.get("summary") === true ? summarizeResult(checked.data) : checked.data,
    });
    return 0;
  } catch (e) {
    if (e instanceof SolveAbortedError) {
      process.stderr.write(
        `${JSON.stringify({ error: { code: "aborted", message: `time budget of ${budget} ms exceeded` } })}\n`,
      );
      return 3;
    }
    if (e instanceof SolverInputError) return invalidInput(e.code, e.message);
    throw e;
  }
}
