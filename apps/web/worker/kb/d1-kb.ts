/**
 * Knowledge Base K = (X, S, Z, E) on D1 (SPEC §3.8).
 *
 * kNN: a SQL prefilter takes the records of the same problem whose complexity C(X) is closest to
 * the query's (an indexed two-sided range scan on `(problem, complexity)`, `PREFILTER` rows per
 * side), then the candidates are ranked in the Worker by Euclidean distance on the normalized
 * feature vector — the same metric as the in-memory KB of `@ams/core`.
 */
import {
  ComplexityEstimatorImpl,
  featureDistance,
  featureVector,
  type KnowledgeRecord,
  type KnowledgeStore,
  type Neighbour,
  type ProblemId,
  type TaskFeatures,
} from "@ams/core";

const PREFILTER = 64;

interface Row {
  id: string;
  problem: string;
  features: string;
  feature_vector: string;
  complexity: number;
  strategy: string;
  result: string;
  efficiency: string;
  created_at: number;
  run_id: string | null;
}

export function rowToRecord(r: Row): KnowledgeRecord {
  return {
    id: r.id,
    problem: r.problem as ProblemId,
    createdAt: r.created_at,
    features: JSON.parse(r.features),
    complexity: r.complexity,
    strategy: JSON.parse(r.strategy),
    result: JSON.parse(r.result),
    efficiency: JSON.parse(r.efficiency),
  };
}

export interface KbContext {
  taskId?: string;
  runId?: string;
}

export class D1KnowledgeBase implements KnowledgeStore {
  private readonly estimator = new ComplexityEstimatorImpl();

  constructor(
    private readonly db: D1Database,
    private readonly ctx: KbContext = {},
  ) {}

  async add(record: KnowledgeRecord): Promise<void> {
    const vector = featureVector(record.features, this.estimator);
    await this.db
      .prepare(
        `INSERT INTO kb_records
           (id, task_id, run_id, problem, features, feature_vector, complexity, strategy, result, efficiency, created_at)
         VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11)
         ON CONFLICT(id) DO UPDATE SET
           strategy = excluded.strategy, result = excluded.result, efficiency = excluded.efficiency`,
      )
      .bind(
        record.id,
        this.ctx.taskId ?? null,
        this.ctx.runId ?? null,
        record.problem,
        JSON.stringify(record.features),
        JSON.stringify(vector),
        record.complexity,
        JSON.stringify(record.strategy),
        JSON.stringify(record.result),
        JSON.stringify(record.efficiency),
        record.createdAt || Date.now(),
      )
      .run();
  }

  async size(): Promise<number> {
    const row = await this.db
      .prepare("SELECT COUNT(*) AS n FROM kb_records")
      .first<{ n: number }>();
    return row?.n ?? 0;
  }

  async nearest(features: TaskFeatures, k: number): Promise<KnowledgeRecord[]> {
    return (await this.query(features, k)).map((n) => n.record);
  }

  /** k nearest records (optionally within one problem) with their distances. */
  async query(
    features: TaskFeatures,
    k: number,
    opts: { problem?: ProblemId } = {},
  ): Promise<Neighbour[]> {
    const q = featureVector(features, this.estimator);
    const c = this.estimator.estimate(features);
    const cols =
      "id, problem, features, feature_vector, complexity, strategy, result, efficiency, created_at, run_id";
    const where = opts.problem ? "problem = ?1 AND" : "?1 IS NULL AND";
    const arg = opts.problem ?? null;
    const [below, above] = await this.db.batch<Row>([
      this.db
        .prepare(
          `SELECT ${cols} FROM kb_records WHERE ${where} complexity <= ?2 ORDER BY complexity DESC LIMIT ?3`,
        )
        .bind(arg, c, PREFILTER),
      this.db
        .prepare(
          `SELECT ${cols} FROM kb_records WHERE ${where} complexity > ?2 ORDER BY complexity ASC LIMIT ?3`,
        )
        .bind(arg, c, PREFILTER),
    ]);
    const rows = [...(below?.results ?? []), ...(above?.results ?? [])];
    return rows
      .map((r) => ({
        record: rowToRecord(r),
        distance: featureDistance(q, JSON.parse(r.feature_vector) as number[]),
        created: r.created_at,
      }))
      .sort((a, b) => a.distance - b.distance || a.created - b.created)
      .slice(0, Math.max(0, k))
      .map(({ record, distance }) => ({ record, distance }));
  }

  /**
   * Keyset-paged listing, newest first. `before` pages down (records older than the cursor); `after`
   * is the lower bound of the live probe (records strictly newer than the cursor — an indexed range
   * scan on `created_at`, empty when nothing was stored since). `total` always counts the whole
   * (problem-filtered) set, whatever the paging bounds are.
   */
  async list(opts: {
    limit: number;
    before?: { createdAt: number; id: string };
    after?: { createdAt: number; id: string };
    problem?: string;
  }): Promise<{
    records: KnowledgeRecord[];
    total: number;
    next: { createdAt: number; id: string } | null;
  }> {
    const cond: string[] = [];
    const args: unknown[] = [];
    if (opts.problem) {
      cond.push("problem = ?");
      args.push(opts.problem);
    }
    const base = cond.length ? `WHERE ${cond.join(" AND ")}` : "";
    const total = await this.db
      .prepare(`SELECT COUNT(*) AS n FROM kb_records ${base}`)
      .bind(...args)
      .first<{ n: number }>();
    const pageCond = [...cond];
    const pageArgs = [...args];
    if (opts.before) {
      pageCond.push("(created_at < ? OR (created_at = ? AND id < ?))");
      pageArgs.push(opts.before.createdAt, opts.before.createdAt, opts.before.id);
    }
    if (opts.after) {
      // The plain `created_at >= ?` bound is what lets SQLite SEARCH `kb_created_idx` (a range scan);
      // with only the OR-predicate it SCANs the whole index to honour `ORDER BY created_at DESC`.
      pageCond.push("created_at >= ? AND (created_at > ? OR (created_at = ? AND id > ?))");
      pageArgs.push(
        opts.after.createdAt,
        opts.after.createdAt,
        opts.after.createdAt,
        opts.after.id,
      );
    }
    const where = pageCond.length ? `WHERE ${pageCond.join(" AND ")}` : "";
    const { results } = await this.db
      .prepare(
        `SELECT id, problem, features, feature_vector, complexity, strategy, result, efficiency, created_at, run_id
         FROM kb_records ${where} ORDER BY created_at DESC, id DESC LIMIT ?`,
      )
      .bind(...pageArgs, opts.limit + 1)
      .all<Row>();
    const page = results.slice(0, opts.limit);
    const last = page.at(-1);
    return {
      records: page.map(rowToRecord),
      total: total?.n ?? 0,
      next:
        results.length > opts.limit && last ? { createdAt: last.created_at, id: last.id } : null,
    };
  }
}
