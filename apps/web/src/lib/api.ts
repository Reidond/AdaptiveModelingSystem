import type { ProblemCatalogEntry } from "@ams/core";
import type { ApiErrorBody, HealthResponse } from "../../shared/api.ts";

export class ApiError extends Error {
  constructor(
    readonly status: number,
    readonly body: ApiErrorBody | undefined,
  ) {
    super(body?.error.message ?? `HTTP ${status}`);
  }
}

async function request<T>(path: string, init?: RequestInit): Promise<T> {
  const res = await fetch(path, { headers: { accept: "application/json" }, ...init });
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

export const api = {
  health: () => request<HealthResponse>("/api/health"),
  problems: () => request<ProblemCatalogEntry[]>("/api/meta/problems"),
  validate: (spec: unknown) =>
    request<{ valid: true; spec: unknown }>("/api/validate", {
      method: "POST",
      headers: { "content-type": "application/json", accept: "application/json" },
      body: JSON.stringify(spec),
    }),
};
