import { FIXTURES, methodCatalog, problemCatalog } from "@ams/core";
import { Hono } from "hono";

/** Catalogs from `@ams/core` (same data as `ams catalog problems|methods`) and the named task fixtures. */
export const meta = new Hono<{ Bindings: Env }>()
  .get("/problems", (c) => c.json(problemCatalog))
  .get("/methods", (c) => c.json(methodCatalog))
  /** Named ProblemSpec inputs (e.g. `thesis-dashboard-example`, the Д1 demo task). */
  .get("/fixtures", (c) => c.json(FIXTURES));
