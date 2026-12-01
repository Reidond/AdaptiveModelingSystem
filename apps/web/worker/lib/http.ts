/** Small HTTP helpers shared by the routes: JSON bodies, client identity, stable error shapes. */
import type { Context } from "hono";
import type { z } from "zod";
import type { ApiErrorBody } from "../../shared/api.ts";
import { errorBody } from "../errors.ts";
import { LIMITS } from "./limits.ts";

export type Ctx = Context<{ Bindings: Env }>;

/** Result of reading a JSON body: the value, or a ready-to-return error response. */
export type Body<T> = { ok: true; value: T } | { ok: false; response: Response };

export function errorResponse(
  c: Ctx,
  status: 400 | 404 | 409 | 410 | 413 | 422 | 426 | 429 | 500 | 503,
  code: string,
  message: string,
  issues?: NonNullable<ApiErrorBody["error"]["issues"]>,
  headers?: Record<string, string>,
): Response {
  return c.json(errorBody(code, message, issues), status, headers);
}

/**
 * Consumes (and drops, never buffers) the rest of an upload, up to `limit` bytes, then cancels it.
 * Answering a request before its body ended can reset the connection under the client, so
 * oversized uploads are read to the end — but only up to a bound, so this cannot be abused.
 */
async function discard(
  reader: ReadableStreamDefaultReader<Uint8Array>,
  already = 0,
  limit = 32 * 1024 * 1024,
): Promise<void> {
  let seen = already;
  try {
    while (seen < limit) {
      const { done, value } = await reader.read();
      if (done) return;
      seen += value.byteLength;
    }
  } catch {
    /* the client went away */
  } finally {
    reader.cancel().catch(() => {});
  }
}

/**
 * Reads the request body as text while counting bytes. Past `maxBytes` the reading stops
 * accumulating (the remainder is only discarded) and `null` is returned: the body is never
 * buffered beyond the limit, whether or not the client declared a `Content-Length`
 * (chunked uploads have none).
 */
export async function readLimited(c: Ctx, maxBytes: number): Promise<string | null> {
  const body = c.req.raw.body;
  if (!body) return "";
  const reader = body.getReader();
  const chunks: Uint8Array[] = [];
  let seen = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    seen += value.byteLength;
    if (seen > maxBytes) {
      await discard(reader, seen);
      return null;
    }
    chunks.push(value);
  }
  const bytes = new Uint8Array(seen);
  let offset = 0;
  for (const chunk of chunks) {
    bytes.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return new TextDecoder().decode(bytes);
}

/** Reads and validates a JSON body with a Zod schema; failures become 400 `validation_error`. */
export async function readBody<S extends z.ZodType>(
  c: Ctx,
  schema: S,
  opts: { allowEmpty?: boolean; maxBytes?: number } = {},
): Promise<Body<z.output<S>>> {
  let input: unknown;
  const maxBytes = opts.maxBytes ?? LIMITS.bodyBytes;
  const tooLarge = (): Body<never> => ({
    ok: false,
    response: errorResponse(c, 413, "payload_too_large", `Request body exceeds ${maxBytes} bytes`),
  });
  // Declared too large: refuse early, without reading the body into memory.
  if (Number(c.req.header("content-length") ?? 0) > maxBytes) {
    const reader = c.req.raw.body?.getReader();
    if (reader) await discard(reader);
    return tooLarge();
  }
  // Not declared (chunked) or honest: count the bytes while streaming and stop at the limit.
  const text = await readLimited(c, maxBytes);
  if (text === null) return tooLarge();
  if (text.trim() === "" && opts.allowEmpty) input = {};
  else {
    try {
      input = JSON.parse(text);
    } catch {
      return {
        ok: false,
        response: errorResponse(c, 400, "invalid_json", "Request body must be valid JSON"),
      };
    }
  }
  const parsed = schema.safeParse(input);
  if (parsed.success) return { ok: true, value: parsed.data };
  return {
    ok: false,
    response: errorResponse(
      c,
      400,
      "validation_error",
      `${parsed.error.issues.length} validation issue(s)`,
      parsed.error.issues.map((i) => ({
        path: i.path.join("."),
        code: i.code,
        message: i.message,
      })),
    ),
  };
}

/**
 * Client address as seen by Cloudflare. In production the platform overwrites `CF-Connecting-IP`,
 * so it cannot be spoofed; under `cf dev` tests set it to simulate distinct clients.
 */
export function clientIp(c: Ctx): string {
  return (
    c.req.header("cf-connecting-ip") ??
    c.req.header("x-forwarded-for")?.split(",")[0]?.trim() ??
    "unknown"
  );
}

/** Hex SHA-256 prefix — the address itself is never stored. */
export async function hashIp(ip: string): Promise<string> {
  const data = new TextEncoder().encode(`ams:${ip}`);
  const digest = await crypto.subtle.digest("SHA-256", data);
  return [...new Uint8Array(digest)]
    .slice(0, 8)
    .map((b) => b.toString(16).padStart(2, "0"))
    .join("");
}
