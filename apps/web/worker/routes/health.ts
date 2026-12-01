import { getTableName } from "drizzle-orm";
import { Hono } from "hono";
import type { BindingStatus, HealthResponse } from "../../shared/api.ts";
import * as schema from "../db/schema.ts";
import type { RunCoordinator } from "../run-coordinator.ts";

const EXPECTED_TABLES = [
  schema.tasks,
  schema.strategies,
  schema.runs,
  schema.iterations,
  schema.metrics,
  schema.kbRecords,
  schema.models,
].map((t) => getTableName(t));

/** Run a probe, time it, and turn any exception into `{ status: "error" }`. */
async function probe(
  fn: () => Promise<Record<string, unknown> | undefined>,
): Promise<BindingStatus> {
  const started = Date.now();
  try {
    const detail = await fn();
    return { status: "ok", latencyMs: Date.now() - started, ...(detail ? { detail } : {}) };
  } catch (e) {
    return { status: "error", error: e instanceof Error ? e.message : String(e) };
  }
}

/** D1: `SELECT 1`, plus whether the migrated tables exist (reads only). */
async function probeDb(env: Env) {
  const row = await env.DB.prepare("SELECT 1 AS ok").first<{ ok: number }>();
  if (row?.ok !== 1) throw new Error("SELECT 1 returned an unexpected result");
  const { results } = await env.DB.prepare(
    "SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%' AND name NOT LIKE '\\_cf\\_%' ESCAPE '\\' AND name <> 'd1_migrations'",
  ).all<{ name: string }>();
  const present = new Set(results.map((r) => r.name));
  const missing = EXPECTED_TABLES.filter((t) => !present.has(t));
  return { tables: present.size, migrated: missing.length === 0, missing };
}

/**
 * R2: `head` of a probe object. Read-only in steady state — `/api/health` is public, so it must
 * not cause a paid write per request; the object is `put` only when it is missing (first call
 * after a deploy / bucket reset), which also proves the bucket accepts writes. Concurrent first
 * requests can race on that `put` (R2 allows one write per second per key and answers 429/conflict
 * above it): the loser re-`head`s and reports ok when the object now exists.
 */
async function probeBlobs(env: Env) {
  const key = "_health/probe.txt";
  let head = await env.BLOBS.head(key);
  let wrote = false;
  if (!head) {
    try {
      await env.BLOBS.put(key, "ams health probe", {
        httpMetadata: { contentType: "text/plain" },
      });
      wrote = true;
    } catch (e) {
      // Lost a write race with a concurrent first request; fine if the object exists now.
      if (!(await env.BLOBS.head(key))) throw e;
    }
    head = await env.BLOBS.head(key);
  }
  if (!head) throw new Error("probe object missing after put");
  return { key, size: head.size, uploaded: head.uploaded.toISOString(), wrote };
}

/**
 * Durable Object: RPC ping against the `health` instance (SQLite storage). Its state is one
 * counter row (upsert), so it stays bounded no matter how often health is polled.
 */
async function probeRuns(env: Env) {
  // `bindings.durableObject({ worker: "ams", … })` refers to the Worker by name, so the generated
  // `Env` types the namespace without the class; narrow it here.
  const runs = env.RUNS as unknown as DurableObjectNamespace<RunCoordinator>;
  const stub = runs.getByName("health");
  const pong = await stub.ping();
  if (!pong.ok) throw new Error("ping returned not ok");
  return { status: pong.status, pings: pong.pings, storage: pong.storage };
}

export const health = new Hono<{ Bindings: Env }>().get("/", async (c) => {
  const [db, blobs, runs] = await Promise.all([
    probe(() => probeDb(c.env)),
    probe(() => probeBlobs(c.env)),
    probe(() => probeRuns(c.env)),
  ]);
  const body: HealthResponse = {
    name: "ams",
    version: c.env.APP_VERSION,
    gitSha: c.env.GIT_SHA,
    mode: c.env.MODE,
    time: new Date().toISOString(),
    ok: db.status === "ok" && blobs.status === "ok" && runs.status === "ok",
    bindings: { db, blobs, runs },
  };
  c.header("Cache-Control", "no-store");
  return c.json(body);
});
