/** /api/kb — knowledge base browsing and neighbour search (SPEC §3.8). */
import {
  ProblemAnalyzerImpl,
  ProblemIdSchema,
  TaskFeaturesSchema,
  validateProblemSpec,
} from "@ams/core";
import { Hono } from "hono";
import { z } from "zod";
import { D1KnowledgeBase, rowToRecord } from "../kb/d1-kb.ts";
import { errorResponse, readBody } from "../lib/http.ts";
import { checkSpecLimits, LIMITS } from "../lib/limits.ts";
import { boundedInt } from "../lib/query.ts";
import { checkRate, rateLimit } from "../lib/ratelimit.ts";
import { resourcesFor } from "../lib/resources.ts";
import { withRetry } from "../lib/retry.ts";

const NeighboursBody = z
  .object({
    spec: z.unknown().optional(),
    features: TaskFeaturesSchema.optional(),
    problem: ProblemIdSchema.optional(),
    k: z.number().int().min(1).max(LIMITS.neighboursK).default(5),
    /** Resource inventory the features are derived with (x₅ = R): the mode the run would use. */
    execution: z.enum(["edge", "browser"]).default("edge"),
    browserWorkers: z.number().int().min(1).max(LIMITS.maxBrowserWorkers).optional(),
  })
  .refine((b) => b.spec !== undefined || b.features !== undefined, {
    message: "provide `spec` (a ProblemSpec) or `features` (X)",
  });

interface Cursor {
  createdAt: number;
  id: string;
}

/** `<createdAt>:<id>` (the `nextCursor` format), or `null` when malformed. */
function parseCursor(raw: string): Cursor | null {
  const sep = raw.indexOf(":");
  const createdAt = Number(raw.slice(0, sep));
  if (sep < 1 || !Number.isFinite(createdAt)) return null;
  return { createdAt, id: raw.slice(sep + 1) };
}

export const kb = new Hono<{ Bindings: Env }>()
  .get("/", async (c) => {
    const limit = boundedInt(c.req.query("limit"), 25, 1, LIMITS.pageSize);
    const cursor = c.req.query("cursor");
    let before: Cursor | undefined;
    if (cursor) {
      const parsed = parseCursor(cursor);
      if (!parsed) {
        return errorResponse(c, 400, "validation_error", "cursor must be `<createdAt>:<id>`");
      }
      before = parsed;
    }
    // Live probe: only the records stored after the cursor (`createdAt:id` of the newest record the
    // caller knows; `0:` = all). Same response shape; `limit` is clamped like everywhere, and the probe
    // has its own per-client budget (`RL_LIVE`) because open pages poll it.
    const afterRaw = c.req.query("after");
    let after: Cursor | undefined;
    if (afterRaw) {
      const parsed = parseCursor(afterRaw);
      if (!parsed) {
        return errorResponse(c, 400, "validation_error", "after must be `<createdAt>:<id>`");
      }
      const limited = await checkRate(c, "live");
      if (limited) return limited;
      after = parsed;
    }
    const problem = c.req.query("problem");
    const store = new D1KnowledgeBase(c.env.DB);
    const page = await withRetry(() =>
      store.list({
        limit,
        ...(before ? { before } : {}),
        ...(after ? { after } : {}),
        ...(problem ? { problem } : {}),
      }),
    );
    return c.json({
      records: page.records,
      total: page.total,
      nextCursor: page.next ? `${page.next.createdAt}:${page.next.id}` : null,
    });
  })
  .post("/neighbours", rateLimit("compute"), async (c) => {
    const body = await readBody(c, NeighboursBody);
    if (!body.ok) return body.response;
    let features = body.value.features;
    let problem = body.value.problem;
    if (body.value.spec !== undefined) {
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
      const limits = checkSpecLimits(checked.spec);
      if (limits.length) {
        return errorResponse(
          c,
          422,
          "limit_exceeded",
          "Problem exceeds the public size limits",
          limits,
        );
      }
      features = new ProblemAnalyzerImpl(
        resourcesFor(body.value.execution, body.value.browserWorkers),
      ).analyze(checked.spec).features;
      problem ??= checked.spec.problem;
    }
    if (!features) return errorResponse(c, 400, "validation_error", "no features");
    const store = new D1KnowledgeBase(c.env.DB);
    const found = await withRetry(() =>
      store.query(features, body.value.k, problem ? { problem } : {}),
    );
    return c.json({
      query: { problem: problem ?? null, features },
      count: found.length,
      neighbours: found.map((n) => ({ distance: n.distance, record: n.record })),
      metric:
        "euclidean on the normalized feature vector (Ñ, G̃, H̃, ν̃, R̃, coupling, dimension/3, multiphysics)",
    });
  })
  .get("/:id", async (c) => {
    const id = c.req.param("id");
    const row = await withRetry(() =>
      c.env.DB.prepare(
        "SELECT id, problem, features, feature_vector, complexity, strategy, result, efficiency, created_at, run_id FROM kb_records WHERE id = ?1",
      )
        .bind(id)
        .first<Parameters<typeof rowToRecord>[0]>(),
    );
    if (!row) return errorResponse(c, 404, "not_found", `No KB record ${id}`);
    return c.json({
      record: rowToRecord(row),
      runId: row.run_id,
      vector: JSON.parse(row.feature_vector),
    });
  });
