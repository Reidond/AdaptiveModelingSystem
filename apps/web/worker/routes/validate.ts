import { validateProblemSpec } from "@ams/core";
import { Hono } from "hono";
import { errorBody } from "../errors.ts";
import { readLimited } from "../lib/http.ts";
import { LIMITS } from "../lib/limits.ts";

/** POST /api/validate — ProblemSpec → 200 normalized spec | 400 validation issues. */
export const validate = new Hono<{ Bindings: Env }>().post("/", async (c) => {
  let input: unknown;
  // Counted while streaming (chunked uploads have no Content-Length), never buffered past the limit.
  const text = await readLimited(c, LIMITS.bodyBytes);
  if (text === null) {
    return c.json(
      {
        valid: false,
        ...errorBody("payload_too_large", `Request body exceeds ${LIMITS.bodyBytes} bytes`),
      },
      413,
    );
  }
  try {
    input = JSON.parse(text);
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
