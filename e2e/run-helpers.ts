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
