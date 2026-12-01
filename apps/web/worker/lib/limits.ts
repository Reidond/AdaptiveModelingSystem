/**
 * Abuse protection for the public deployment: server-side caps on problem size and iterations,
 * and limits on concurrently active runs (global and per client).
 *
 * Every parameter that sizes an allocation or a loop is bounded here, per problem (grid and cell
 * counts, time steps, node-steps, array lengths, field maps). Caps are chosen so that one subtask
 * stays far below the Worker memory (128 MB) and CPU limit set in `cloudflare.config.ts`, and a
 * whole run finishes in seconds to a few minutes. Caps are checked on the *normalized* spec
 * (defaults applied) by every endpoint that accepts a spec.
 */
import { buildProblemModel, hReference, nodesFor, type ProblemSpec } from "@ams/core";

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
  /** Largest accepted JSON request body (bytes). */
  bodyBytes: 64 * 1024,
  /**
   * Largest accepted subtask result posted by a browser pool (bytes): sized from the accepted
   * problem caps — a P4 grid of 70 000 nodes serializes to ≈ 1.5 MB of JSON as a field. The
   * browser client additionally drops series/fields (the coordinator only needs scalars).
   */
  subtaskResultBytes: 4 * 1024 * 1024,
} as const;

export interface LimitIssue {
  path: string;
  code: "limit_exceeded";
  message: string;
}

/** Collects violated caps; a NaN/∞ value always violates. */
class Caps {
  readonly issues: LimitIssue[] = [];

  /** `value ≤ max`. */
  atMost(path: string, value: number, max: number, what: string): void {
    if (value <= max) return;
    const shown = Number.isFinite(value) ? Math.round(value * 1000) / 1000 : "∞";
    this.issues.push({
      path,
      code: "limit_exceeded",
      message: `${what} = ${shown} exceeds the public limit ${max}`,
    });
  }

  /** `value ≥ min` (for step sizes / widths whose reciprocal sizes an allocation). */
  atLeast(path: string, value: number, min: number, what: string): void {
    if (value >= min) return;
    this.issues.push({
      path,
      code: "limit_exceeded",
      message: `${what} = ${value} is below the public minimum ${min}`,
    });
  }
}

