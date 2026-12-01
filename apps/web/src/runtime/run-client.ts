/**
 * Typed client of the runs API for the UI (M4) and the debug page: creates runs, streams their
 * events over WebSocket, and — for `execution: "browser"` — executes the coordinator's subtasks in
 * the Web Worker pool and posts the results back.
 */
import type { ProblemSpecInput } from "@ams/core";
import { ProblemSpecSchema } from "@ams/core";
import type {
  ApiErrorBody,
  BrowserTask,
  BrowserTaskResult,
  RunEvent,
  RunOptions,
} from "../../shared/api.ts";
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
    const res = await fetch(`${this.base}/api/runs`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ spec, options, ...(opts.title ? { title: opts.title } : {}) }),
    });
    return json<CreatedRun>(res);
  }

  async get<T = unknown>(path: string): Promise<T> {
    return json<T>(await fetch(`${this.base}${path}`, { headers: { accept: "application/json" } }));
  }

  async cancel(id: string): Promise<void> {
    await fetch(`${this.base}/api/runs/${id}/cancel`, { method: "POST" });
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
              void this.execute(id, ws, spec, exec.solver ?? "real", task);
          }
          if (TERMINAL.has(ev.type)) {
            this.closed = true;
            ws.close(1000);
            resolve(ev);
          }
        };
        ws.onclose = () => {
          if (this.closed) return;
          if (++retries > 8) reject(new Error("event stream lost"));
          else setTimeout(open, Math.min(2000, 200 * retries));
        };
      };
      open();
    });
  }

  private async execute(
    runId: string,
    ws: WebSocket,
    spec: ReturnType<typeof ProblemSpecSchema.parse>,
    solver: "real" | "demo",
    task: BrowserTask,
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
      });
      res = {
        ticket: task.ticket,
        ok: true,
        result: out.result,
        wallMs: out.wallMs,
        resource: out.resource,
      };
    } catch (e) {
      res = { ticket: task.ticket, ok: false, error: e instanceof Error ? e.message : String(e) };
    }
    // Results go over HTTP (reliable, no size limit worries); the socket stays a one-way event feed.
    try {
      await fetch(`${this.base}/api/runs/${runId}/subtasks`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(res),
      });
    } catch {
      /* the coordinator times the task out and computes it on the edge */
    }
    void ws;
  }

  dispose(): void {
    this.closed = true;
    this.ws?.close(1000);
    this.pool?.dispose();
  }
}
