/**
 * `ams subtask <request.json|spec.json|-> [--subtask <json>] [--method M] [--params <json>]
 *               [--iteration n] [--attempt n] [--timeout-ms n]`
 *
 * Executes ONE subtask with the real solver and prints the full `ModelResult` JSON. This is the
 * contract a platform mirrors over HTTP: the request is
 *
 *     { spec, method, params, subtask, iteration?, attempt? }
 *
 * and the response is `solver.solve(spec, params, { subtask, iteration, attempt })` of the real
 * registry. The first argument is either such a request (an object with `spec`) or a bare
 * ProblemSpec; the flags override request fields. `subtask` needs only `id` and `subdomain`
 * (`method`, `params`, `cost` default from `--method`, `--params`); `params` defaults to the
 * subtask's own params, `epsilon` to the spec's tolerance. Without a subtask the whole problem is
 * solved as one task (`meta.subtask: null`; the M2a scalars plus `scalars.error`). With
 * `--timeout-ms` the run is cancelled through `ctx.signal` from the progress checkpoints of the
 * solver (exit code 3, like `ams solve`).
 */
import {
  createRealRegistry,
  type MethodId,
  MethodIdSchema,
  type MethodParams,
  MethodParamsSchema,
  ModelResultSchema,
  PPOPolicyController,
  type ProblemSpec,
  SolveAbortedError,
  SolverInputError,
  type Subtask,
  SubtaskSchema,
  type SubtaskSolveContext,
  validateProblemSpec,
  WorkBudgetError,
} from "../../src/index.ts";
import { resolveModel } from "../ml/models.ts";
import { CliError, numberFlag, type Parsed, parseArgs, print, readJson } from "./shared.ts";

const LENIENT_SUBTASK = SubtaskSchema.partial({ method: true, params: true, cost: true });

function jsonFlag(p: Parsed, name: string): unknown {
  const v = p.flags.get(name);
  if (v === undefined) return undefined;
  if (v.trim().startsWith("{")) {
    try {
      return JSON.parse(v);
    } catch (e) {
      throw new CliError("invalid_json", `--${name} is not valid JSON: ${(e as Error).message}`, 1);
    }
  }
  return readJson(v);
}

function isObject(x: unknown): x is Record<string, unknown> {
  return typeof x === "object" && x !== null && !Array.isArray(x);
}

function defaultMethod(spec: ProblemSpec): MethodId {
  return spec.problem === "P5" ? "TMM" : spec.problem === "P4" ? "FDTD" : "FDM";
}

