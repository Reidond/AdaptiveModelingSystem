/**
 * FEM / AdaptiveFEM per-subtask solvers (M2c) for P1–P4, behind the same contract as the
 * finite-difference ones (`common.ts`): a subtask solves its own subdomain Ω_i with the Dirichlet
 * data of the problem's reference solution (analytic P1/P4, spectral P2, fine-grid P3) and reports
 * `scalars.error` = RMS_{Ω_i}(u − u_ref)/RMS_Ω(u_ref) with the *same* error definition and
 * quadrature as AdaptiveFDM (shared helpers), so the two families are directly comparable.
 *
 *  - P1, P2, P3: 1D linear Lagrange elements (`fem/fem1d.ts`), consistent mass (lumped as the
 *    Θ.mass option), θ-scheme time stepping (Crank–Nicolson with a Rannacher start by default),
 *    element-wise k(x) (the Galerkin-exact ∫k dx/h per element; harmonic mean when an interface cuts it).
 *  - P4: bilinear Q1 elements on the rectangle (`fem/q1.ts`), Newmark-β (average acceleration,
 *    consistent mass) or the explicit central difference (lumped mass) with mass-proportional damping γ.
 *  - AdaptiveFEM: h-refinement by an element residual / flux-jump estimator on the dyadic 2:1 graded
 *    mesh (P1–P3, re-meshed during the march with the thesis' η_th / η_low) or on dyadic strips of a
 *    tensor mesh (P4, solve → estimate → mark → refine until a Richardson-type estimate ≤ ε).
 */
import type { ModelResult } from "../../control.ts";
import type { MethodParams } from "../../domain.ts";
import type { ProblemSpec, ProblemSpecOf } from "../../problems.ts";
import { baseMesh, type DyadicSpec, uniformMesh } from "../diffusion.ts";
import {
  type FemAdaptConfig,
  FemEngine1D,
  type FemMass,
  type FemTimeScheme,
  marchFem,
} from "../fem/fem1d.ts";
import { boxRmsErrorGraded, type Q1Scheme, solveQ1Box } from "../fem/q1.ts";
import { gauss3 } from "../math.ts";
import { analyticP1, checkP1Inputs } from "../p1.ts";
import { P3_FINAL_SERIES, p3Pulse } from "../p3.ts";
import { analyticAmplitudeP4 } from "../p4.ts";
import { type KProfile, makeProfile } from "../profiles.ts";
import { checkpoint, clockOf, SolverInputError, timed } from "../runtime.ts";
import {
  boxOf,
  epsilonOf,
  intervalOf,
  isAdaptiveMethod,
  memoryMB,
  type SubtaskRequest,
  stepOf,
  subtaskResult,
  tauOf,
} from "./common.ts";
import { equalSteps, subdomainDyadic } from "./diffusion1d.ts";
import { relativeErrorsP1, type Snapshot } from "./p1.ts";
import { referenceP2, relativeErrorP2 } from "./p2.ts";
import { referenceP3, relativeErrorP3, traceBoundary } from "./p3.ts";
import { AMPLITUDE_FLOOR, pointsPerHalfWave, referenceRmsP4 } from "./p4.ts";

/** Candidate-method marker in `meta` so a consumer can tell the discretisation without the method id. */
const DISCRETISATION = "linear-lagrange-fem";

function massOf(req: SubtaskRequest, fallback: FemMass): FemMass {
  return req.params.mass ?? req.subtask.params.mass ?? fallback;
}

/**
 * The θ-scheme of a diffusion subtask. `leapfrog` (a wave scheme) falls back to the problem's own
 * scheme where AdaptiveFDM does the same (P2) and is rejected where it rejects it (P3).
 */
function timeSchemeOf(
  req: SubtaskRequest,
  fallback: FemTimeScheme,
  leapfrog: "fallback" | "reject" = "reject",
): FemTimeScheme {
  const s = req.params.scheme ?? req.subtask.params.scheme;
  if (s === undefined) return fallback;
  if (s === "leapfrog") {
    if (leapfrog === "fallback") return fallback;
    throw new SolverInputError("scheme 'leapfrog' is not defined for the diffusion problems P1–P3");
  }
  return s;
}

