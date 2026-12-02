/**
 * Typed client of the runs API for the UI (M4) and the debug page: creates runs, streams their
 * events over WebSocket, and — for `execution: "browser"` — executes the coordinator's subtasks in
 * the Web Worker pool and posts the results back.
 */
import "./zod-jitless.ts"; // before @ams/core: its Zod schemas are built at load time
import type { ModelResult, ProblemSpecInput } from "@ams/core";
import { ProblemSpecSchema } from "@ams/core";
import type {
  ApiErrorBody,
  BrowserTask,
  BrowserTaskResult,
  RunEvent,
  RunOptions,
} from "../../shared/api.ts";
import { guardedFetch, probeForChallenge } from "../lib/challenge.ts";
import { defaultPoolSize, SubtaskPool } from "./pool.ts";

export class RunApiError extends Error {
  constructor(
    readonly status: number,
    readonly body: ApiErrorBody | undefined,
  ) {
    super(body?.error.message ?? `HTTP ${status}`);
  }
}

async function json<T>(res: Response): Promise<T> {
  const text = await res.text();
  const body = text ? JSON.parse(text) : undefined;
  if (!res.ok) throw new RunApiError(res.status, body as ApiErrorBody | undefined);
  return body as T;
}

export interface CreatedRun {
  id: string;
  status: string;
  problem: string;
  complexity: number;
  tier: string;
}

export interface StartOptions extends Partial<RunOptions> {
  title?: string;
}

export type RunListener = (
  event: RunEvent | { type: "hello"; status: string; lastSeq: number },
) => void;

const TERMINAL = new Set(["run.done", "run.failed", "run.cancelled"]);

/**
 * What the coordinator needs from a subtask result is its scalars: the loop aggregates `error`,
 * `nodes`, `memoryMB` … Fields and series (a P4 field is ~80 KB for 63×63 and grows with the grid)
 * stay in the browser, which keeps requests small whatever the grid.
 */
function compactResult(r: ModelResult): ModelResult {
  return {
    ...r,
    series: [],
    fields: [],
    meta: JSON.stringify(r.meta).length > 8192 ? {} : r.meta,
  };
}

/** Everything the UI needs to run and watch one run. */
export class RunClient {
  private pool: SubtaskPool | undefined;
  private ws: WebSocket | undefined;
  private lastSeq = 0;
  private closed = false;

  constructor(private readonly base = "") {}