export async function subtask(args: string[]): Promise<number> {
  const p = parseArgs(args);
  const arg = p.positional[0];
  if (!arg) {
    throw new CliError(
      "usage",
      "usage: ams subtask <request.json|spec.json|-> [--subtask <json>] [--method M] [--params <json>] [--timeout-ms n]",
    );
  }
  const input = readJson(arg);
  if (!isObject(input)) throw new CliError("invalid_json", "expected a JSON object", 1);
  const isRequest = "spec" in input && !("problem" in input);
  const request: Record<string, unknown> = isRequest ? input : { spec: input };
  const subtaskRaw = p.flags.has("subtask") ? jsonFlag(p, "subtask") : request.subtask;
  const paramsRaw = p.flags.has("params") ? jsonFlag(p, "params") : request.params;
  const methodRaw = p.flags.get("method") ?? request.method;
  const iteration = numberFlag(p, "iteration") ?? (request.iteration as number | undefined);
  const attempt = numberFlag(p, "attempt") ?? (request.attempt as number | undefined);

  const validated = validateProblemSpec(request.spec);
  if (!validated.valid) {
    throw new CliError(
      "validation_error",
      `${validated.issues.length} validation issue(s)`,
      1,
      validated.issues,
    );
  }
  const spec = validated.spec;

  const method =
    methodRaw === undefined ? defaultMethod(spec) : MethodIdSchema.safeParse(methodRaw);
  if (typeof method !== "string" && !method.success) {
    throw new CliError("validation_error", `unknown method ${JSON.stringify(methodRaw)}`, 1);
  }
  const methodId: MethodId = typeof method === "string" ? method : method.data;

  const parsedSubtask =
    subtaskRaw === undefined ? undefined : LENIENT_SUBTASK.safeParse(subtaskRaw);
  if (parsedSubtask && !parsedSubtask.success) {
    throw new CliError(
      "validation_error",
      "invalid subtask",
      1,
      parsedSubtask.error.issues.map((i) => ({
        path: i.path.join("."),
        code: i.code,
        message: i.message,
      })),
    );
  }
  // Θ defaults to the subtask's own (raw) params; epsilon defaults to the spec's tolerance.
  const rawSubtaskParams = isObject(subtaskRaw) ? subtaskRaw.params : undefined;
  const baseParams: unknown = paramsRaw ?? rawSubtaskParams ?? {};
  const parsedParams = MethodParamsSchema.safeParse(
    isObject(baseParams) ? { epsilon: spec.tolerance, ...baseParams } : baseParams,
  );
  if (!parsedParams.success) {
    throw new CliError(
      "validation_error",
      "invalid params",
      1,
      parsedParams.error.issues.map((i) => ({
        path: i.path.join("."),
        code: i.code,
        message: i.message,
      })),
    );
  }
  const params: MethodParams = parsedParams.data;
  const planned = parsedSubtask?.success ? parsedSubtask.data : undefined;
  const subtaskNode: Subtask | undefined = planned && {
    ...planned,
    method: planned.method ?? methodId,
    params: planned.params ?? params,
    cost: planned.cost ?? 0,
    parallelizable: planned.parallelizable ?? true,
  };

  const solver = createRealRegistry().get(methodId, spec.problem);
  if (!solver) {
    throw new CliError(
      "no_executable_solver",
      `${methodId} has no real solver for ${spec.problem}`,
    );
  }
  const budget = numberFlag(p, "timeout-ms");
  if (budget !== undefined && !(budget >= 0))
    throw new CliError("usage", "--timeout-ms must be a non-negative number");
  const maxNodeSteps = numberFlag(p, "max-node-steps");
  if (maxNodeSteps !== undefined && !(maxNodeSteps > 0))
    throw new CliError("usage", "--max-node-steps must be a positive number");
  // `--policy file|bundled`: PPO policy as the P3 adaptive Δx controller (default: the heuristic).
  const policyFlag = p.flags.get("policy");
  const dxController =
    policyFlag === undefined
      ? undefined
      : PPOPolicyController.fromJson(
          resolveModel("rl-policy", policyFlag === "bundled" ? undefined : policyFlag).json,
        );
  const started = performance.now();
  const controller = new AbortController();
  try {
    const ctx: SubtaskSolveContext = {
      ...(subtaskNode ? { subtask: subtaskNode } : {}),
      ...(maxNodeSteps === undefined ? {} : { maxNodeSteps }),
      ...(dxController ? { dxController } : {}),
      ...(iteration === undefined ? {} : { iteration }),
      ...(attempt === undefined ? {} : { attempt }),
      now: () => performance.now(),
      signal: controller.signal,
      onProgress: () => {
        if (budget !== undefined && performance.now() - started > budget) controller.abort();
      },
    };
    const result = await solver.solve(spec, params, ctx);
    const checked = ModelResultSchema.safeParse(result);
    if (!checked.success) {
      throw new Error(
        `solver produced an invalid ModelResult: ${checked.error.issues[0]?.message} at ${checked.error.issues[0]?.path.join(".")}`,
      );
    }
    print(checked.data);
    return 0;
  } catch (e) {
    if (e instanceof SolverInputError) throw new CliError(e.code, e.message, 1);
    if (e instanceof WorkBudgetError) throw new CliError(e.code, e.message, 1);
    if (e instanceof SolveAbortedError) {
      process.stderr.write(
        `${JSON.stringify({ error: { code: "aborted", message: `time budget of ${budget} ms exceeded` } })}\n`,
      );
      return 3;
    }
    throw e;
  }
}