/**
 * Element conductivity of the linear element [x0, x1]: the Galerkin-exact k_e = (1/h)∫_e k dx
 * (3-point Gauss, 2 panels) for smooth k; an element cut by a material interface takes the
 * flux-consistent harmonic mean instead (the series resistance of the two layers). The arithmetic
 * mean is only first order there, and it makes AdaptiveFEM plateau on layered media whose
 * interfaces are not mesh nodes (P3 profile B).
 */
function elementConductivity(
  profile: Pick<KProfile, "k" | "interfaces" | "harmonic">,
  x0: number,
  x1: number,
): number {
  if (profile.interfaces.some((c) => c > x0 && c < x1)) return profile.harmonic(x0, x1);
  return gauss3(profile.k, x0, x1, 2) / (x1 - x0);
}

interface Diffusion1DProblem {
  a: number;
  b: number;
  conductivity: (x0: number, x1: number) => number;
  initial: (x: number) => number;
  /** Feature width of the initial function (quadrature panel size). */
  scale: number;
  bcLeft: (t: number) => number;
  bcRight: (t: number) => number;
  h: number;
  /** Adaptive: levels below the base cell, floor of the finest cell, thresholds, re-mesh period. */
  adaptive?: {
    levels: number;
    finestFloor?: number;
    remeshEvery: number;
    splitThreshold: number;
    mergeThreshold: number;
  };
  mass: FemMass;
  scheme: FemTimeScheme;
  dt: number;
  t0: number;
  T: number;
  snapshots?: readonly number[];
  onSnapshot?: (t: number, e: FemEngine1D) => void;
  ctx: SubtaskRequest["ctx"];
}

/** Builds the mesh, projects the initial data and marches; the shared core of P1–P3. */
function runFem1D(c: Diffusion1DProblem) {
  const engine = new FemEngine1D({ conductivity: c.conductivity, mass: c.mass });
  engine.bcLeft = c.bcLeft;
  engine.bcRight = c.bcRight;
  let grid: Record<string, unknown> = {};
  let adapt: FemAdaptConfig | undefined;
  const run = timed(c.ctx, () => {
    if (c.adaptive) {
      const ad = c.adaptive;
      const dspec: DyadicSpec = subdomainDyadic(c.a, c.b, c.h, ad.levels, ad.finestFloor);
      engine.setMesh(baseMesh(dspec), new Float64Array(dspec.baseCells + 1));
      adapt = {
        spec: dspec,
        every: ad.remeshEvery,
        splitThreshold: ad.splitThreshold,
        mergeThreshold: ad.mergeThreshold,
        initial: c.initial,
        scale: c.scale,
      };
      grid = {
        kind: "adaptive-dyadic",
        baseCells: dspec.baseCells,
        maxLevel: dspec.maxLevel,
        dxBase: dspec.dxBase,
        dxFinest: dspec.dxFinest,
        indicator: "residual+flux-jump",
        splitThreshold: ad.splitThreshold,
        mergeThreshold: ad.mergeThreshold,
        remeshEvery: ad.remeshEvery,
      };
    } else {
      const cells = Math.max(2, Math.round((c.b - c.a) / c.h));
      engine.setMesh(uniformMesh(c.a, c.b, cells), new Float64Array(cells + 1));
      grid = { kind: "uniform", cells, h: (c.b - c.a) / cells };
    }
    engine.time = c.t0;
    engine.project(c.initial, c.scale, c.t0);
    return marchFem(engine, {
      t0: c.t0,
      T: c.T,
      scheme: c.scheme,
      dt: c.dt,
      rannacher: c.scheme === "crank-nicolson",
      ...(c.snapshots ? { snapshots: c.snapshots } : {}),
      ...(c.onSnapshot ? { onSnapshot: c.onSnapshot } : {}),
      ...(adapt ? { adapt } : {}),
      ctx: c.ctx,
    });
  });
  return { engine, stats: run.value, wallMs: run.ms, grid };
}

function femScalars(req: SubtaskRequest, run: ReturnType<typeof runFem1D>): Record<string, number> {
  const { engine, stats } = run;
  return {
    nodes: engine.nodes,
    steps: stats.steps,
    nodeSteps: stats.nodeSteps,
    memoryMB: memoryMB(req.method, stats.nodesMax),
    meshHMin: stats.dxMin,
    meshHMax: stats.dxMax,
    dtMax: stats.dtMax,
    remeshes: stats.remeshes,
    etaMax: stats.etaMax,
  };
}

