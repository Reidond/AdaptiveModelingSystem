/** D1 persistence of tasks, runs and iterations (SPEC §7: runs, iterations, metrics, KB). */
import type { IterationRow, ProblemSpec } from "@ams/core";
import type { RunListItem, RunOptions, RunState } from "../shared/api.ts";
import { LIMITS } from "./lib/limits.ts";

export interface RunRow {
  id: string;
  task_id: string;
  status: RunState;
  execution: "edge" | "browser";
  solver: "real" | "demo";
  options: string | null;
  max_iterations: number | null;
  current_iteration: number;
  outcome: string | null;
  summary: string | null;
  result: string | null;
  result_key: string | null;
  efficiency: string | null;
  simulated: number;
  error: string | null;
  started_at: number | null;
  finished_at: number | null;
  created_at: number;
  heartbeat_at: number | null;
  problem: string;
  title: string | null;
  spec: string;
  features: string | null;
  complexity: number | null;
  tier: string | null;
}

const RUN_SELECT = `SELECT r.*, t.problem AS problem, t.title AS title, t.spec AS spec,
  t.features AS features, t.complexity AS complexity, t.tier AS tier
  FROM runs r JOIN tasks t ON t.id = r.task_id`;

export async function getRun(db: D1Database, id: string): Promise<RunRow | null> {
  return db.prepare(`${RUN_SELECT} WHERE r.id = ?1`).bind(id).first<RunRow>();
}

export async function listRuns(
  db: D1Database,
  opts: { limit: number; before?: number; status?: string },
): Promise<RunListItem[]> {
  const cond: string[] = [];
  const args: unknown[] = [];
  if (opts.before !== undefined) {
    cond.push("r.created_at < ?");
    args.push(opts.before);
  }
  if (opts.status) {
    cond.push("r.status = ?");
    args.push(opts.status);
  }
  const where = cond.length ? `WHERE ${cond.join(" AND ")}` : "";
  const { results } = await db
    .prepare(`${RUN_SELECT} ${where} ORDER BY r.created_at DESC, r.id DESC LIMIT ?`)
    .bind(...args, opts.limit)
    .all<RunRow>();
  return results.map(toListItem);
}

export function toListItem(r: RunRow): RunListItem {
  return {
    id: r.id,
    problem: r.problem,
    title: r.title,
    status: r.status,
    outcome: r.outcome,
    execution: r.execution,
    solver: r.solver,
    simulated: r.simulated === 1,
    currentIteration: r.current_iteration,
    maxIterations: r.max_iterations,
    createdAt: r.created_at,
    finishedAt: r.finished_at,
  };
}

export interface NewRun {
  id: string;
  taskId: string;
  spec: ProblemSpec;
  options: RunOptions;
  title?: string;
  ipHash: string;
  features: unknown;
  complexity: number;
  tier: string;
}

/** Capacity check shared by the task and the run insert: global and per-client active runs. */
const ACTIVE_SLOT_FREE = `(SELECT COUNT(*) FROM runs WHERE status IN ('queued','running','iterating')
                AND heartbeat_at > ?15) < ?16
         AND (SELECT COUNT(*) FROM runs WHERE status IN ('queued','running','iterating')
                AND heartbeat_at > ?15 AND ip_hash = ?14) < ?17`;

/**
 * Creates the task and the run row, or returns why the run is refused.
 *
 * Atomic: both rows go in one D1 batch (one transaction), and both inserts carry the same
 * capacity condition, so either both exist or neither does — a refused run leaves no orphan
 * task. Idempotent: the inserts are `OR IGNORE` and an already existing run id counts as success,
 * so `withRetry` re-running this after a lost response (the batch had committed) is harmless.
 * The active-run limits (global, per client) are evaluated inside the `INSERT … SELECT` itself;
 * D1 runs statements one at a time, so check-and-insert cannot interleave with another request.
 */
export async function createRun(
  db: D1Database,
  n: NewRun,
): Promise<{ ok: true } | { ok: false; reason: "global" | "client" }> {
  const now = Date.now();
  const stale = now - LIMITS.staleRunMs;
  // One parameter list shared by both statements (each uses the numbered subset it needs).
  const params = [
    n.taskId, // ?1
    n.title ?? null, // ?2
    n.spec.problem, // ?3
    JSON.stringify(n.spec), // ?4
    JSON.stringify(n.features), // ?5
    n.complexity, // ?6
    n.tier, // ?7
    now, // ?8
    n.id, // ?9
    n.options.execution, // ?10
    n.options.solver, // ?11
    JSON.stringify(n.options), // ?12
    n.options.maxIterations, // ?13
    n.ipHash, // ?14
    stale, // ?15
    LIMITS.activeRunsGlobal, // ?16
    LIMITS.activeRunsPerClient, // ?17
  ];
  const [, inserted] = await db.batch([
    db
      .prepare(
        `INSERT OR IGNORE INTO tasks (id, title, problem, spec, features, complexity, tier, status, created_at, updated_at)
         SELECT ?1, ?2, ?3, ?4, ?5, ?6, ?7, 'queued', ?8, ?8
         WHERE ${ACTIVE_SLOT_FREE}`,
      )
      .bind(...params),
    db
      .prepare(
        `INSERT OR IGNORE INTO runs (id, task_id, status, execution, solver, options, max_iterations, ip_hash,
                                     heartbeat_at, created_at)
         SELECT ?9, ?1, 'queued', ?10, ?11, ?12, ?13, ?14, ?8, ?8
         WHERE ${ACTIVE_SLOT_FREE}`,
      )
      .bind(...params),
  ]);
  if (inserted?.meta.changes === 1) return { ok: true };
  // Not inserted: either an earlier attempt of this very call already committed, or it is refused.
  const existing = await db.prepare("SELECT 1 AS x FROM runs WHERE id = ?1").bind(n.id).first();
  if (existing) return { ok: true };
  const mine = await db
    .prepare(
      `SELECT COUNT(*) AS n FROM runs WHERE status IN ('queued','running','iterating')
         AND heartbeat_at > ?1 AND ip_hash = ?2`,
    )
    .bind(stale, n.ipHash)
    .first<{ n: number }>();
  return { ok: false, reason: (mine?.n ?? 0) >= LIMITS.activeRunsPerClient ? "client" : "global" };
}

