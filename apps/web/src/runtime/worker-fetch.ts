/**
 * `fetch` for code that runs in a Web Worker. A worker cannot reload the page, so when Cloudflare answers with the
 * Managed Challenge it asks the page to (the pool forwards the message to `handleChallenge`, `lib/challenge.ts`) and
 * never settles — the page is about to reload.
 *
 * No worker calls the network today (the pool only computes; results are posted by `RunClient` on the main thread),
 * so this is the single door for one that ever does.
 */
import { isChallengeResponse, type PoolResponse } from "./protocol.ts";

export async function workerFetch(input: RequestInfo | URL, init?: RequestInit): Promise<Response> {
  const res = await fetch(input, init);
  if (!isChallengeResponse(res)) return res;
  const message: PoolResponse = { type: "challenge" };
  (globalThis as unknown as { postMessage(m: unknown): void }).postMessage(message);
  return new Promise<Response>(() => {});
}
