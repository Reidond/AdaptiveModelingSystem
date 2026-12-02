/**
 * AMS Worker entry. The Worker runs first for every request (see `cloudflare.config.ts`): `/api/*` is
 * handled here, everything else is passed to the static-assets binding (the SPA, with its single-page
 * fallback). Either way the response gets the security headers (`lib/security-headers.ts`).
 */
import { Hono } from "hono";
import { errorBody } from "./errors.ts";
import { securityHeaders } from "./lib/security-headers.ts";
import { analyze, decide } from "./routes/analyze.ts";
import { experiments } from "./routes/experiments.ts";
import { health } from "./routes/health.ts";
import { kb } from "./routes/kb.ts";
import { meta } from "./routes/meta.ts";
import { internal, models, training } from "./routes/models.ts";
import { runs } from "./routes/runs.ts";
import { validate } from "./routes/validate.ts";

export { RunCoordinator } from "./run-coordinator.ts";
export { SubtaskRunner } from "./subtask-runner.ts";
export { TrainingWorkflow } from "./training/workflow.ts";

const app = new Hono<{ Bindings: Env }>();

app.use("*", securityHeaders);

app.route("/api/health", health);
app.route("/api/meta", meta);
app.route("/api/validate", validate);
app.route("/api/models", models);
app.route("/api/training", training);
app.route("/api/internal", internal);
app.route("/api/analyze", analyze);
app.route("/api/decide", decide);
app.route("/api/runs", runs);
app.route("/api/experiments", experiments);
app.route("/api/kb", kb);

app.notFound((c) => {
  // Not an API route: the SPA (its assets, or `index.html` for client-side routes).
  if (!c.req.path.startsWith("/api/") && c.req.path !== "/api")
    return c.env.ASSETS.fetch(c.req.raw);
  return c.json(errorBody("not_found", `No route for ${c.req.method} ${c.req.path}`), 404);
});

app.onError((err, c) => {
  console.error(err);
  return c.json(
    errorBody("internal_error", err instanceof Error ? err.message : "Internal error"),
    500,
  );
});

export default app;
