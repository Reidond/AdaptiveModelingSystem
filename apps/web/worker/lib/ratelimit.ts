/** Per-client request-rate limits on the compute endpoints (Cloudflare Workers rate-limiting binding). */
import type { MiddlewareHandler } from "hono";
import { type Ctx, clientIp, errorResponse } from "./http.ts";

export type RateKind = "compute" | "heavy" | "live";

const LABEL: Record<RateKind, string> = { compute: "compute", heavy: "run", live: "live-update" };

/**
 * `compute`: cheap analysis endpoints (analyze, decide, kb neighbours);
 * `heavy`: endpoints that start long computations (runs, cache-miss experiments);
 * `live`: the polling probe of open pages (`GET /api/kb?after=`) — its own, larger budget, so that a few
 * open tabs never use up the `compute` budget of the same client.
 * The limits themselves live in `cloudflare.config.ts` (`RL_COMPUTE`, `RL_HEAVY`, `RL_LIVE`).
 * Returns a ready 429 response when the client is over its limit, otherwise `null`.
 */
export async function checkRate(c: Ctx, kind: RateKind): Promise<Response | null> {
  const limiter =
    kind === "heavy" ? c.env.RL_HEAVY : kind === "live" ? c.env.RL_LIVE : c.env.RL_COMPUTE;
  const { success } = await limiter.limit({ key: `${kind}:${clientIp(c)}` });
  if (success) return null;
  return errorResponse(
    c,
    429,
    "rate_limited",
    `Too many ${LABEL[kind]} requests from this client; retry in a minute`,
    undefined,
    { "Retry-After": "60" },
  );
}

export function rateLimit(kind: RateKind): MiddlewareHandler<{ Bindings: Env }> {
  return async (c, next) => {
    const limited = await checkRate(c, kind);
    if (limited) return limited;
    await next();
  };
}
