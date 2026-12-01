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
    // Training Workflows run CPU-heavy steps (solver runs, backprop): raise the per-invocation CPU limit.
    limits: { cpuMs: 300_000 },
    exports: {
      RunCoordinator: exports.durableObject({ storage: "sqlite" }),
      // M3b: ML/RL training (MLP + PPO trainers of @ams/core run as Workflow steps).
      TrainingWorkflow: exports.workflow({ name: "ams-training" }),
    },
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
      TRAINING: bindings.workflow({
        name: "ams-training",
        worker: "ams",
        exportName: "TrainingWorkflow",
      }),
      // M3b: admin token for POST /api/models/train and /api/models/:id/activate (secret; `.dev.vars` locally).
      ADMIN_TOKEN: bindings.secret(),
    },
  },
}));
