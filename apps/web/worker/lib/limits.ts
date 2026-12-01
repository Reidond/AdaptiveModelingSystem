/**
 * Abuse protection for the public deployment: server-side caps on problem size and iterations,
 * and limits on concurrently active runs (global and per client).
 *
 * Caps are chosen so that one subtask stays far below the Worker CPU limit set in
 * `cloudflare.config.ts` and a whole run finishes in seconds to a few minutes.
 */
import type { ProblemSpec } from "@ams/core";

export const LIMITS = {
  /** Upper bound of `options.maxIterations`. */
  maxIterations: 12,
  defaultIterations: 8,
  /** Runs queued/running at once on the whole deployment, and per client (hashed IP). */
  activeRunsGlobal: 8,
  activeRunsPerClient: 2,
  /** A run whose heartbeat is older than this no longer counts as active (ms). */
  staleRunMs: 5 * 60_000,
  /** Largest browser pool a client may announce. */
  maxBrowserWorkers: 16,
  /** Fan-out width: concurrent subtask invocations per iteration (Workers allow 6 open connections). */
  edgeLanes: 4,
  /** Experiments: seconds of server time per request are bounded by the experiment definitions. */
  neighboursK: 20,
  pageSize: 100,
} as const;

export interface LimitIssue {
  path: string;
  code: "limit_exceeded";
  message: string;
}

interface Cap {
  path: string;
  value: number;
  max: number;
  what: string;
}

/** Work-size caps per problem (values are read from the normalized spec, defaults applied). */
function caps(spec: ProblemSpec): Cap[] {
  switch (spec.problem) {
    case "P1": {
      const p = spec.params;
      const tEnd = Math.max(...p.times);
      const cells = (p.domain[1] - p.domain[0]) / p.uniform.h;
      // The explicit scheme is clamped to the CFL limit, so the effective step can be smaller.
      const dtEff = Math.min(p.uniform.dt, (0.45 * p.uniform.h * p.uniform.h) / p.D);
      return [
        { path: "params.uniform.h", value: cells, max: 4000, what: "uniform cells (domain/h)" },
        { path: "params.uniform.dt", value: tEnd / dtEff, max: 40_000, what: "time steps (T/dt)" },
        { path: "params", value: (cells * tEnd) / dtEff, max: 6e7, what: "node-steps" },
      ];
    }
    case "P2": {
      const p = spec.params;
      const cells = 1 / Math.min(...p.uniformSteps, p.hMin);
      return [
        { path: "params.uniformSteps", value: cells, max: 4000, what: "cells (1/h)" },
        { path: "params.dt", value: p.T / p.dt, max: 40_000, what: "time steps (T/dt)" },
        { path: "params", value: cells * (p.T / p.dt), max: 6e7, what: "node-steps" },
      ];
    }
    case "P3": {
      const p = spec.params;
      return [
        {
          path: "params.referenceNodes",
          value: p.referenceNodes,
          max: 8192,
          what: "reference cells",
        },
        { path: "params.steps", value: p.steps, max: 5000, what: "time steps" },
        {
          path: "params",
          value: p.referenceNodes * p.steps,
          max: 2.5e7,
          what: "reference node-steps",
        },
      ];
    }
    case "P4": {
      const p = spec.params;
      const tEnd = Math.max(...p.times);
      return [
        { path: "params.grid", value: p.grid, max: 128, what: "grid intervals per axis" },
        { path: "params.times", value: tEnd, max: 5, what: "final report time" },
      ];
    }
    case "P5": {
      const p = spec.params;
      return [
        { path: "params.samples", value: p.samples, max: 4001, what: "wavelength samples" },
        {
          path: "params.referenceSamples",
          value: p.referenceSamples,
          max: 20_001,
          what: "reference samples",
        },
        { path: "params.layers", value: p.layers.length, max: 40, what: "layers" },
        {
          path: "params.depthPointsPerLayer",
          value: p.depthPointsPerLayer,
          max: 400,
          what: "depth points per layer",
        },
      ];
    }
    case "P6": {
      const p = spec.params;
      return [
        { path: "params.subtasks", value: p.subtasks, max: 400, what: "subtasks" },
        { path: "params.mesh", value: p.mesh, max: 1000, what: "mesh points per axis" },
        {
          path: "params.processors",
          value: Math.max(...p.processors),
          max: 256,
          what: "virtual processors",
        },
      ];
    }
  }
}

/** Caps violated by a spec (empty = accepted). The ids are the spec's own parameter paths. */
export function checkSpecLimits(spec: ProblemSpec): LimitIssue[] {
  const issues: LimitIssue[] = [];
  for (const c of caps(spec)) {
    if (!(c.value <= c.max)) {
      issues.push({
        path: c.path,
        code: "limit_exceeded",
        message: `${c.what} = ${Number.isFinite(c.value) ? Math.round(c.value) : "∞"} exceeds the public limit ${c.max}`,
      });
    }
  }
  if (spec.tolerance < 1e-9) {
    issues.push({
      path: "tolerance",
      code: "limit_exceeded",
      message: "tolerance below 1e-9 is not accepted",
    });
  }
  return issues;
}
