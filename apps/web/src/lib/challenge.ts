/**
 * Cloudflare WAF "Managed Challenge" handling. All of ams.sands.red sits behind a challenge whose clearance lasts
 * ~30 minutes; when it expires, Cloudflare answers `fetch` calls with a 403 HTML page and `cf-mitigated: challenge`.
 * The visitor passes the challenge again by *navigating*, so every client request goes through `guardedFetch`
 * (`lib/api.ts`, `runtime/run-client.ts`), which reloads the page once and lets the browser land back on the same URL.
 *
 * Loop guard: at most one automatic reload per `MIN_RELOAD_INTERVAL_MS` (sessionStorage, so a new tab starts fresh).
 * Within the window the call fails with a `ChallengeError` and a toast tells the user to reload manually.
 */
import { translateNow } from "../i18n/index.tsx";
import { isChallengeResponse } from "../runtime/protocol.ts";
import { notify } from "../ui/toast.tsx";

export const RELOAD_STAMP_KEY = "ams.challenge.reloadAt";
export const MIN_RELOAD_INTERVAL_MS = 60_000;

/** A request was challenged and the page already reloaded recently (or cannot remember it did): the user must act. */
export class ChallengeError extends Error {
  readonly status = 403;
  readonly code = "challenge_required";
  constructor() {
    super(translateNow("challenge.manual"));
    this.name = "ChallengeError";
  }
}

export type ChallengeOutcome = "reloading" | "blocked";

let toastedAt = 0;

/** Reloads the page unless it did so within the last minute (then it tells the user to). */
export function handleChallenge(now = Date.now()): ChallengeOutcome {
  let last = 0;
  let stamped = false;
  try {
    last = Number(sessionStorage.getItem(RELOAD_STAMP_KEY) ?? 0) || 0;
    if (now - last >= MIN_RELOAD_INTERVAL_MS) {
      sessionStorage.setItem(RELOAD_STAMP_KEY, String(now));
      stamped = true;
    }
  } catch {
    // Storage unavailable: a reload could not be rate limited, so never do it automatically.
  }
  if (stamped) {
    location.reload();
    return "reloading";
  }
  if (now - toastedAt >= MIN_RELOAD_INTERVAL_MS) {
    toastedAt = now;
    notify("error", translateNow("challenge.title"), translateNow("challenge.manual"));
  }
  return "blocked";
}

/**
 * `fetch` that recognises the challenge: resolves with the response when there is none; when the page is being
 * reloaded it never settles (the page goes away); when the reload guard says no it rejects with `ChallengeError`.
 */
export async function guardedFetch(
  input: RequestInfo | URL,
  init?: RequestInit,
): Promise<Response> {
  const res = await fetch(input, init);
  if (!isChallengeResponse(res)) return res;
  if (handleChallenge() === "reloading") return new Promise<Response>(() => {});
  throw new ChallengeError();
}

/**
 * After a lost or abnormally closed WebSocket (a socket gives the page no response headers) ask the API something
 * plain: if the challenge is the reason, `guardedFetch` reacts exactly as for any other request.
 */
export function probeForChallenge(base = ""): void {
  void guardedFetch(`${base}/api/health`, { cache: "no-store" }).catch(() => {});
}
