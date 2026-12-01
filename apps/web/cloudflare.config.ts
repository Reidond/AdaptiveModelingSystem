/**
 * Typed Cloudflare configuration (the `cf` CLI + @cloudflare/vite-plugin read this file).
 *
 * There is ONE environment: production. Worker `ams`, D1 and R2 are named `ams-production`.
 * `mode` below is only the build/dev mode reported by `/api/health` (`development` under
 * `cf dev`, `production` in builds) — it does not select different resources.
 */
import { bindings, defineConfig, exports } from "cf/config";
import { gitSha } from "./config/git-sha.mjs";
import pkg from "./package.json" with { type: "json" };
import * as entrypoint from "./worker/index.ts" with { type: "cf-worker" };

export default defineConfig(({ mode }) => ({
  accountId: "3f5946e8e68fa04a86d36a5f83617f4b",
  worker: {
    name: "ams",
    compatibilityDate: "2026-11-01",
    entrypoint,
    // SPA: static assets from the Vite client build; the Worker runs first only for /api/*.
    assets: {
      notFoundHandling: "single-page-application",
      runWorkerFirst: ["/api/*"],
    },
    exports: {
      RunCoordinator: exports.durableObject({ storage: "sqlite" }),
    },
    // M3a: solver subtasks run for seconds of CPU (the run coordinator's alarm and the fan-out
    // `SubtaskRunner` invocations); size caps in `worker/lib/limits.ts` keep each one far below this.
    limits: { cpuMs: 120_000 },
    observability: { enabled: true },
    env: {
      APP_VERSION: bindings.text(pkg.version),
      GIT_SHA: bindings.text(gitSha()),
      MODE: bindings.text(mode ?? "production"),
      DB: bindings.d1({
        name: "ams-production",
        id: "6a8e6093-ee01-4e38-80a6-0da05f45fdba",
      }),
      BLOBS: bindings.r2({ name: "ams-production" }),
      RUNS: bindings.durableObject({ worker: "ams", exportName: "RunCoordinator" }),
      // Edge fan-out: the coordinator calls this entrypoint of the same Worker over RPC, one call
      // per subtask (not reachable from the public internet, so it needs no token).
      SUBTASKS: bindings.worker({ worker: "ams", exportName: "SubtaskRunner" }),
      // Request-rate limits per client IP: cheap analysis endpoints and heavy compute starts.
      RL_COMPUTE: bindings.rateLimit({ namespace: "1001", simple: { limit: 60, period: 60 } }),
      RL_HEAVY: bindings.rateLimit({ namespace: "1002", simple: { limit: 12, period: 60 } }),
    },
  },
}));