  /** `POST /api/runs`. Browser runs announce the pool size so the Decision Engine can plan for it. */
  async create(spec: ProblemSpecInput, opts: StartOptions = {}): Promise<CreatedRun> {
    const execution = opts.execution ?? "edge";
    const options: Partial<RunOptions> = {
      execution,
      ...(opts.solver ? { solver: opts.solver } : {}),
      ...(opts.maxIterations ? { maxIterations: opts.maxIterations } : {}),
      ...(opts.weights ? { weights: opts.weights } : {}),
      ...(execution === "browser"
        ? { browserWorkers: opts.browserWorkers ?? defaultPoolSize() }
        : {}),
    };
    const res = await guardedFetch(`${this.base}/api/runs`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ spec, options, ...(opts.title ? { title: opts.title } : {}) }),
    });
    return json<CreatedRun>(res);
  }

  async get<T = unknown>(path: string): Promise<T> {
    return json<T>(
      await guardedFetch(`${this.base}${path}`, { headers: { accept: "application/json" } }),
    );
  }

  async cancel(id: string): Promise<void> {
    await guardedFetch(`${this.base}/api/runs/${id}/cancel`, { method: "POST" });
  }

  /**
   * Streams the events of a run until it reaches a terminal state and resolves with the terminal
   * event. For browser runs, `spec` must be the run's spec: the pool executes its subtasks.
   */
  watch(
    id: string,
    listener: RunListener,
    opts: {
      execute?: { spec: ProblemSpecInput; solver?: "real" | "demo"; poolSize?: number };
      /** Called when a result could not be delivered / was rejected (never silently ignored). */
      onWarning?: (message: string) => void;
    } = {},
  ): Promise<RunEvent> {
    const exec = opts.execute;
    const spec = exec ? ProblemSpecSchema.parse(exec.spec) : undefined;
    if (exec && spec) this.pool ??= new SubtaskPool(exec.poolSize ?? defaultPoolSize());
    return new Promise<RunEvent>((resolve, reject) => {
      let retries = 0;
      const open = (): void => {
        const proto = location.protocol === "https:" ? "wss" : "ws";
        const host = this.base ? new URL(this.base).host : location.host;
        const ws = new WebSocket(`${proto}://${host}/api/runs/${id}/ws?since=${this.lastSeq}`);
        this.ws = ws;
        ws.onmessage = (m) => {
          const e = JSON.parse(String(m.data)) as
            | RunEvent
            | { type: "hello"; status: string; lastSeq: number };
          if (e.type === "hello") {
            listener(e);
            return;
          }
          const ev = e as RunEvent;
          if (ev.seq <= this.lastSeq) return;
          this.lastSeq = ev.seq;
          retries = 0;
          listener(ev);
          if (ev.type === "browser.work" && exec && spec) {
            for (const task of ev.tasks)
              void this.execute(id, spec, exec.solver ?? "real", task, opts.onWarning);
          }
          if (TERMINAL.has(ev.type)) {
            this.closed = true;
            ws.close(1000);
            resolve(ev);
          }
        };
        ws.onclose = (ev) => {
          if (this.closed) return;
          // A refused handshake (e.g. an expired Cloudflare challenge) looks like any other lost socket: ask the API.
          if (ev.code !== 1000) probeForChallenge(this.base);
          if (++retries > 8) reject(new Error("event stream lost"));
          else setTimeout(open, Math.min(2000, 200 * retries));
        };
      };
      open();
    });
  }

  private async execute(
    runId: string,
    spec: ReturnType<typeof ProblemSpecSchema.parse>,
    solver: "real" | "demo",
    task: BrowserTask,
    warn?: (message: string) => void,
  ): Promise<void> {
    let res: BrowserTaskResult;
    try {
      const out = await (this.pool as SubtaskPool).run({
        spec,
        method: task.method as never,
        params: task.params as never,
        subtask: task.subtask as never,
        iteration: task.iteration,
        attempt: task.attempt,
        solver,
        ...(task.maxNodeSteps === undefined ? {} : { maxNodeSteps: task.maxNodeSteps }),
      });
      res = {
        ticket: task.ticket,
        ok: true,
        result: compactResult(out.result),
        wallMs: out.wallMs,
        resource: out.resource,
      };
    } catch (e) {
      res = { ticket: task.ticket, ok: false, error: e instanceof Error ? e.message : String(e) };
    }
    // Results go over HTTP (reliable, no size limit worries); the socket stays a one-way event feed.
    await this.postResult(runId, res, warn);
  }

  /**
   * Delivers a task result. Network errors, 429 and 5xx are retried with back-off; 410 (the ticket
   * expired, the coordinator moved on) is final and quiet; any other non-2xx is surfaced through
   * `warn` and reported to the coordinator as `undeliverable`, so it computes the task on the edge
   * at once instead of waiting for its timeout.
   */
  private async postResult(
    runId: string,
    res: BrowserTaskResult,
    warn?: (message: string) => void,
  ): Promise<void> {
    const url = `${this.base}/api/runs/${runId}/subtasks`;
    for (let attempt = 0; attempt < 4; attempt++) {
      try {
        const r = await guardedFetch(url, {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify(res),
        });
        if (r.ok || r.status === 410) return;
        if (r.status !== 429 && r.status < 500) {
          warn?.(`result of ${res.ticket} rejected by the server: HTTP ${r.status}`);
          if (res.ok) {
            await this.postResult(
              runId,
              { ticket: res.ticket, ok: false, error: "undeliverable" },
              warn,
            );
          }
          return;
        }
      } catch {
        /* network error: retry */
      }
      await new Promise((r) => setTimeout(r, 200 * 2 ** attempt));
    }
    warn?.(`result of ${res.ticket} could not be delivered`);
  }

  dispose(): void {
    this.closed = true;
    this.ws?.close(1000);
    this.pool?.dispose();
  }
}
