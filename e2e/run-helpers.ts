import type { APIRequestContext } from "@playwright/test";

/** Terminal states of a run. */
const TERMINAL = new Set(["succeeded", "failed", "cancelled"]);

interface CreateBody {
  spec: Record<string, unknown>;
  options?: Record<string, unknown>;
  title?: string;
  debug?: Record<string, unknown>;
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/**
 * Creates a run through the API. The deployment allows 2 active runs per client and 12 run creations
 * per minute, and all specs of the suite share one client address: on 429 wait (as the server's
 * `Retry-After` asks) and try again — no assertion depends on how long that takes.
 */
export async function createRun(request: APIRequestContext, body: CreateBody): Promise<string> {
  for (let attempt = 0; attempt < 60; attempt++) {
    const res = await request.post("/api/runs", { data: body });
    if (res.status() === 202) return ((await res.json()) as { id: string }).id;
    if (res.status() !== 429) {
      throw new Error(`POST /api/runs → ${res.status()} ${await res.text()}`);
    }
    await sleep(Number(res.headers()["retry-after"] ?? 5) * 1000);
  }
  throw new Error("POST /api/runs stayed rate limited");
}

/** Polls a run until it reaches a terminal state (state-driven, no timing assumptions). */
export async function waitForRun(request: APIRequestContext, id: string) {
  for (let i = 0; i < 600; i++) {
    const res = await request.get(`/api/runs/${id}`);
    const run = (await res.json()) as { status: string; outcome: string | null };
    if (TERMINAL.has(run.status)) return run;
    await sleep(500);
  }
  throw new Error(`run ${id} did not finish`);
}

export async function seedRun(request: APIRequestContext, body: CreateBody): Promise<string> {
  const id = await createRun(request, body);
  await waitForRun(request, id);
  return id;
}

/** Development-only hooks (`cf dev`) are unavailable on a deployed URL. */
export const isDeployed = Boolean(process.env.E2E_BASE_URL);

/**
 * True when the suite runs against a development server of this machine (the one `pnpm e2e` starts, or a
 * `localhost` one): only then may a spec seed data, start many runs, trigger experiment computations or
 * use development hooks. Against any other URL (the production deployment, a preview) heavy and dev-only
 * specs skip themselves; the read-only and light ones (`smoke`, `a11y`, `security`) stay on.
 * `AMS_E2E_FULL=1` opts in for a throw-away server reached through a tunnel (e.g. `boat host`).
 */
export const isLocalBase = (() => {
  const base = process.env.E2E_BASE_URL;
  if (!base || process.env.AMS_E2E_FULL === "1") return true;
  const host = new URL(base).hostname;
  return (
    host === "localhost" || host === "127.0.0.1" || host === "[::1]" || host.endsWith(".localhost")
  );
})();

/** Skip message of the heavy / dev-only specs (use as `test.skip(!isLocalBase, HEAVY)` at file level). */
export const HEAVY =
  "heavy or dev-only spec: runs against a local dev server only (see e2e/run-helpers.ts)";

/**
 * Id of the newest *finished* run of the deployment (a live run re-renders while a spec looks at it), else the newest
 * run, if there is one (read-only).
 */
export async function latestRunId(request: APIRequestContext): Promise<string | undefined> {
  const res = await request.get("/api/runs?limit=20");
  if (!res.ok()) return undefined;
  const { runs } = (await res.json()) as { runs: { id: string; status: string }[] };
  return (runs.find((r) => TERMINAL.has(r.status)) ?? runs[0])?.id;
}