// ───────────────────────────── P1 ─────────────────────────────

function solveP1Fem(spec: ProblemSpecOf<"P1">, req: SubtaskRequest): ModelResult {
  const { ctx, method, subtask } = req;
  const p = spec.params;
  const times = checkP1Inputs(p);
  const [dlo, dhi] = p.domain;
  const [a, b] = intervalOf(subtask, dlo, dhi);
  const { D, t0 } = p;
  const adaptive = isAdaptiveMethod(method);
  const hMaxParam = req.params.hMax ?? subtask.params.hMax ?? p.adaptive.hMax;
  const hMinParam = req.params.hMin ?? subtask.params.hMin ?? p.adaptive.hMin;
  const h = Math.min(stepOf(req, p.uniform.h), adaptive ? hMaxParam : Number.POSITIVE_INFINITY);
  const dt = tauOf(req, p.uniform.dt);
  const scheme = timeSchemeOf(req, "crank-nicolson");
  const mass = massOf(req, "consistent");
  const tEnd = times[times.length - 1] as number;

  checkpoint(ctx, 0, "setup");
  const snapshots: Snapshot[] = [];
  const run = runFem1D({
    a,
    b,
    conductivity: () => D,
    initial: (x) => analyticP1(D, x, t0),
    scale: Math.sqrt(2 * D * t0),
    bcLeft: (t) => analyticP1(D, a, t),
    bcRight: (t) => analyticP1(D, b, t),
    h,
    ...(adaptive
      ? {
          adaptive: {
            levels: Math.max(1, Math.round(Math.log2(p.adaptive.hMax / p.adaptive.hMin))),
            finestFloor: hMinParam,
            remeshEvery: p.adaptive.remeshEvery,
            splitThreshold: p.adaptive.splitThreshold,
            mergeThreshold: p.adaptive.mergeThreshold,
          },
        }
      : {}),
    mass,
    scheme,
    dt,
    t0,
    T: tEnd,
    snapshots: times,
    onSnapshot: (t, e) =>
      snapshots.push({ t, x: Float64Array.from(e.x), u: Float64Array.from(e.u) }),
    ctx,
  });

  checkpoint(ctx, 0.9, "postprocess");
  const errors = relativeErrorsP1(p, a, b, snapshots);
  checkpoint(ctx, 1, "done");
  return subtaskResult({
    problem: "P1",
    method,
    subtask,
    reference: "analytic",
    wallMs: run.wallMs,
    scalars: {
      error: errors.error,
      area: (b - a) / (dhi - dlo),
      ...femScalars(req, run),
      rmsError: errors.rmsError,
      referenceRms: errors.referenceRms,
    },
    series: snapshots.map((snap) => ({
      name: `numeric (t=${snap.t})`,
      x: Array.from(snap.x),
      y: Array.from(snap.u),
      unit: { x: "x", y: "u" },
    })),
    meta: {
      subdomain: [a, b],
      scheme,
      mass,
      discretisation: DISCRETISATION,
      epsilon: epsilonOf(req, spec),
      errorByTime: errors.byTime,
      times,
      errorDefinition:
        "max over report times of RMS_[a,b](u_num − u_exact) / RMS_Ω(u_exact), numeric interpolated linearly onto midpoint quadrature points",
      grid: run.grid,
    },
  });
}

// ───────────────────────────── P2 ─────────────────────────────

