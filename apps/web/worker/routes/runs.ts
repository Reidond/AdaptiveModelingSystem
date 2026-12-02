/**
 * /api/runs — create and observe runs of the closed adaptive loop.
 *
 *   POST   /api/runs                 spec + options → 202 { id }
 *   GET    /api/runs                 recent runs
 *   GET    /api/runs/:id             status, strategy, current iteration, E
 *   GET    /api/runs/:id/iterations  adaptation-history rows (thesis screens Д1–Д5)
 *   GET    /api/runs/:id/events      stored progress events (`?since=<seq>`), HTTP alternative to /ws
 *   GET    /api/runs/:id/result      Z summary + R2 links
 *   GET    /api/runs/:id/blobs/:name large payloads kept in R2
 *   POST   /api/runs/:id/cancel
 *   POST   /api/runs/:id/subtasks    browser runs: a subtask result from the client's Web Worker pool
 *   GET    /api/runs/:id/ws          WebSocket progress events
 */
import { ComplexityEstimatorImpl, ProblemAnalyzerImpl, validateProblemSpec } from "@ams/core";
import { Hono } from "hono";
import { z } from "zod";
import type { BrowserTaskResult, RunOptions } from "../../shared/api.ts";
import { createRegistry } from "../../shared/registry.ts";
import { type Ctx, clientIp, errorResponse, hashIp, readBody } from "../lib/http.ts";
import { checkSpecLimits, LIMITS } from "../lib/limits.ts";
import { boundedInt } from "../lib/query.ts";
import { rateLimit } from "../lib/ratelimit.ts";
import { resourcesFor } from "../lib/resources.ts";
import { withRetry } from "../lib/retry.ts";
import type { RunCoordinator, RunInit } from "../run-coordinator.ts";
import { createRun, getRun, listIterations, listRuns } from "../run-store.ts";

const CreateBody = z.object({
  spec: z.unknown(),
  options: z
    .object({
      execution: z.enum(["edge", "browser"]).default("edge"),
      solver: z.enum(["real", "demo"]).default("real"),
      maxIterations: z
        .number()
        .int()
        .min(1)
        .max(LIMITS.maxIterations)
        .default(LIMITS.defaultIterations),
      weights: z
        .object({
          alpha: z.number().min(0).max(100).optional(),
          beta: z.number().min(0).max(100).optional(),
          gamma: z.number().min(0).max(100).optional(),
        })
        .optional(),
      browserWorkers: z.number().int().min(1).max(LIMITS.maxBrowserWorkers).optional(),
    })
    .prefault({}),
  title: z.string().max(200).optional(),
  /** Development-only knobs (honoured only when the Worker runs under `cf dev`). */
  debug: z
    .object({
      iterationDelayMs: z.number().int().min(0).max(30_000).optional(),
      browserTimeoutMs: z.number().int().min(100).max(120_000).optional(),
      /** Simulated D1 outage on the terminal write: fail it this many times (then recover). */
      failFinalizeTimes: z.number().int().min(0).max(5).optional(),
      /** Re-run the run creation once, as `withRetry` does after a lost response (must be harmless). */
      repeatCreate: z.boolean().optional(),
    })
    .optional(),
});

const ResultBody = z.object({
  ticket: z.string().min(1).max(64),
  ok: z.boolean(),
  result: z.unknown().optional(),
  wallMs: z.number().min(0).max(3_600_000).optional(),
  resource: z.string().max(32).optional(),
  error: z.string().max(500).optional(),
});

/** The coordinator DO of a run, typed (the namespace is generated without the class). */
function coordinator(env: Env, id: string) {
  const ns = env.RUNS as unknown as DurableObjectNamespace<RunCoordinator>;
  return ns.getByName(id);
}

const ID = /^[0-9a-f-]{36}$/;

async function loadRun(c: Ctx) {
  const id = c.req.param("id") ?? "";
  if (!ID.test(id)) return { error: errorResponse(c, 404, "not_found", `No run ${id}`) } as const;
  const row = await withRetry(() => getRun(c.env.DB, id));
  if (!row) return { error: errorResponse(c, 404, "not_found", `No run ${id}`) } as const;
  return { id, row } as const;
}

const parse = <T>(s: string | null): T | null => (s ? (JSON.parse(s) as T) : null);

function links(id: string) {
  return {
    self: `/api/runs/${id}`,
    iterations: `/api/runs/${id}/iterations`,
    events: `/api/runs/${id}/events`,
    result: `/api/runs/${id}/result`,
    cancel: `/api/runs/${id}/cancel`,
    ws: `/api/runs/${id}/ws`,
  };
}

