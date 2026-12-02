import type { MethodCatalogEntry, ProblemCatalogEntry } from "@ams/core";
import type {
  AnalyzeResponse,
  ApiErrorBody,
  DecideResponse,
  ExecutionMode,
  ExperimentIndexResponse,
  ExperimentResponse,
  HealthResponse,
  IterationsResponse,
  KbListResponse,
  KbNeighboursResponse,
  KbRecordResponse,
  ModelDetail,
  ModelsListResponse,
  RunCreated,
  RunDetail,
  RunEvent,
  RunListResponse,
  RunOptions,
  RunResultResponse,
  SolverMode,
  TrainingStatus,
  TrainStarted,
} from "../../shared/api.ts";

import { guardedFetch } from "./challenge.ts";

export class ApiError extends Error {
  constructor(
    readonly status: number,
    readonly body: ApiErrorBody | undefined,
  ) {
    super(body?.error.message ?? `HTTP ${status}`);
  }

  get code(): string | undefined {
    return this.body?.error.code;
  }

  /** Validation issues keyed by dotted path (`params.D`), for showing messages next to form fields. */
  get issues(): { path: string; code: string; message: string }[] {
    return this.body?.error.issues ?? [];
  }
}

async function request<T>(path: string, init?: RequestInit): Promise<T> {
  const res = await guardedFetch(path, { headers: { accept: "application/json" }, ...init });
  const text = await res.text();
  let json: unknown;
  try {
    json = text ? JSON.parse(text) : undefined;
  } catch {
    json = undefined;
  }
  if (!res.ok) throw new ApiError(res.status, json as ApiErrorBody | undefined);
  return json as T;
}

const JSON_HEADERS = { "content-type": "application/json", accept: "application/json" } as const;

const post = <T>(path: string, body: unknown, headers: Record<string, string> = {}) =>
  request<T>(path, {
    method: "POST",
    headers: { ...JSON_HEADERS, ...headers },
    body: JSON.stringify(body),
  });

export interface PreviewOptions {
  execution?: ExecutionMode;
  solver?: SolverMode;
  workers?: number;
}

const qs = (o: Record<string, string | number | boolean | undefined>): string => {
  const p = new URLSearchParams();
  for (const [k, v] of Object.entries(o)) if (v !== undefined && v !== "") p.set(k, String(v));
  const s = p.toString();
  return s ? `?${s}` : "";
};

export const api = {
  health: () => request<HealthResponse>("/api/health"),
  problems: () => request<ProblemCatalogEntry[]>("/api/meta/problems"),
  methods: () => request<MethodCatalogEntry[]>("/api/meta/methods"),
  /** Named ProblemSpec inputs, e.g. `thesis-dashboard-example` (the Д1 demo task). */
  fixtures: () => request<Record<string, unknown>>("/api/meta/fixtures"),
  validate: (spec: unknown) => post<{ valid: true; spec: unknown }>("/api/validate", spec),

  analyze: (spec: unknown, o: PreviewOptions = {}) =>
    post<AnalyzeResponse>(
      `/api/analyze${qs({ execution: o.execution, solver: o.solver, workers: o.workers })}`,
      spec,
    ),
  decide: (
    spec: unknown,
    o: PreviewOptions & { weights?: RunOptions["weights"]; top?: number } = {},
  ) =>
    post<DecideResponse>("/api/decide", {
      spec,
      ...(o.weights ? { weights: o.weights } : {}),
      ...(o.top ? { top: o.top } : {}),
      ...(o.execution ? { execution: o.execution } : {}),
      ...(o.solver ? { solver: o.solver } : {}),
      ...(o.workers ? { browserWorkers: o.workers } : {}),
    }),

  runs: (o: { limit?: number; before?: number; status?: string } = {}) =>
    request<RunListResponse>(`/api/runs${qs(o)}`),
  run: (id: string) => request<RunDetail>(`/api/runs/${id}`),
  iterations: (id: string) => request<IterationsResponse>(`/api/runs/${id}/iterations`),
  runEvents: (id: string) =>
    request<{ runId: string; status: string; events: RunEvent[] }>(`/api/runs/${id}/events`),
  runResult: (id: string) => request<RunResultResponse>(`/api/runs/${id}/result`),
  createRun: (body: { spec: unknown; options?: Partial<RunOptions>; title?: string }) =>
    post<RunCreated>("/api/runs", body),
  cancelRun: (id: string) =>
    request<{ id: string; status: string }>(`/api/runs/${id}/cancel`, { method: "POST" }),

  /** `after`: only the records newer than `<createdAt>:<id>` (the live probe; see `GET /api/kb`). */
  kb: (o: { limit?: number; cursor?: string; after?: string; problem?: string } = {}) =>
    request<KbListResponse>(`/api/kb${qs(o)}`),
  kbRecord: (id: string) => request<KbRecordResponse>(`/api/kb/${encodeURIComponent(id)}`),
  kbNeighbours: (body: {
    spec?: unknown;
    features?: unknown;
    problem?: string;
    k?: number;
    execution?: ExecutionMode;
  }) => post<KbNeighboursResponse>("/api/kb/neighbours", body),

  experiments: () => request<ExperimentIndexResponse>("/api/experiments"),
  experiment: (id: string, o: { refresh?: boolean; full?: boolean; repeat?: number } = {}) =>
    request<ExperimentResponse>(
      `/api/experiments/${id}${qs({ refresh: o.refresh ? 1 : undefined, full: o.full ? 1 : undefined, repeat: o.repeat })}`,
    ),

  models: (kind?: string) => request<ModelsListResponse>(`/api/models${qs({ kind })}`),
  model: (id: string) => request<ModelDetail>(`/api/models/${encodeURIComponent(id)}`),
  activeModels: () => request<{ active: Record<string, unknown> }>("/api/models/active"),
  training: (runId: string) => request<TrainingStatus>(`/api/training/${runId}`),
  /** Admin: starts the training Workflow (the token is sent as a bearer token, never stored by the client lib). */
  train: (token: string, body: Record<string, unknown>) =>
    post<TrainStarted>("/api/models/train", body, { authorization: `Bearer ${token}` }),
  activateModel: (token: string, id: string) =>
    request<{ id: string; active: boolean }>(`/api/models/${encodeURIComponent(id)}/activate`, {
      method: "POST",
      headers: { authorization: `Bearer ${token}`, accept: "application/json" },
    }),
};