function solveP2Fem(spec: ProblemSpecOf<"P2">, req: SubtaskRequest): ModelResult {
  const { ctx, method, subtask } = req;
  const p = spec.params;
  const [dlo, dhi] = p.domain;
  if (dlo !== 0 || dhi !== 1) {
    throw new SolverInputError("P2 supports the domain [0, 1] only (spectral reference)");
  }
  const [a, b] = intervalOf(subtask, dlo, dhi);
  const adaptive = isAdaptiveMethod(method);
  const hMaxParam = req.params.hMax ?? subtask.params.hMax ?? p.hMax;
  const hMinParam = req.params.hMin ?? subtask.params.hMin ?? p.hMin;
  const h = Math.min(
    stepOf(req, p.uniformSteps[0] ?? 0.01),
    adaptive ? hMaxParam : Number.POSITIVE_INFINITY,
  );
  const scheme = timeSchemeOf(req, p.scheme, "fallback");
  const mass = massOf(req, "consistent");
  const dt0 = tauOf(req, p.dt);
  const dt = scheme === "explicit" ? dt0 : equalSteps(p.T, dt0);

  checkpoint(ctx, 0, "setup");
  const reference = referenceP2(p);
  const run = runFem1D({
    a,
    b,
    conductivity: () => p.D,
    initial: (x) => Math.exp(-((x - p.bump.center) ** 2) / (2 * p.bump.width ** 2)),
    scale: p.bump.width,
    bcLeft: (t) => reference.at(Float64Array.of(a), t)[0] as number,
    bcRight: (t) => reference.at(Float64Array.of(b), t)[0] as number,
    h,
    ...(adaptive
      ? {
          adaptive: {
            levels: Math.max(1, Math.round(Math.log2(p.hMax / p.hMin))),
            finestFloor: hMinParam,
            remeshEvery: p.remeshEvery,
            splitThreshold: p.splitThreshold,
            mergeThreshold: p.mergeThreshold,
          },
        }
      : {}),
    mass,
    scheme,
    dt,
    t0: 0,
    T: p.T,
    ctx,
  });

  checkpoint(ctx, 0.9, "postprocess");
  const { error, rms } = relativeErrorP2(p, a, b, run.engine.x, run.engine.u);
  checkpoint(ctx, 1, "done");
  return subtaskResult({
    problem: "P2",
    method,
    subtask,
    reference: "spectral",
    wallMs: run.wallMs,
    scalars: {
      error,
      area: (b - a) / (dhi - dlo),
      ...femScalars(req, run),
      rmsError: rms,
      referenceRms: reference.rms,
    },
    series: [
      {
        name: `numeric (t=${p.T})`,
        x: Array.from(run.engine.x),
        y: Array.from(run.engine.u),
        unit: { x: "x", y: "u" },
      },
    ],
    meta: {
      subdomain: [a, b],
      scheme,
      mass,
      discretisation: DISCRETISATION,
      epsilon: epsilonOf(req, spec),
      spectralModes: reference.modes,
      errorDefinition:
        "RMS_[a,b](u_num − u_spectral) / RMS_Ω(u_spectral) at t = T, numeric interpolated linearly onto midpoint quadrature points",
      grid: run.grid,
    },
  });
}

// ───────────────────────────── P3 ─────────────────────────────

