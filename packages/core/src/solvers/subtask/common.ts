/**
 * Shared plumbing of the per-subtask solvers (M3a).
 *
 * One-way, non-iterative domain decomposition with reference interface data: a subtask solves only
 * its own subdomain Ω_i, with its own h / τ, taking the Dirichlet data on ∂Ω_i (and the initial
 * data) from the problem's reference solution. Subtasks therefore never exchange halos and are
 * embarrassingly parallel. Every subtask reports its contribution to the global relative L2 error
 * (a fraction),
 *
 *     error_i = RMS_{Ω_i}(u_num − u_ref) / RMS_Ω(u_ref),        area_i = |Ω_i| / |Ω|,
 *
 * so the area-weighted L2 aggregation of `SimpleResultAggregator`,
 * Σ area_i·error_i² = (1/|Ω|)∫_Ω e² / RMS_Ω(u_ref)² = (‖e‖₂/‖u_ref‖₂)², is the global relative L2
 * error (exactly for a single report time; an upper bound for P1's max over report times).
 */
import type { ModelResult } from "../../control.ts";
import type { MethodId, MethodParams } from "../../domain.ts";
import { METHOD_PROFILES } from "../../intelligence/methods.ts";
import type { SubtaskSolveContext } from "../../intelligence/solver-registry.ts";
import type { ProblemId, ProblemSpec } from "../../problems.ts";
import type { Subtask } from "../../strategy.ts";
import { SolverInputError } from "../runtime.ts";

/** Where the interface data / the error norm of a problem come from (`meta.reference`). */
export type ReferenceKind = "analytic" | "spectral" | "fine-grid" | "dense-scan";

/** Everything a per-problem subtask solver needs. */
export interface SubtaskRequest {
  method: MethodId;
  params: MethodParams;
  subtask: Subtask;
  ctx: SubtaskSolveContext;
}

/** Smallest wall time reported (ms): a floor for clocks coarser than the work (Workers freeze time). */
const MIN_WALL_MS = 1e-6;

/** Methods that adapt their mesh (the others run on a uniform mesh). */
export function isAdaptiveMethod(method: MethodId): boolean {
  return METHOD_PROFILES[method].adaptivity > 0;
}

/** Bytes of state per node of a method (the same numbers the decomposition's memory estimate uses). */
export function memoryMB(method: MethodId, nodes: number): number {
  return (nodes * METHOD_PROFILES[method].bytesPerNode) / 1e6;
}

/** Replaces NaN/±∞ (a blown-up run) with the largest finite number so results stay serialisable. */
export function finite(x: number): number {
  return Number.isFinite(x) ? x : Number.MAX_VALUE;
}

/** The subtask's own step: the explicit Θ.h, else the one the subtask was planned with. */
export function stepOf(req: SubtaskRequest, fallback: number): number {
  const h = req.params.h ?? req.subtask.params.h ?? fallback;
  if (!(h > 0) || !Number.isFinite(h)) throw new SolverInputError(`invalid space step h = ${h}`);
  return h;
}

/** The subtask's time step Θ.τ (explicit, else planned), else `fallback`. */
export function tauOf(req: SubtaskRequest, fallback: number): number {
  const tau = req.params.tau ?? req.subtask.params.tau ?? fallback;
  if (!(tau > 0) || !Number.isFinite(tau))
    throw new SolverInputError(`invalid time step τ = ${tau}`);
  return tau;
}

/** Tolerance ε the subtask works towards (Θ.ε, else the spec's). */
export function epsilonOf(req: SubtaskRequest, spec: ProblemSpec): number {
  return req.params.epsilon ?? req.subtask.params.epsilon ?? spec.tolerance;
}

/**
 * The subtask's box per axis, clipped to the domain. A subtask without a subdomain (setup /
 * aggregate nodes never reach a solver; a direct call may omit it) covers the whole domain.
 */
export function boxOf(
  subtask: Subtask,
  domain: readonly (readonly [number, number])[],
): [number, number][] {
  return domain.map(([dlo, dhi], axis) => {
    const given = subtask.subdomain?.[axis];
    const lo = Math.max(dlo, given?.[0] ?? dlo);
    const hi = Math.min(dhi, given?.[1] ?? dhi);
    if (!(hi > lo)) {
      throw new SolverInputError(
        `subtask ${subtask.id}: subdomain [${given?.[0]}, ${given?.[1]}] on axis ${axis} does not intersect the domain [${dlo}, ${dhi}]`,
      );
    }
    return [lo, hi];
  });
}

