import { validateProblemSpec } from "@ams/core";
import { Hono } from "hono";
import { errorBody } from "../errors.ts";

/** POST /api/validate — ProblemSpec → 200 normalized spec | 400 validation issues. */
export const validate = new Hono<{ Bindings: Env }>().post("/", async (c) => {
  let input: unknown;
  try {
    input = await c.req.json();
  } catch {
    return c.json(
      { valid: false, ...errorBody("invalid_json", "Request body must be valid JSON") },
      400,
    );
  }
  const result = validateProblemSpec(input);
  if (result.valid) return c.json({ valid: true, spec: result.spec });
  return c.json(
    {
      valid: false,
      ...errorBody(
        "validation_error",
        `${result.issues.length} validation issue(s)`,
        result.issues,
      ),
    },
    400,
  );
});
