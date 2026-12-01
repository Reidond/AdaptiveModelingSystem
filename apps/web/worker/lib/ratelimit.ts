/** Per-client request-rate limits on the compute endpoints (Cloudflare Workers rate-limiting binding). */
import type { MiddlewareHandler } from "hono";
import { type Ctx, clientIp, errorResponse } from "./http.ts";

/**
 * `compute`: cheap analysis endpoints (analyze, decide, kb neighbours);
 * `heavy`: endpoints that start long computations (runs, cache-miss experiments).
 * The limits themselves live in `cloudflare.config.ts` (`RL_COMPUTE`, `RL_HEAVY`).
 * Returns a ready 429 response when the client is over its limit, otherwise `null`.
 */
export async function checkRate(c: Ctx, kind: "compute" | "heavy"): Promise<Response | null> {
  const limiter = kind === "heavy" ? c.env.RL_HEAVY : c.env.RL_COMPUTE;
  const { success } = await limiter.limit({ key: `${kind}:${clientIp(c)}` });
  if (success) return null;
  return errorResponse(
    c,
    429,
    "rate_limited",
    `Too many ${kind === "heavy" ? "run" : "compute"} requests from this client; retry in a minute`,
    undefined,
    { "Retry-After": "60" },
  );
}

export function rateLimit(kind: "compute" | "heavy"): MiddlewareHandler<{ Bindings: Env }> {
  return async (c, next) => {
    const limited = await checkRate(c, kind);
    if (limited) return limited;
    await next();
  };
}
