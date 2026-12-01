import { methodCatalog, problemCatalog } from "@ams/core";
import { Hono } from "hono";

/** Catalogs from `@ams/core` (same data as `ams catalog problems|methods`). */
export const meta = new Hono<{ Bindings: Env }>()
  .get("/problems", (c) => c.json(problemCatalog))
  .get("/methods", (c) => c.json(methodCatalog));
