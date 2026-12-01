/** Retry helper for transient Durable Object / RPC / D1 / R2 failures. */

/** Errors worth retrying: platform-reported `retryable`, resets and generic "internal error". */
export function isTransient(e: unknown): boolean {
  if (!e || typeof e !== "object") return false;
  const err = e as { retryable?: boolean; overloaded?: boolean; message?: string };
  if (err.retryable || err.overloaded) return true;
  const m = err.message ?? "";
  return /internal error|reset because|Network connection lost|temporarily unavailable|D1_ERROR.*(timeout|overloaded)|Durable Object.*(reset|restart)/i.test(
    m,
  );
}

export interface RetryOptions {
  /** Total attempts (default 4). */
  attempts?: number;
  /** First back-off in ms; doubles each retry (default 80). */
  baseMs?: number;
  /** Observer for tests/logging. */
  onRetry?: (e: unknown, attempt: number) => void;
}

/**
 * Runs `fn`, retrying transient failures with exponential back-off. Non-transient errors are
 * rethrown immediately. (The first call after a deploy failed once in production with
 * "internal error" — this makes such a blip invisible to clients.)
 */
export async function withRetry<T>(fn: () => Promise<T>, opts: RetryOptions = {}): Promise<T> {
  const attempts = opts.attempts ?? 4;
  const base = opts.baseMs ?? 80;
  let last: unknown;
  for (let i = 0; i < attempts; i++) {
    try {
      return await fn();
    } catch (e) {
      last = e;
      if (!isTransient(e) || i === attempts - 1) throw e;
      opts.onRetry?.(e, i + 1);
      await new Promise((r) => setTimeout(r, base * 2 ** i));
    }
  }
  throw last;
}
