import { defineConfig } from "drizzle-kit";

// Used only to *generate* SQL migrations (`pnpm --filter @ams/web db:generate`).
// They are applied with `cf d1 migrations apply` (see package.json scripts).
export default defineConfig({
  dialect: "sqlite",
  schema: "./worker/db/schema.ts",
  out: "./migrations",
});