/** Work-size caps per problem (values are read from the normalized spec, defaults applied). */
function collect(spec: ProblemSpec, c: Caps): void {
  switch (spec.problem) {
    case "P1": {
      const p = spec.params;
      const len = p.domain[1] - p.domain[0];
      const tEnd = Math.max(...p.times);
      const cells = len / p.uniform.h;
      const finest = len / p.adaptive.hMin; // dyadic refinement can reach this many cells
      // The explicit scheme is clamped to the CFL limit, so the effective step can be smaller.
      const hSmall = Math.min(p.uniform.h, p.adaptive.hMin);
      const dtEff = Math.min(p.uniform.dt, (0.45 * hSmall * hSmall) / p.D);
      const steps = tEnd / dtEff;
      c.atMost("params.times", p.times.length, 50, "report times");
      c.atMost("params.probes", p.probes.length, 200, "probe points");
      c.atMost("params.uniform.h", cells, 4000, "uniform cells (domain/h)");
      c.atMost("params.adaptive.hMin", finest, 8000, "finest adaptive cells (domain/hMin)");
      c.atMost("params.uniform.dt", steps, 40_000, "time steps (T/dt)");
      c.atMost("params", Math.max(cells, finest) * steps, 6e7, "node-steps");
      c.atMost("params.D", p.D, 100, "diffusion coefficient D");
      break;
    }
    case "P2": {
      const p = spec.params;
      const len = p.domain[1] - p.domain[0];
      const hMin = Math.min(...p.uniformSteps, p.hMin);
      const cells = len / hMin;
      const dtEff = p.scheme === "explicit" ? Math.min(p.dt, (0.45 * hMin * hMin) / p.D) : p.dt;
      const steps = p.T / dtEff;
      c.atMost("params.uniformSteps", p.uniformSteps.length, 8, "uniform grids");
      c.atMost("params.uniformSteps", cells, 8000, "cells (domain/h)");
      c.atMost("params.dt", steps, 40_000, "time steps (T/dt)");
      c.atMost("params", cells * steps, 6e7, "node-steps");
      // The spectral reference sums ≈ 10/(π·width) Fourier modes.
      c.atLeast("params.bump.width", p.bump.width, 0.004, "bump width");
      c.atMost("params.D", p.D, 100, "diffusion coefficient D");
      break;
    }
    case "P3": {
      const p = spec.params;
      const finestCells = p.coarseNodes * 2 ** p.adaptive.levels;
      const maxCells = Math.max(p.referenceNodes, p.coarseNodes, p.uniformNodes ?? 0, finestCells);
      c.atMost("params.referenceNodes", p.referenceNodes, 8192, "reference cells");
      // Also sizes the reference boundary-trace table (rows × (coarseNodes + 1)).
      c.atMost("params.coarseNodes", p.coarseNodes, 4096, "coarse cells");
      c.atMost("params.uniformNodes", p.uniformNodes ?? 0, 8192, "uniform cells");
      c.atMost("params.adaptive.levels", finestCells, 32_768, "finest adaptive cells");
      c.atMost("params.steps", p.steps, 5000, "time steps");
      c.atMost("params", maxCells * p.steps, 2.5e7, "node-steps");
      c.atMost("params.pulse.centers", p.pulse.centers.length, 20, "pulse centres");
      c.atMost(
        "params.noise.correlationLength",
        Math.max(4, Math.ceil((7 * p.length) / (2 * Math.PI * p.noise.correlationLength))),
        2000,
        "noise Fourier modes",
      );
      // Physical coefficients that drive the stability-limited step τ (see `modelWork`).
      c.atMost("params.contrast", p.contrast, 1e6, "conductivity contrast");
      c.atMost("params.kScale", p.kScale, 1, "conductivity scale k₀");
      c.atMost("params.noise.sigma", p.noise.sigma, 3, "log-conductivity spread σ");
      break;
    }
    case "P4": {
      const p = spec.params;
      const tEnd = Math.max(...p.times);
      const aspect = Math.max(p.Lx, p.Ly) / Math.min(p.Lx, p.Ly);
      const gridMax = Math.max(p.grid, p.adaptive.startGrid * 2 ** p.adaptive.maxDoublings);
      c.atMost("params.times", p.times.length, 20, "report times");
      c.atMost("params.times", tEnd, 5, "final report time");
      c.atMost("params.Lx", aspect, 10, "rectangle aspect ratio");
      c.atMost("params.c", p.c, 1e4, "wave speed c");
      c.atMost("params.gamma", p.gamma, 1e6, "damping γ");
      // e^{γT/2} must stay far from the double range (the over-damped amplitude uses it).
      c.atMost("params.gamma", (p.gamma * tEnd) / 2, 500, "damping exponent γ·T/2");
      // The largest grid the system may use must still resolve the initial mode (≥ 4 points per
      // half-wavelength; the engine itself insists on 6): otherwise no strategy can be accurate.
      c.atLeast(
        "params.mode",
        Math.min(gridMax / p.mode.m, (gridMax * p.Ly) / p.Lx / p.mode.n),
        4,
        "grid points per half-wavelength of the mode at the largest grid",
      );
      c.atMost("params.grid", p.grid, 128, "grid intervals per axis");
      c.atMost("params.adaptive.maxDoublings", gridMax, 256, "largest adaptive grid");
      for (const n of new Set([p.grid, gridMax])) {
        const ny = Math.max(2, Math.round((n * p.Ly) / p.Lx));
        const hx = p.Lx / n;
        const hy = p.Ly / ny;
        const nodes = (n + 1) * (ny + 1);
        // leapfrog: Δt = courant·CFL, so steps = T·c·√(1/hx²+1/hy²)/courant
        const steps = (tEnd * p.c * Math.sqrt(1 / (hx * hx) + 1 / (hy * hy))) / p.courant;
        c.atMost("params.grid", nodes, 70_000, "grid nodes");
        c.atMost("params.c", steps, 20_000, "time steps");
        c.atMost("params", nodes * steps, 1e8, "node-steps");
      }
      break;
    }
    case "P5": {
      const p = spec.params;
      const nz = p.layers.length * p.depthPointsPerLayer;
      c.atMost("params.samples", p.samples, 4001, "wavelength samples");
      c.atMost("params.referenceSamples", p.referenceSamples, 20_001, "reference samples");
      c.atMost("params.layers", p.layers.length, 40, "layers");
      c.atMost("params.depthPointsPerLayer", p.depthPointsPerLayer, 400, "depth points per layer");
      // |E(z, λ)| field map: samples × (layers × depth points) numbers.
      c.atMost("params.samples", p.samples * nz, 4e6, "field-map entries (samples × depth points)");
      c.atMost(
        "params.referenceSamples",
        p.referenceSamples * p.layers.length,
        1e6,
        "reference transfer-matrix evaluations (samples × layers)",
      );
      c.atMost("params.adaptive.maxPoints", p.adaptive.maxPoints, 8001, "adaptive sample points");
      c.atMost("params.harmonics", p.harmonics, 100, "Fourier harmonics");
      // Optical constants: outside these ranges the transfer-matrix products overflow to ∞/NaN
      // (cosh of 2π·k·d/λ exceeds 1.8·10³⁰⁸ at ≈ 710), which no result may be built on.
      const [lam0, lam1] = p.lambda;
      c.atLeast("params.lambda", lam0, 10, "shortest wavelength (nm)");
      c.atMost("params.lambda", lam1, 1e5, "longest wavelength (nm)");
      c.atLeast("params.nIncident", p.nIncident, 0.01, "incident index n");
      c.atMost("params.nIncident", p.nIncident, 100, "incident index n");
      c.atLeast("params.nSubstrate", p.nSubstrate, 0.01, "substrate index n");
      c.atMost("params.nSubstrate", p.nSubstrate, 100, "substrate index n");
      c.atMost("params.kSubstrate", p.kSubstrate, 100, "substrate extinction κ");
      const ns = p.layers.map((l) => l.n);
      const ds = p.layers.map((l) => l.d);
      c.atLeast("params.layers", Math.min(...ns), 0.01, "layer index n");
      c.atMost("params.layers", Math.max(...ns), 100, "layer index n");
      c.atLeast("params.layers", Math.min(...ds), 0.01, "layer thickness (nm)");
      c.atMost("params.layers", Math.max(...ds), 1e5, "layer thickness (nm)");
      c.atMost(
        "params.layers",
        Math.max(...p.layers.map((l) => l.k ?? 0)),
        100,
        "layer extinction κ",
      );
      c.atMost(
        "params.layers",
        Math.max(...p.layers.map((l) => (2 * Math.PI * (l.k ?? 0) * l.d) / lam0)),
        300,
        "optical depth 2π·κ·d/λ of a layer",
      );
      break;
    }
    case "P6": {
      const p = spec.params;
      c.atMost("params.subtasks", p.subtasks, 400, "subtasks");
      c.atMost("params.mesh", p.mesh, 1000, "mesh points per axis");
      c.atMost("params.processors", p.processors.length, 12, "processor counts");
      c.atMost("params.processors", Math.max(...p.processors), 256, "virtual processors");
      break;
    }
  }
}

