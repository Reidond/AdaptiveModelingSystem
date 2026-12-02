/** Pure helpers: what the three dashboard cards (thesis Д1) and the run page show, derived from a run + its iteration rows. */
import type { IterationRow } from "@ams/core";
import type { RunDetail, RunState } from "../../../shared/api.ts";
import { type ClockSource, iterationWork, rowClock } from "./clock.ts";

export const TERMINAL: ReadonlySet<RunState> = new Set<RunState>([
  "succeeded",
  "failed",
  "cancelled",
]);
export const isLive = (s: RunState | undefined): boolean => s !== undefined && !TERMINAL.has(s);

/** The latest iteration that produced a result. */
export function latestOk(rows: readonly IterationRow[]): IterationRow | undefined {
  for (let i = rows.length - 1; i >= 0; i--) {
    const r = rows[i];
    if (r && r.status === "ok") return r;
  }
  return undefined;
}

export interface TaskCard {
  problem: string;
  dimension: number | null;
  meshNodes: number | null;
  nonlinearity: number | null;
  coupling: number | null;
  heterogeneity: number | null;
  complexity: number | null;
  tier: "base" | "adaptive" | "intelligent" | null;
}

export interface StrategyCard {
  method: string;
  h: number;
  tau: number | null;
  epsilon: number | null;
  level: string;
  subtasks: number;
  resources: { id: string; units: number }[];
  threads: number;
  schedulerMode: string | null;
  source: string | null;
}

export interface ResultsCard {
  error: number | null;
  /** Where `timeMs` (the latest iteration's time) comes from: `untimed` readings are never shown as durations. */
  clock: ClockSource;
  /** Work done so far: Σ over the finished iterations of the mesh nodes they solved on. */
  workNodes: number;
  timeMs: number | null;
  wallMs: number | null;
  /** error ≤ ε (the accuracy criterion of E_dop). */
  converged: boolean | null;
  /** error / ε — below 1 once converged. */
  errorOverEpsilon: number | null;
  cpuPercent: number | null;
  /** `null` = unavailable (no WebGPU kernels): shown as n/a, never as a fake number. */
  gpuPercent: number | null;
  memoryMB: number | null;
  memoryPercent: number | null;
}

export interface RunCards {
  task: TaskCard;
  strategy: StrategyCard | null;
  results: ResultsCard | null;
}

const mean = (xs: number[]): number | null =>
  xs.length ? xs.reduce((a, b) => a + b, 0) / xs.length : null;

export function deriveCards(run: RunDetail, rows: readonly IterationRow[]): RunCards {
  const f = run.task.features;
  const st = run.summary?.task;
  const last = latestOk(rows);
  const eps = run.task.spec?.tolerance ?? run.strategy?.epsilon ?? null;

  const task: TaskCard = {
    problem: run.problem,
    dimension: f?.dimension ?? st?.dimension ?? null,
    meshNodes: last?.meshNodes ?? st?.meshNodes ?? (f ? Math.round(f.N) : null),
    nonlinearity: f?.nu ?? st?.nonlinearity ?? null,
    coupling: f?.coupling ?? st?.coupling ?? null,
    heterogeneity: f?.H ?? st?.heterogeneity ?? null,
    complexity: run.task.complexity ?? st?.complexity ?? null,
    tier: run.task.tier ?? st?.tier ?? null,
  };

  let strategy: StrategyCard | null = null;
  if (last) {
    strategy = {
      method: last.method,
      h: last.h,
      tau: last.tau ?? null,
      epsilon: eps,
      level: last.level,
      subtasks: last.subtasks,
      resources: last.resources,
      threads: last.threads,
      schedulerMode: last.schedulerMode,
      source: last.source,
    };
  } else if (run.strategy) {
    strategy = {
      method: run.strategy.method,
      h: run.strategy.h,
      tau: run.strategy.tau,
      epsilon: eps,
      level: run.strategy.level,
      subtasks: run.strategy.subtasks,
      resources: run.strategy.resources,
      threads: run.strategy.threads,
      schedulerMode: run.strategy.schedulerMode ?? null,
      source: null,
    };
  }

  let results: ResultsCard | null = null;
  if (last) {
    const cpu = Object.entries(last.utilization)
      .filter(([id]) => id.endsWith("cpu"))
      .map(([, v]) => v);
    const gpu = last.utilization["browser-gpu"];
    const finished = run.summary?.results;
    const ok = rows.filter((r) => r.status === "ok");
    results = {
      error: last.error,
      clock: rowClock(last, run),
      workNodes: ok.reduce((sum, r) => sum + iterationWork(r), 0),
      timeMs: last.timeMs,
      wallMs: last.execution?.wallMs ?? null,
      converged: last.criteria.error,
      errorOverEpsilon: last.error !== null && eps ? last.error / eps : null,
      cpuPercent: ((m) => (m === null ? null : m * 100))(mean(cpu)),
      gpuPercent: gpu === undefined ? null : gpu * 100,
      memoryMB: last.memoryMB,
      memoryPercent: finished?.memoryPercent ?? null,
    };
  }
  return { task, strategy, results };
}

/** Iterations are 0-based in the API; the UI (like the thesis figures) numbers them from 1. */
export const displayIteration = (k: number): number => k + 1;

/** Upserts a row by iteration index (WebSocket replay and HTTP can overlap). */
export function upsertRow(rows: readonly IterationRow[], row: IterationRow): IterationRow[] {
  const i = rows.findIndex((r) => r.iteration === row.iteration);
  if (i === -1) return [...rows, row].sort((a, b) => a.iteration - b.iteration);
  const next = rows.slice();
  next[i] = row;
  return next;
}

/** Resource ids used anywhere in the history, in first-seen order. */
export function resourceIds(rows: readonly IterationRow[]): string[] {
  const seen = new Set<string>();
  for (const r of rows) for (const id of Object.keys(r.utilization)) seen.add(id);
  return [...seen];
}

/** “edge-cpu×4 + browser-cpu×8” with localized resource names. */
export function resourcesText(
  resources: { id: string; units: number }[],
  name: (id: string) => string,
): string {
  return resources.map((r) => `${name(r.id)}×${r.units}`).join(" + ");
}