function solveP3Fem(spec: ProblemSpecOf<"P3">, req: SubtaskRequest): ModelResult {
  const { ctx, method, subtask } = req;
  const p = spec.params;
  const L = p.length;
  const [loRaw, hiRaw] = intervalOf(subtask, 0, L);

  checkpoint(ctx, 0, "setup");
  const clock = clockOf(ctx);
  const tRef = clock();
  const ref = referenceP3(spec, ctx);
  const referenceMs = Math.max(0, clock() - tRef);

  // Snap the subdomain to the coarse grid (identical on both sides of a shared boundary).
  const jLo = Math.round(loRaw / ref.coarseStep);
  const jHi = Math.round(hiRaw / ref.coarseStep);
  const a = jLo * ref.coarseStep;
  const b = jHi * ref.coarseStep;
  if (jHi <= jLo) {
    return subtaskResult({
      problem: "P3",
      method,
      subtask,
      reference: "fine-grid",
      wallMs: 0,
      scalars: {
        error: 0,
        area: 0,
        nodes: 0,
        steps: 0,
        nodeSteps: 0,
        memoryMB: 0,
        meshHMin: 0,
        meshHMax: 0,
      },
      meta: { subdomain: [a, a], snapped: true, empty: true, referenceMs },
    });
  }

  const profile = makeProfile({
    profile: p.profile,
    length: L,
    kScale: p.kScale,
    contrast: p.contrast,
    amplitude: p.amplitude,
    seed: p.seed,
    noise: p.noise,
  });
  const adaptive = isAdaptiveMethod(method);
  const hRefCell = L / p.referenceNodes;
  // Θ.hMax bounds the base spacing of AdaptiveFEM (as in P1, P2 and P4); P3 has no default bound.
  const hMaxBound = req.params.hMax ?? subtask.params.hMax;
  const h = Math.min(
    stepOf(req, L / p.coarseNodes),
    adaptive && hMaxBound !== undefined ? hMaxBound : Number.POSITIVE_INFINITY,
  );
  const scheme = timeSchemeOf(req, p.scheme);
  const mass = massOf(req, "consistent");
  const tau = tauOf(req, p.T / p.steps);
  const dt = scheme === "explicit" ? p.T : equalSteps(p.T, tau);

  const run = runFem1D({
    a,
    b,
    conductivity: (x0, x1) => elementConductivity(profile, x0, x1),
    initial: (x) => p3Pulse(p, x),
    scale: p.pulse.width,
    bcLeft: traceBoundary(ref, jLo),
    bcRight: traceBoundary(ref, jHi),
    h,
    ...(adaptive
      ? {
          adaptive: {
            levels: p.adaptive.levels,
            // Resolving finer than the reference mesh would only fit the reference's own error.
            finestFloor: req.params.hMin ?? subtask.params.hMin ?? hRefCell,
            remeshEvery: p.adaptive.remeshEvery,
            splitThreshold: p.adaptive.splitThreshold,
            mergeThreshold: p.adaptive.mergeThreshold,
          },
        }
      : {}),
    mass,
    scheme,
    dt,
    t0: 0,
    T: p.T,
    ctx,
  });

  checkpoint(ctx, 0.9, "postprocess");
  const { error, rms } = relativeErrorP3(ref, L, a, b, run.engine.x, run.engine.u);
  checkpoint(ctx, 1, "done");
  return subtaskResult({
    problem: "P3",
    method,
    subtask,
    reference: "fine-grid",
    wallMs: run.wallMs,
    scalars: {
      error,
      area: (b - a) / L,
      ...femScalars(req, run),
      rmsError: rms,
      referenceRms: ref.rms,
    },
    series: [
      {
        name: P3_FINAL_SERIES,
        x: Array.from(run.engine.x),
        y: Array.from(run.engine.u),
      },
    ],
    meta: {
      subdomain: [a, b],
      requestedSubdomain: [loRaw, hiRaw],
      snapped: loRaw !== a || hiRaw !== b,
      scheme,
      mass,
      discretisation: DISCRETISATION,
      conductivity:
        "element-wise: (1/h)∫k dx (Galerkin stiffness); harmonic mean for elements cut by an interface",
      referenceNodes: p.referenceNodes,
      coarseNodes: p.coarseNodes,
      referenceSteps: ref.steps,
      traceRows: ref.rows,
      referenceMs,
      errorDefinition:
        "RMS_[a,b](u_num − u_ref) / RMS_Ω(u_ref) at t = T, [a, b] snapped to the coarse grid, both interpolated linearly onto midpoint quadrature points",
      grid: run.grid,
    },
  });
}

// ───────────────────────────── P4 ─────────────────────────────

function q1SchemeOf(params: MethodParams, fallback: MethodParams): Q1Scheme {
  const s = params.scheme ?? fallback.scheme;
  if (s === undefined || s === "crank-nicolson") return "newmark";
  if (s === "leapfrog") return "central-difference";
  throw new SolverInputError(
    `scheme '${s}' is not defined for FEM on P4 (use 'crank-nicolson' = Newmark average acceleration, or 'leapfrog' = central difference with the lumped mass)`,
  );
}