/**
 * Work of the *generated* discretization: the analyzer derives its own time step τ(h) from the
 * stability limit (P1/P2: 0.4h²/D, P3: CFL on k_max or one step per two cells, P4: 0.7h/(c√2)) and
 * the subtask solvers run with that Θ.τ, whatever user parameters were set. So the steps and
 * node-steps of the reference mesh — nodes(h_ref) × T/τ(h_ref) — are checked here from the
 * analyzer's own model; finer meshes the Decision Engine might try are bounded again right before
 * dispatch (`workBudget` of the adaptive loop and `SolveContext.maxNodeSteps` in the solvers).
 */
function modelWork(spec: ProblemSpec, c: Caps): void {
  if (spec.problem === "P5" || spec.problem === "P6") return; // not time stepped by us
  const path =
    spec.problem === "P3"
      ? spec.params.scheme === "explicit"
        ? "params.scheme"
        : "params.contrast"
      : spec.problem === "P4"
        ? "params.c"
        : "params.D";
  const model = buildProblemModel(spec);
  if (!model.timeDependent) return;
  const href = hReference(model);
  const tau = model.tau(href);
  if (tau === undefined) return;
  const steps = model.horizon / tau;
  c.atMost(path, steps, 2e6, "time steps T/τ of the stability-limited step");
  c.atMost(path, nodesFor(model, href) * steps, 5e8, "reference-mesh node-steps (nodes × T/τ)");
}

/** Caps violated by a spec (empty = accepted). The paths are the spec's own parameter paths. */
export function checkSpecLimits(spec: ProblemSpec): LimitIssue[] {
  const c = new Caps();
  collect(spec, c);
  // Only when the plain caps passed: the analyzer must not be fed absurd sizes.
  if (c.issues.length === 0) modelWork(spec, c);
  c.atLeast("tolerance", spec.tolerance, 1e-9, "tolerance");
  return c.issues;
}