export async function touchRun(
  db: D1Database,
  id: string,
  patch: {
    status?: RunState;
    currentIteration?: number;
    startedAt?: number;
    /** Live dashboard data: latest strategy S and efficiency E (replaced by the final summary). */
    summary?: unknown;
    efficiency?: unknown;
  } = {},
): Promise<void> {
  const sets = ["heartbeat_at = ?"];
  const args: unknown[] = [Date.now()];
  if (patch.status) {
    sets.push("status = ?");
    args.push(patch.status);
  }
  if (patch.currentIteration !== undefined) {
    sets.push("current_iteration = ?");
    args.push(patch.currentIteration);
  }
  if (patch.startedAt !== undefined) {
    sets.push("started_at = COALESCE(started_at, ?)");
    args.push(patch.startedAt);
  }
  if (patch.summary !== undefined) {
    sets.push("summary = ?");
    args.push(JSON.stringify(patch.summary));
  }
  if (patch.efficiency !== undefined) {
    sets.push("efficiency = ?");
    args.push(JSON.stringify(patch.efficiency));
  }
  await db
    .prepare(`UPDATE runs SET ${sets.join(", ")} WHERE id = ?`)
    .bind(...args, id)
    .run();
}

export async function saveIteration(
  db: D1Database,
  runId: string,
  row: IterationRow,
): Promise<void> {
  const id = `${runId}:${row.iteration}`;
  await db.batch([
    db
      .prepare(
        `INSERT INTO iterations
           (id, run_id, k, method, h, level, subtasks, resources, complexity, error, time_ms,
            criteria_met, correction, tier, wall_ms, row, created_at)
         VALUES (?1,?2,?3,?4,?5,?6,?7,?8,?9,?10,?11,?12,?13,?14,?15,?16,?17)
         ON CONFLICT(run_id, k) DO UPDATE SET
           method=excluded.method, h=excluded.h, level=excluded.level, subtasks=excluded.subtasks,
           resources=excluded.resources, complexity=excluded.complexity, error=excluded.error,
           time_ms=excluded.time_ms, criteria_met=excluded.criteria_met,
           correction=excluded.correction, tier=excluded.tier, wall_ms=excluded.wall_ms,
           row=excluded.row`,
      )
      .bind(
        id,
        runId,
        row.iteration,
        row.method,
        row.h,
        row.level,
        row.subtasks,
        JSON.stringify(row.resources.map((r) => r.id)),
        row.complexity,
        row.error,
        row.timeMs,
        row.criteriaMet ? 1 : 0,
        row.correction,
        row.tier,
        row.execution?.wallMs ?? null,
        JSON.stringify(row),
        Date.now(),
      ),
    // Monitoring series for the charts: error and time per iteration, utilization per resource.
    db.prepare("DELETE FROM metrics WHERE run_id = ?1 AND k = ?2").bind(runId, row.iteration),
    ...metricStatements(db, runId, row),
  ]);
}

function metricStatements(db: D1Database, runId: string, row: IterationRow): D1PreparedStatement[] {
  const ins = (name: string, value: number, unit: string, labels?: Record<string, string>) =>
    db
      .prepare(
        "INSERT INTO metrics (run_id, k, name, value, unit, labels, created_at) VALUES (?1,?2,?3,?4,?5,?6,?7)",
      )
      .bind(
        runId,
        row.iteration,
        name,
        value,
        unit,
        labels ? JSON.stringify(labels) : null,
        Date.now(),
      );
  const out: D1PreparedStatement[] = [];
  if (row.error !== null) out.push(ins("error", row.error, "relative"));
  if (row.timeMs !== null) out.push(ins("time", row.timeMs, "ms"));
  out.push(ins("memory", row.memoryMB, "MB"));
  for (const [id, rho] of Object.entries(row.utilization)) {
    out.push(ins("utilization", rho, "ratio", { resource: id }));
  }
  if (row.execution) out.push(ins("wall", row.execution.wallMs, "ms"));
  return out;
}

export async function listIterations(db: D1Database, runId: string): Promise<IterationRow[]> {
  const { results } = await db
    .prepare("SELECT row FROM iterations WHERE run_id = ?1 ORDER BY k ASC")
    .bind(runId)
    .all<{ row: string | null }>();
  return results.flatMap((r) => (r.row ? [JSON.parse(r.row) as IterationRow] : []));
}
