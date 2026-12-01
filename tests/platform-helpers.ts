/**
 * Black-box helpers for the platform tests (runs API, WebSocket events, experiments, KB).
 * Nothing here imports product code: only HTTP and WebSocket against the running Worker.
 *
 * Every test uses its own fake client address (`CF-Connecting-IP`) so the per-client run limits
 * and rate limits of one test cannot leak into another. Cloudflare overwrites that header in
 * production, so against a deployed URL (`E2E_BASE_URL`) all tests share the real address and the
 * helpers wait out 429 responses instead (`createRun`).
 */
import { inject } from "vitest";
import type { Json } from "./helpers.ts";

export const base = inject("baseUrl");

let counter = 0;
const salt = Math.floor(Math.random() * 200);

/** A fresh client address per call. */
export function freshIp(): string {
  counter++;
  return `10.${salt}.${Math.floor(counter / 250) % 250}.${(counter % 250) + 1}`;
}

export interface ApiResult {
  status: number;
  json: Json;
  headers: Headers;
}

export async function api(
  method: "GET" | "POST",
  path: string,
  body?: unknown,
  opts: { ip?: string } = {},
): Promise<ApiResult> {
  const res = await fetch(`${base}${path}`, {
    method,
    headers: {
      ...(body === undefined ? {} : { "content-type": "application/json" }),
      "cf-connecting-ip": opts.ip ?? freshIp(),
    },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
  const text = await res.text();
  let json: Json = null;
  try {
    json = text ? JSON.parse(text) : null;
  } catch {
    json = text;
  }
  return { status: res.status, json, headers: res.headers };
}

export const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** `GET /api/health` → whether the Worker runs under `cf dev` (development-only test hooks exist). */
export async function isDevServer(): Promise<boolean> {
  const { json } = await api("GET", "/api/health");
  return json.mode === "development";
}

export interface CreateOptions {
  execution?: "edge" | "browser";
  solver?: "real" | "demo";
  maxIterations?: number;
  browserWorkers?: number;
}

/**
 * POST /api/runs; waits and retries when the deployment answers 429 (shared client address in
 * production). Returns the final response.
 */
export async function createRun(
  spec: unknown,
  options: CreateOptions = {},
  extra: { ip?: string; debug?: Json; retry429?: boolean } = {},
): Promise<ApiResult> {
  const ip = extra.ip ?? freshIp();
  for (let attempt = 0; ; attempt++) {
    const r = await api(
      "POST",
      "/api/runs",
      { spec, options, ...(extra.debug ? { debug: extra.debug } : {}) },
      { ip },
    );
    if (r.status !== 429 || extra.retry429 === false || attempt >= 8) return r;
    await sleep(Math.min(Number(r.headers.get("retry-after") ?? 10), 15) * 1000);
  }
}

const TERMINAL = ["succeeded", "failed", "cancelled"];

/** Polls `GET /api/runs/:id` until the run reaches a terminal state. */
export async function waitForRun(id: string, timeoutMs = 120_000): Promise<Json> {
  const deadline = Date.now() + timeoutMs;
  let last: Json;
  while (Date.now() < deadline) {
    const r = await api("GET", `/api/runs/${id}`);
    last = r.json;
    if (r.status === 200 && TERMINAL.includes(last.status)) return last;
    await sleep(250);
  }
  throw new Error(`run ${id} not finished after ${timeoutMs} ms (last: ${last?.status})`);
}

export interface Watcher {
  events: Json[];
  /** Resolves with the terminal event (or rejects after the timeout). */
  done: Promise<Json>;
  close(): void;
}

/** Opens the run's WebSocket and records every message. */
export function watchRun(id: string, since = 0, timeoutMs = 120_000): Watcher {
  const url = `${base.replace(/^http/, "ws")}/api/runs/${id}/ws${since ? `?since=${since}` : ""}`;
  const ws = new WebSocket(url);
  const events: Json[] = [];
  const done = new Promise<Json>((resolve, reject) => {
    const timer = setTimeout(
      () => reject(new Error(`no terminal event within ${timeoutMs} ms`)),
      timeoutMs,
    );
    ws.onmessage = (m) => {
      const e = JSON.parse(String(m.data)) as Json;
      events.push(e);
      if (["run.done", "run.failed", "run.cancelled"].includes(e.type)) {
        clearTimeout(timer);
        resolve(e);
      }
    };
    ws.onerror = () => {
      clearTimeout(timer);
      reject(new Error("WebSocket error"));
    };
  });
  return { events, done, close: () => ws.close() };
}

/** Small parameter sets that finish in well under a minute per run (see `docs/PLATFORM.md`). */
export const SMALL: Record<string, { spec: Json }> = {
  P1: { spec: { problem: "P1", tolerance: 0.05, params: { uniform: { h: 0.02, dt: 0.002 } } } },
  P2: { spec: { problem: "P2", tolerance: 0.05, params: { uniformSteps: [0.02, 0.05] } } },
  P3: {
    spec: {
      problem: "P3",
      tolerance: 0.1,
      params: { referenceNodes: 512, coarseNodes: 64, steps: 100 },
    },
  },
  P4: { spec: { problem: "P4", tolerance: 0.1, params: { grid: 24 } } },
  P5: {
    spec: { problem: "P5", tolerance: 0.05, params: { samples: 101, referenceSamples: 801 } },
  },
};