function solveP4Fem(spec: ProblemSpecOf<"P4">, req: SubtaskRequest): ModelResult {
  const { ctx, method, subtask } = req;
  const p = spec.params;
  const times = [...p.times].sort((u, v) => u - v);
  const tLast = times[times.length - 1] as number;
  const [[x0, x1], [y0, y1]] = boxOf(subtask, [
    [0, p.Lx],
    [0, p.Ly],
  ]) as [[number, number], [number, number]];
  const box = { x0, x1, y0, y1 };
  const adaptive = isAdaptiveMethod(method);
  // Θ.hMin / Θ.hMax bound the dyadic refinement of AdaptiveFEM: the start mesh is no coarser than
  // hMax, no strip is bisected below hMin.
  const hMinBound = req.params.hMin ?? subtask.params.hMin;
  const hMaxBound = req.params.hMax ?? subtask.params.hMax;
  const h = Math.min(
    stepOf(req, p.Lx / p.grid),
    adaptive && hMaxBound !== undefined ? hMaxBound : Number.POSITIVE_INFINITY,
  );
  const dtMax = req.params.tau ?? subtask.params.tau ?? Number.POSITIVE_INFINITY;
  const epsilon = epsilonOf(req, spec);
  const aLast = analyticAmplitudeP4(p, tLast);
  const refRms = referenceRmsP4(aLast);
  const scheme = q1SchemeOf(req.params, subtask.params);
  const mass = massOf(req, scheme === "central-difference" ? "lumped" : "consistent");
  const nx = Math.max(2, Math.round((x1 - x0) / h));
  const ny = Math.max(2, Math.round((y1 - y0) / h));

  checkpoint(ctx, 0, "setup");
  const solved = timed(ctx, () =>
    solveQ1Box(p, box, {
      scheme,
      lumped: mass === "lumped",
      dtMax,
      lastTime: tLast,
      nx,
      ny,
      adaptive,
      maxDoublings: p.adaptive.maxDoublings,
      ...(adaptive && hMinBound !== undefined ? { hMin: hMinBound } : {}),
      epsilon,
      refRms,
      ctx,
    }),
  );
  const run = solved.value;

  checkpoint(ctx, 0.95, "postprocess");
  const rms = boxRmsErrorGraded(p, box, run.xs, run.ys, run.field, aLast);
  const fnx = run.xs.length - 1;
  const fny = run.ys.length - 1;
  const nodes = (fnx + 1) * (fny + 1);
  let hMin = Number.POSITIVE_INFINITY;
  let hMax = 0;
  for (const nodesAxis of [run.xs, run.ys]) {
    for (let i = 0; i < nodesAxis.length - 1; i++) {
      const d = (nodesAxis[i + 1] as number) - (nodesAxis[i] as number);
      hMin = Math.min(hMin, d);
      hMax = Math.max(hMax, d);
    }
  }
  checkpoint(ctx, 1, "done");
  return subtaskResult({
    problem: "P4",
    method,
    subtask,
    reference: "analytic",
    wallMs: solved.ms,
    scalars: {
      error: rms / refRms,
      area: ((x1 - x0) * (y1 - y0)) / (p.Lx * p.Ly),
      nodes,
      steps: run.steps,
      nodeSteps: run.totalNodeSteps,
      work: run.totalWork,
      memoryMB: memoryMB(method, nodes),
      meshHMin: hMin,
      meshHMax: hMax,
      rmsError: rms,
      referenceRms: refRms,
      dt: run.dt,
      courantNumber: run.courantNumber,
      pointsPerHalfWave: pointsPerHalfWave(p, box, fnx, fny),
      cgIterations: run.totalCgIterations,
    },
    fields: [{ name: "u(x,y,T)", shape: [fnx + 1, fny + 1], data: Array.from(run.field) }],
    meta: {
      subdomain: [
        [x0, x1],
        [y0, y1],
      ],
      scheme: scheme === "newmark" ? "newmark-average-acceleration" : "central-difference",
      mass,
      discretisation: "bilinear-q1-fem",
      epsilon,
      time: tLast,
      amplitude: aLast,
      amplitudeFloor: AMPLITUDE_FLOOR,
      nodesX: Array.from(run.xs),
      nodesY: Array.from(run.ys),
      meshRefinement: adaptive
        ? {
            indicator: "gradient-jump (Kelly) on dyadic strips",
            epsilon,
            trials: run.trials,
            selectedGrid: [fnx, fny],
            converged: run.converged,
          }
        : null,
      errorDefinition:
        "RMS_box(u_num − a(T)·φ) / RMS_Ω(a(T)·φ) at the last report time T, on an independent sampling grid (cubic Lagrange interpolation of the nodal field vs the exact mode)",
    },
  });
}

/** Solves the subdomain `request.subtask` of `spec` with FEM / AdaptiveFEM (P1–P4). */
export function solveFemSubtask(spec: ProblemSpec, req: SubtaskRequest): ModelResult {
  switch (spec.problem) {
    case "P1":
      return solveP1Fem(spec, req);
    case "P2":
      return solveP2Fem(spec, req);
    case "P3":
      return solveP3Fem(spec, req);
    case "P4":
      return solveP4Fem(spec, req);
    default:
      throw new SolverInputError(
        `${req.method} has no real solver for ${spec.problem} (P1–P4 only)`,
      );
  }
}