/** The subtask's interval on a 1D domain [lo, hi] (see {@link boxOf}). */
export function intervalOf(subtask: Subtask, lo: number, hi: number): [number, number] {
  return boxOf(subtask, [[lo, hi]])[0] as [number, number];
}

/** Midpoints of `m` equal cells of [a, b]. */
export function midpoints(a: number, b: number, m: number): Float64Array {
  const out = new Float64Array(m);
  const dx = (b - a) / m;
  for (let k = 0; k < m; k++) out[k] = a + (k + 0.5) * dx;
  return out;
}

/** Quadrature points of a subinterval: the global density `globalCount / total` (at least 8 cells). */
export function quadratureCount(globalCount: number, length: number, total: number): number {
  return Math.max(8, Math.round((globalCount * length) / total));
}

/** Mean of (a_k − b_k)². */
export function meanSquareDiff(a: ArrayLike<number>, b: ArrayLike<number>): number {
  let s = 0;
  for (let k = 0; k < a.length; k++) {
    const d = (a[k] as number) - (b[k] as number);
    s += d * d;
  }
  return a.length > 0 ? s / a.length : 0;
}

/** Mean of a_k². */
export function meanSquare(a: ArrayLike<number>): number {
  let s = 0;
  for (let k = 0; k < a.length; k++) s += (a[k] as number) ** 2;
  return a.length > 0 ? s / a.length : 0;
}

/** Canonical JSON (sorted keys) used as cache key. */
export function stableStringify(value: unknown): string {
  if (value === null || typeof value !== "object") return JSON.stringify(value) ?? "null";
  if (Array.isArray(value)) return `[${value.map(stableStringify).join(",")}]`;
  const entries = Object.entries(value as Record<string, unknown>)
    .filter(([, v]) => v !== undefined)
    .sort(([p], [q]) => (p < q ? -1 : p > q ? 1 : 0));
  return `{${entries.map(([k, v]) => `${JSON.stringify(k)}:${stableStringify(v)}`).join(",")}}`;
}

/** Small least-recently-used cache (reference data is recomputed only when the spec changes). */
export class LruCache<V> {
  private readonly map = new Map<string, V>();

  constructor(private readonly capacity: number) {}

  get size(): number {
    return this.map.size;
  }

  getOrCreate(key: string, create: () => V): V {
    const hit = this.map.get(key);
    if (hit !== undefined) {
      this.map.delete(key);
      this.map.set(key, hit);
      return hit;
    }
    const value = create();
    this.map.set(key, value);
    while (this.map.size > this.capacity) {
      const oldest = this.map.keys().next().value;
      if (oldest === undefined) break;
      this.map.delete(oldest);
    }
    return value;
  }
}

/** Number of reference solutions kept per problem family in one isolate. */
export const REFERENCE_CACHE_SIZE = 4;

export interface SubtaskResultInput {
  problem: ProblemId;
  method: MethodId;
  subtask: Subtask;
  reference: ReferenceKind;
  wallMs: number;
  scalars: Record<string, number>;
  series?: ModelResult["series"];
  fields?: ModelResult["fields"];
  meta?: Record<string, unknown>;
}

/** Packs a subtask run into the `ModelResult` contract (`simulated: false`, `meta.solver: "real"`). */
export function subtaskResult(input: SubtaskResultInput): ModelResult {
  const scalars: Record<string, number> = {};
  // `error` stays raw: a NaN/∞ error must reach the solver wrapper, which rejects it — clamping it
  // to a large finite number (as `finite` does for the informational scalars) would let a broken
  // solve pass as a (terrible but valid) result.
  for (const [k, v] of Object.entries(input.scalars)) scalars[k] = k === "error" ? v : finite(v);
  return {
    problem: input.problem,
    method: input.method,
    scalars,
    series: input.series ?? [],
    fields: input.fields ?? [],
    wallTimeMs: Math.max(input.wallMs, MIN_WALL_MS),
    simulated: false,
    meta: {
      ...input.meta,
      subtask: input.subtask.id,
      solver: "real",
      reference: input.reference,
    },
  };
}
