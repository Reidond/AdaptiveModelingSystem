/**
 * /api/experiments — the thesis experiments (chapter 4), computed server-side from `@ams/core`
 * and cached: D1 row (`experiment_cache`) + R2 payload (`experiments/<id>.json`), keyed by
 * experiment id + parameters + code version. `?refresh=1` recomputes.
 *
 * Timing (a Worker's clock does not advance during CPU work): an experiment is computed in a
 * `SubtaskRunner` invocation (`execution/experiment-run.ts`) and the *caller's* clock times the awaited
 * round trip — that is `wallTimeMs` (`wallTimeSource: "edge-roundtrip"`). The per-run times inside its
 * tables come from the calibrated work model (`timing: "work-model"`: node-steps × per-kernel constant;
 * speedups are then ratios of modelled work). Every time column and the result itself state their source.
 */
import { EXPERIMENT_IDS, type ExperimentResult, type Localized } from "@ams/core";
import { Hono } from "hono";
import { subtaskRpc, timedRoundTrip } from "../execution/edge-rpc.ts";
import { SCALING_TITLE } from "../execution/experiment-run.ts";
import { errorResponse } from "../lib/http.ts";
import { checkRate } from "../lib/ratelimit.ts";
import { withRetry } from "../lib/retry.ts";

const ALL_IDS = [...EXPERIMENT_IDS, "scaling"] as const;
type AnyExperimentId = (typeof ALL_IDS)[number];
const isAny = (id: string): id is AnyExperimentId => (ALL_IDS as readonly string[]).includes(id);

/** Experiment catalog (titles come from the results themselves once computed). */
const TITLES: Record<AnyExperimentId, Localized> = {
  "t4.1": {
    uk: "Таблиця 4.1 — валідація на аналітичному розв'язку (1D дифузія)",
    en: "Table 4.1 — analytic validation (1D diffusion)",
  },
  "t4.2": {
    uk: "Таблиця 4.2 — похибки в контрольних точках",
    en: "Table 4.2 — probe-point errors",
  },
  "t4.3": {
    uk: "Таблиця 4.3 — неоднорідне середовище (тестова задача для RL)",
    en: "Table 4.3 — heterogeneous medium (RL testbed)",
  },
  "t4.4": { uk: "Таблиця 4.4 — 2D хвиля із затуханням", en: "Table 4.4 — 2D damped wave" },
  "t4.6": { uk: "Таблиця 4.6 — адаптивна сітка", en: "Table 4.6 — adaptive mesh" },
  optics: { uk: "Оптика багатошарових структур (TMM)", en: "Multilayer optics (TMM)" },
  scaling: SCALING_TITLE,
};

function codeVersion(env: Env): string {
  return `${env.APP_VERSION}+${env.GIT_SHA}`;
}

async function sha(text: string): Promise<string> {
  const d = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text));
  return [...new Uint8Array(d)]
    .slice(0, 6)
    .map((b) => b.toString(16).padStart(2, "0"))
    .join("");
}

interface CacheRow {
  id: string;
  blob_key: string;
  bytes: number;
  compute_ms: number;
  created_at: number;
}

const inflight = new Map<string, Promise<ExperimentResult>>();

export const experiments = new Hono<{ Bindings: Env }>()
  .get("/", async (c) => {
    const version = codeVersion(c.env);
    const { results } = await withRetry(() =>
      c.env.DB.prepare(
        "SELECT experiment, bytes, compute_ms, created_at FROM experiment_cache WHERE code_version = ?1",
      )
        .bind(version)
        .all<{ experiment: string; bytes: number; compute_ms: number; created_at: number }>(),
    );
    const cached = new Map(results.map((r) => [r.experiment, r]));
    return c.json({
      codeVersion: version,
      experiments: ALL_IDS.map((id) => ({
        id,
        title: TITLES[id],
        url: `/api/experiments/${id}`,
        cached: cached.has(id),
        cachedAt: cached.get(id)?.created_at ?? null,
        computeMs: cached.get(id)?.compute_ms ?? null,
      })),
    });
  })
  .get("/:id", async (c) => {
    const id = c.req.param("id");
    if (!isAny(id)) return errorResponse(c, 404, "not_found", `Unknown experiment ${id}`);
    const refresh = ["1", "true"].includes(c.req.query("refresh") ?? "");
    const repeat = Math.min(Math.max(Number(c.req.query("repeat") ?? 1) || 1, 1), 5);
    const full = ["1", "true"].includes(c.req.query("full") ?? "");
    const params = { repeat, full };
    const key = `${id}:${await sha(JSON.stringify(params))}:${codeVersion(c.env)}`;
    const blobKey = `experiments/${key.replace(/[^a-z0-9._-]/gi, "_")}.json`;

    if (!refresh) {
      const row = await withRetry(() =>
        c.env.DB.prepare(
          "SELECT id, blob_key, bytes, compute_ms, created_at FROM experiment_cache WHERE id = ?1",
        )
          .bind(key)
          .first<CacheRow>(),
      );
      const obj = row ? await withRetry(() => c.env.BLOBS.get(row.blob_key)) : null;
      if (row && obj) {
        const result = (await obj.json()) as ExperimentResult;
        return c.json({
          cache: { hit: true, key, cachedAt: row.created_at, computeMs: row.compute_ms },
          ...result,
        });
      }
    }
    // Cache miss (or refresh): computing is the expensive path, so it is rate limited per client.
    const limited = await checkRate(c, "heavy");
    if (limited) return limited;
    {
      let pending = inflight.get(key);
      if (!pending) {
        pending = (async () => {
          const t0 = Date.now();
          // Computed behind the binding; the awaited round trip is the only duration this isolate can
          // observe (its own clock stands still while a synchronous experiment runs elsewhere).
          const { value, ms } = await timedRoundTrip(() =>
            subtaskRpc(c.env).experiment({ id, repeat, full }),
          );
          const result: ExperimentResult = {
            ...value,
            wallTimeMs: ms,
            wallTimeSource: "edge-roundtrip",
          };
          const body = JSON.stringify(result);
          await withRetry(() =>
            c.env.BLOBS.put(blobKey, body, { httpMetadata: { contentType: "application/json" } }),
          );
          await withRetry(() =>
            c.env.DB.prepare(
              `INSERT INTO experiment_cache (id, experiment, params, code_version, blob_key, bytes, compute_ms, created_at)
               VALUES (?1,?2,?3,?4,?5,?6,?7,?8)
               ON CONFLICT(id) DO UPDATE SET blob_key=excluded.blob_key, bytes=excluded.bytes,
                 compute_ms=excluded.compute_ms, created_at=excluded.created_at`,
            )
              .bind(
                key,
                id,
                JSON.stringify(params),
                codeVersion(c.env),
                blobKey,
                body.length,
                Date.now() - t0,
                Date.now(),
              )
              .run(),
          );
          return result;
        })().finally(() => inflight.delete(key));
        inflight.set(key, pending);
      }
      const result = await pending;
      return c.json({ cache: { hit: false, key, refreshed: refresh }, ...result });
    }
  });