export const runs = new Hono<{ Bindings: Env }>()
  .post("/", rateLimit("heavy"), async (c) => {
    const body = await readBody(c, CreateBody);
    if (!body.ok) return body.response;
    const checked = validateProblemSpec(body.value.spec);
    if (!checked.valid) {
      return errorResponse(
        c,
        400,
        "validation_error",
        `${checked.issues.length} validation issue(s)`,
        checked.issues,
      );
    }
    const spec = checked.spec;
    const options: RunOptions = body.value.options;
    const limits = checkSpecLimits(spec);
    if (limits.length) {
      return errorResponse(
        c,
        422,
        "limit_exceeded",
        "Problem exceeds the public size limits",
        limits,
      );
    }
    const resources = resourcesFor(options.execution, options.browserWorkers);
    const analysis = new ProblemAnalyzerImpl(resources).analyze(spec);
    const estimator = new ComplexityEstimatorImpl();
    const complexity = estimator.estimate(analysis.features);
    const tier = estimator.tier(complexity);
    // Refuse what no registered solver can execute (P6 is a scaling study, not a solver).
    const registry = createRegistry(options.solver);
    const executable = (["FDM", "AdaptiveFDM", "FEM", "AdaptiveFEM", "FDTD", "TMM"] as const).some(
      (m) => registry.has(m, spec.problem),
    );
    if (!executable) {
      return errorResponse(
        c,
        422,
        "not_executable",
        `${spec.problem} has no executable ${options.solver} solver; use options.solver "demo" (simulated) or GET /api/experiments/scaling`,
      );
    }
    const id = crypto.randomUUID();
    const taskId = crypto.randomUUID();
    const ipHash = await hashIp(clientIp(c));
    const newRun = {
      id,
      taskId,
      spec,
      options,
      ...(body.value.title ? { title: body.value.title } : {}),
      ipHash,
      features: analysis.features,
      complexity,
      tier,
    };
    // `createRun` is atomic and idempotent, so retrying it after a transient D1 error (or a lost
    // response) can neither fail on a duplicate key nor leave an orphan task.
    const reserved = await withRetry(async () => {
      const first = await createRun(c.env.DB, newRun);
      // Development only: run the creation a second time, as a retry after a lost response would.
      if (first.ok && c.env.MODE === "development" && body.value.debug?.repeatCreate) {
        return createRun(c.env.DB, newRun);
      }
      return first;
    });
    if (!reserved.ok) {
      return errorResponse(
        c,
        429,
        "too_many_runs",
        reserved.reason === "client"
          ? `At most ${LIMITS.activeRunsPerClient} runs per client may be active at once`
          : `The service is at its limit of ${LIMITS.activeRunsGlobal} concurrent runs; retry shortly`,
        undefined,
        { "Retry-After": "15" },
      );
    }
    const init: RunInit = {
      runId: id,
      taskId,
      spec,
      options,
      ...(c.env.MODE === "development" && body.value.debug ? { debug: body.value.debug } : {}),
    };
    try {
      await withRetry(() => coordinator(c.env, id).start(init));
    } catch (e) {
      const message = e instanceof Error ? e.message : String(e);
      await c.env.DB.prepare(
        "UPDATE runs SET status='failed', outcome='failed', error=?1, finished_at=?2 WHERE id=?3",
      )
        .bind(`coordinator unavailable: ${message}`, Date.now(), id)
        .run();
      return errorResponse(
        c,
        503,
        "coordinator_unavailable",
        "The run coordinator is unavailable; retry",
      );
    }
    return c.json(
      {
        id,
        status: "queued",
        problem: spec.problem,
        complexity,
        tier,
        options,
        links: links(id),
      },
      202,
      { Location: `/api/runs/${id}` },
    );
  })
  .get("/", async (c) => {
    const limit = boundedInt(c.req.query("limit"), 25, 1, LIMITS.pageSize);
    const before = c.req.query("before") ? Number(c.req.query("before")) : undefined;
    const status = c.req.query("status");
    const items = await withRetry(() =>
      listRuns(c.env.DB, {
        limit,
        ...(before !== undefined && Number.isFinite(before) ? { before } : {}),
        ...(status ? { status } : {}),
      }),
    );
    return c.json({ runs: items, next: items.length === limit ? items.at(-1)?.createdAt : null });
  })
  .get("/:id", async (c) => {
    const found = await loadRun(c);
    if ("error" in found) return found.error;
    const { id, row } = found;
    const summary = parse<Record<string, unknown>>(row.summary);
    return c.json({
      id,
      taskId: row.task_id,
      problem: row.problem,
      title: row.title,
      status: row.status,
      outcome: row.outcome,
      execution: row.execution,
      solver: row.solver,
      simulated: row.simulated === 1,
      options: parse(row.options),
      currentIteration: row.current_iteration,
      maxIterations: row.max_iterations,
      error: row.error,
      createdAt: row.created_at,
      startedAt: row.started_at,
      finishedAt: row.finished_at,
      task: {
        spec: parse(row.spec),
        features: parse(row.features),
        complexity: row.complexity,
        tier: row.tier,
      },
      /** Strategy S of the latest iteration (and the dashboard cards once the run has finished). */
      strategy: (summary?.strategy as unknown) ?? null,
      /** Efficiency vector E of the latest iteration, once the run has finished. */
      efficiency: parse(row.efficiency),
      summary,
      links: links(id),
    });
  })
  .get("/:id/iterations", async (c) => {
    const found = await loadRun(c);
    if ("error" in found) return found.error;
    const rows = await withRetry(() => listIterations(c.env.DB, found.id));
    return c.json({ runId: found.id, status: found.row.status, iterations: rows });
  })
  .get("/:id/events", async (c) => {
    const found = await loadRun(c);
    if ("error" in found) return found.error;
    const since = boundedInt(c.req.query("since"), 0, 0, Number.MAX_SAFE_INTEGER);
    const limit = boundedInt(c.req.query("limit"), 1000, 1, 4000);
    const events = await withRetry(() => coordinator(c.env, found.id).events(since, limit));
    return c.json({ runId: found.id, status: found.row.status, events });
  })
  .get("/:id/result", async (c) => {
    const found = await loadRun(c);
    if ("error" in found) return found.error;
    const { id, row } = found;
    if (row.status !== "succeeded" && row.status !== "failed" && row.status !== "cancelled") {
      return errorResponse(
        c,
        409,
        "run_not_finished",
        `Run is ${row.status}; the result is not available yet`,
      );
    }
    const summary = parse<{ blobs?: Record<string, number> }>(row.summary);
    return c.json({
      id,
      problem: row.problem,
      status: row.status,
      outcome: row.outcome,
      error: row.error,
      simulated: row.simulated === 1,
      solver: row.solver,
      /** Z: scalar summary of the final iteration (wall time = Σ subtask times). */
      result: parse(row.result),
      efficiency: parse(row.efficiency),
      summary,
      /** Large payloads stay in R2 (`runs/{id}/…`). */
      blobs: Object.entries(summary?.blobs ?? {}).map(([name, bytes]) => ({
        name,
        bytes,
        key: `runs/${id}/${name}`,
        url: `/api/runs/${id}/blobs/${name}`,
      })),
    });
  })
  .get("/:id/blobs/:name", async (c) => {
    const found = await loadRun(c);
    if ("error" in found) return found.error;
    const name = c.req.param("name");
    if (!/^[a-z0-9._-]{1,64}$/i.test(name))
      return errorResponse(c, 404, "not_found", "No such blob");
    const obj = await withRetry(() => c.env.BLOBS.get(`runs/${found.id}/${name}`));
    if (!obj) return errorResponse(c, 404, "not_found", "No such blob");
    return new Response(obj.body, {
      headers: {
        "content-type": obj.httpMetadata?.contentType ?? "application/octet-stream",
        "cache-control": "public, max-age=31536000, immutable",
      },
    });
  })
  .post("/:id/cancel", async (c) => {
    const found = await loadRun(c);
    if ("error" in found) return found.error;
    const { id, row } = found;
    if (row.status === "succeeded" || row.status === "failed" || row.status === "cancelled") {
      return c.json({ id, status: row.status, cancelled: false });
    }
    const res = await withRetry(() => coordinator(c.env, id).cancel());
    // The loop stops before its next dispatch; `status` is `cancelled` once it has.
    return c.json({ id, status: res.status, cancelRequested: true }, 202);
  })
  .post("/:id/subtasks", async (c) => {
    const found = await loadRun(c);
    if ("error" in found) return found.error;
    if (found.row.execution !== "browser") {
      return errorResponse(c, 409, "not_a_browser_run", "Only browser runs accept subtask results");
    }
    // Results carry fields/series: their own, larger bound than ordinary JSON requests.
    const body = await readBody(c, ResultBody, { maxBytes: LIMITS.subtaskResultBytes });
    if (!body.ok) return body.response;
    const res = await withRetry(() =>
      coordinator(c.env, found.id).submitResult(body.value as BrowserTaskResult),
    );
    if (!res.accepted)
      return errorResponse(c, 410, "ticket_expired", res.reason ?? "ticket expired");
    return c.json({ accepted: true });
  })
  .get("/:id/ws", async (c) => {
    if (c.req.header("Upgrade")?.toLowerCase() !== "websocket") {
      return errorResponse(c, 426, "upgrade_required", "Expected a WebSocket upgrade request");
    }
    const found = await loadRun(c);
    if ("error" in found) return found.error;
    return coordinator(c.env, found.id).fetch(c.req.raw);
  })
  .post("/:id/debug/evict", async (c) => {
    // Development only (`cf dev`): simulates the eviction of the coordinator's isolate.
    if (c.env.MODE !== "development") return errorResponse(c, 404, "not_found", "No such route");
    const found = await loadRun(c);
    if ("error" in found) return found.error;
    try {
      await coordinator(c.env, found.id).debugEvict();
    } catch {
      /* the object resets itself, the RPC fails — that is the point */
    }
    return c.json({ evicted: true });
  });
