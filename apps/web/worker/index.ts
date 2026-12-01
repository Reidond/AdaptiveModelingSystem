/**
 * AMS Worker entry. Static assets (the SPA) are served by the platform; this Worker runs first
 * only for `/api/*` (see `cloudflare.config.ts`).
 */
import { Hono } from "hono";
import { errorBody } from "./errors.ts";
import { health } from "./routes/health.ts";
import { meta } from "./routes/meta.ts";
import { internal, models, training } from "./routes/models.ts";
import { validate } from "./routes/validate.ts";

export { RunCoordinator } from "./run-coordinator.ts";
export { TrainingWorkflow } from "./training/workflow.ts";

const app = new Hono<{ Bindings: Env }>();

app.route("/api/health", health);
app.route("/api/meta", meta);
app.route("/api/validate", validate);
app.route("/api/models", models);
app.route("/api/training", training);
app.route("/api/internal", internal);

app.notFound((c) =>
  c.json(errorBody("not_found", `No route for ${c.req.method} ${c.req.path}`), 404),
);

app.onError((err, c) => {
  console.error(err);
  return c.json(
    errorBody("internal_error", err instanceof Error ? err.message : "Internal error"),
    500,
  );
});

export default app;
