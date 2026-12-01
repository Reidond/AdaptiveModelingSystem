/**
 * Problem Analyzer (SPEC §3.2 L₁, §3.4): ProblemSpec → task characteristics X, domain Ω and the
 * reference discretization D(Ω, h).
 *
 * Feature extraction per problem (all values are *derived*, never copied from the thesis):
 *
 * | | N (discrete unknowns at h_ref) | G geometry | H heterogeneity | ν nonlinearity |
 * |---|---|---|---|---|
 * | P1 | ⌊L/h⌋+1 of the uniform fine grid | 0.05 (1D interval) | 0 (homogeneous) | 0 (linear) |
 * | P2 | ⌊L/h_min⌋+1 | 0.05 | 0 | 0 |
 * | P3 | `referenceNodes` | 0.10 (1D, interfaces counted in H) | log₁₀(k_max/k_min)/3 | 0 |
 * | P4 | grid² | 0.25 + 0.10·min(1,\|ln(Lx/Ly)\|) | 0 | 0 |
 * | P5 | samples · layers · depth points (λ,z map) | min(1, 0.1+0.05·layers) | log₁₀(n_max/n_min)/0.6 | 0 |
 * | P6 | mesh² | scenario: hot spots 0.5+0.2·log₁₀(1/ratio); layers 0.2+0.3·layers/300; multiphysics 0.6 | 0.4 / log₁₀(contrast)/6 / 0.7 | 0.3 / 0.2 / 0.6 |
 *
 * x₅ = R is the capacity of the available, real resources. `featureOverrides` of the spec replace
 * any derived value; an overridden `coupling` raises G to at least that value (coupling of
 * subsystems is a structural complexity — the C(X) formula has no separate coupling term).
 */
import type { Discretization, Domain, TaskFeatures } from "../domain.ts";
import type { ProblemAnalyzer } from "../modules.ts";
import type { ProblemId, ProblemSpec } from "../problems.ts";
import { RESOLVE_POINTS } from "../solvers/p4.ts";
import type { Resource } from "../strategy.ts";
import { defaultResources, resourceCapacity } from "./config.ts";
import { clamp, mulberry32 } from "./prng.ts";

/** Which kernel family the problem belongs to (drives stability limits and method scoring). */
export type KernelKind = "diffusion" | "wave" | "transfer" | "multiphysics";

/** Everything the intelligence core needs to know about a concrete problem instance. */
export interface ProblemModel {
  problem: ProblemId;
  kernel: KernelKind;
  domain: Domain;
  /** Reference step per axis (the feature N is defined at this step). */
  hRef: number[];
  /** Multiplier on the node count (P5: depth points per wavelength). */
  nodeFactor: number;
  timeDependent: boolean;
  /** Final time T (0 for stationary problems such as P5). */
  horizon: number;
  /** Stable / chosen time step for a space step h (undefined for stationary problems). */
  tau(h: number): number | undefined;
  /** Hard bounds of the local step (AdaptiveFDM hMin/hMax), when the problem defines them. */
  hBounds: { min?: number; max?: number };
  /**
   * Largest space step that still resolves the solution's shortest feature (P4: the mode's
   * half-wavelength over `RESOLVE_POINTS`, 6 points). The strategy generator never proposes a
   * coarser mesh, the pilot is clamped to it and the decomposition never coarsens beyond it: a mesh
   * that cannot represent the solution would "converge" on aliased values.
   */
  hResolve?: number;
  /** Local complexity indicator ℓ(u) ∈ [0, 1] at normalized coordinates u ∈ [0,1]ᵈ. */
  field(u: readonly number[]): number;
  /** Features at the reference mesh, overrides applied. */
  features: TaskFeatures;
  /** How each feature was obtained. */
  provenance: Record<string, string>;
  /** Diffusivity / wave speed used by the stability formulas (informational). */
  physics: { diffusivity?: number; waveSpeed?: number };
}

export interface AnalysisResult {
  features: TaskFeatures;
  domain: Domain;
  discretization: Discretization;
  model: ProblemModel;
}

const gauss = (x: number, c: number, w: number): number => Math.exp(-((x - c) ** 2) / (2 * w * w));

/** Nodes of the discretization with base step `h` on the model's domain. */
export function nodesFor(model: ProblemModel, h: number): number {
  let n = 1;
  for (const [lo, hi] of model.domain.bounds) n *= Math.floor((hi - lo) / h + 1e-9) + 1;
  return Math.max(1, Math.round(n * model.nodeFactor));
}

/** Per-axis node counts at base step h. */
export function axisNodesFor(model: ProblemModel, h: number): number[] {
  return model.domain.bounds.map(([lo, hi]) => Math.floor((hi - lo) / h + 1e-9) + 1);
}

/** Reference (finest nominal) step used as unit for the step multipliers: the first axis. */
export function hReference(model: ProblemModel): number {
  const h = model.hRef[0];
  if (h === undefined) throw new Error("model without reference step");
  return h;
}

/** X at a given base step: same task, N = nodes of the mesh with step h. */
export function featuresAtStep(model: ProblemModel, h: number): TaskFeatures {
  return { ...model.features, N: nodesFor(model, h) };
}

function applyOverrides(base: TaskFeatures, spec: ProblemSpec): TaskFeatures {
  const o = spec.featureOverrides;
  if (!o) return base;
  const merged: TaskFeatures = { ...base };
  for (const [key, value] of Object.entries(o)) {
    if (value !== undefined) (merged as Record<string, unknown>)[key] = value;
  }
  if (o.coupling !== undefined && o.G === undefined) merged.G = Math.max(merged.G, o.coupling);
  return merged;
}

function noiseField(seed: number): (u: number) => number {
  const rand = mulberry32(seed);
  const comps = Array.from({ length: 6 }, (_, k) => ({
    a: (rand() + 0.3) / (k + 1),
    phi: rand() * 2 * Math.PI,
    f: k + 1,
  }));
  const raw = (u: number) =>
    comps.reduce((s, c) => s + c.a * Math.sin(2 * Math.PI * c.f * u + c.phi), 0);
  const samples = Array.from({ length: 128 }, (_, i) => raw(i / 127));
  const lo = Math.min(...samples);
  const hi = Math.max(...samples);
  return (u) => 0.05 + 0.95 * ((raw(u) - lo) / (hi - lo || 1));
}

type ModelPart = Omit<ProblemModel, "features" | "provenance"> & {
  base: TaskFeatures;
  provenance: Record<string, string>;
};

function buildP1(spec: Extract<ProblemSpec, { problem: "P1" }>): ModelPart {
  const p = spec.params;
  const [lo, hi] = p.domain;
  const L = hi - lo;
  const hRef = p.uniform.h;
  const T = Math.max(...p.times);
  const u0 = (0 - lo) / L;
  const width = Math.max(0.05, (2 * Math.sqrt(2 * p.D * T)) / L);
  const domain: Domain = { dimension: 1, bounds: [[lo, hi]], geometry: "interval" };
  const base: TaskFeatures = {
    N: Math.floor(L / hRef + 1e-9) + 1,
    G: 0.05,
    H: 0,
    nu: 0,
    R: 1,
    coupling: 0,
    dimension: 1,
    multiphysics: false,
  };
  return {
    problem: "P1",
    kernel: "diffusion",
    domain,
    hRef: [hRef],
    nodeFactor: 1,
    timeDependent: true,
    horizon: T,
    tau: (h) => Math.min(p.uniform.dt * (h / hRef) ** 2, (0.4 * h * h) / p.D),
    hBounds: { min: p.adaptive.hMin, max: p.adaptive.hMax },
    field: (u) => 0.05 + 0.95 * gauss(u[0] ?? 0, u0, width),
    base,
    physics: { diffusivity: p.D },
    provenance: {
      N: "nodes of the uniform fine grid ⌊L/h⌋+1",
      G: "1D interval: 0.05",
      H: "homogeneous medium: 0",
      nu: "linear equation: 0",
    },
  };
}

function buildP2(spec: Extract<ProblemSpec, { problem: "P2" }>): ModelPart {
  const p = spec.params;
  const [lo, hi] = p.domain;
  const L = hi - lo;
  const hRef = p.hMin;
  const domain: Domain = { dimension: 1, bounds: [[lo, hi]], geometry: "interval" };
  const c = (p.bump.center - lo) / L;
  const w = Math.max(0.05, (1.2 * p.bump.width) / L);
  const base: TaskFeatures = {
    N: Math.floor(L / hRef + 1e-9) + 1,
    G: 0.05,
    H: 0,
    nu: 0,
    R: 1,
    coupling: 0,
    dimension: 1,
    multiphysics: false,
  };
  return {
    problem: "P2",
    kernel: "diffusion",
    domain,
    hRef: [hRef],
    nodeFactor: 1,
    timeDependent: true,
    horizon: p.T,
    tau: (h) => (0.4 * h * h) / p.D,
    hBounds: { min: p.hMin, max: p.hMax },
    field: (u) => 0.05 + 0.95 * gauss(u[0] ?? 0, c, w),
    base,
    physics: { diffusivity: p.D },
    provenance: {
      N: "nodes of the finest grid ⌊L/h_min⌋+1",
      G: "1D interval: 0.05",
      H: "homogeneous medium: 0",
      nu: "linear equation: 0",
    },
  };
}

function buildP3(spec: Extract<ProblemSpec, { problem: "P3" }>): ModelPart {
  const p = spec.params;
  const L = p.length;
  const hRef = L / (p.referenceNodes - 1);
  const domain: Domain = { dimension: 1, bounds: [[0, L]], geometry: "interval" };
  const noise = noiseField(p.seed);
  let kMax: number;
  let kMin: number;
  let field: (u: number) => number;
  switch (p.profile) {
    case "A":
      kMax = p.contrast;
      kMin = 1;
      field = (u) => 0.08 + 0.92 * gauss(u, 0.5, 0.04);
      break;
    case "B":
      kMax = p.contrast;
      kMin = 1;
      field = (u) => 0.08 + 0.92 * Math.max(gauss(u, 1 / 3, 0.04), gauss(u, 2 / 3, 0.04));
      break;
    case "C":
      kMax = 1 + p.amplitude;
      kMin = 1 - p.amplitude;
      field = (u) => 0.1 + 0.9 * Math.abs(Math.cos(6 * Math.PI * u));
      break;
    default:
      kMax = 2;
      kMin = 0.5;
      field = noise;
  }
  const H = p.profile === "D" ? 0.4 : clamp(Math.log10(kMax / kMin) / 3);
  const base: TaskFeatures = {
    N: p.referenceNodes,
    G: 0.1,
    H,
    nu: 0,
    R: 1,
    coupling: 0,
    dimension: 1,
    multiphysics: false,
  };
  const tau = (h: number): number => {
    if (p.scheme === "explicit") return (p.cflLimit * h * h) / kMax;
    return p.T / Math.max(50, Math.ceil((L / h + 1) / 2));
  };
  return {
    problem: "P3",
    kernel: "diffusion",
    domain,
    hRef: [hRef],
    nodeFactor: 1,
    timeDependent: true,
    horizon: p.T,
    tau,
    hBounds: {},
    field: (u) => field(u[0] ?? 0),
    base,
    physics: { diffusivity: kMax },
    provenance: {
      N: "referenceNodes (the accuracy-defining grid)",
      G: "1D interval: 0.10",
      H: `profile ${p.profile}: log10(k_max/k_min)/3 (D: seeded noise 0.4)`,
      nu: "linear equation: 0",
    },
  };
}

function buildP4(spec: Extract<ProblemSpec, { problem: "P4" }>): ModelPart {
  const p = spec.params;
  const hRef = p.Lx / (p.grid - 1);
  const domain: Domain = {
    dimension: 2,
    bounds: [
      [0, p.Lx],
      [0, p.Ly],
    ],
    geometry: "rectangle",
  };
  const T = Math.max(...p.times);
  const norm = Math.max(p.mode.m, p.mode.n);
  const base: TaskFeatures = {
    N: (Math.floor(p.Lx / hRef + 1e-9) + 1) * (Math.floor(p.Ly / hRef + 1e-9) + 1),
    G: 0.25 + 0.1 * Math.min(1, Math.abs(Math.log(p.Lx / p.Ly))),
    H: 0,
    nu: 0,
    R: 1,
    coupling: 0,
    dimension: 2,
    multiphysics: false,
  };
  return {
    problem: "P4",
    kernel: "wave",
    domain,
    hRef: [hRef, hRef],
    nodeFactor: 1,
    timeDependent: true,
    horizon: T,
    tau: (h) => (0.7 * h) / (p.c * Math.SQRT2),
    hBounds: {},
    // half-wavelength of the initial mode along each axis: Lx/m and Ly/n
    hResolve: Math.min(p.Lx / p.mode.m, p.Ly / p.mode.n) / RESOLVE_POINTS,
    field: (u) => {
      const x = (u[0] ?? 0) * Math.PI;
      const y = (u[1] ?? 0) * Math.PI;
      const gx = p.mode.m * Math.cos(p.mode.m * x) * Math.sin(p.mode.n * y);
      const gy = p.mode.n * Math.sin(p.mode.m * x) * Math.cos(p.mode.n * y);
      return 0.1 + 0.9 * clamp(Math.hypot(gx, gy) / norm);
    },
    base,
    physics: { waveSpeed: p.c },
    provenance: {
      N: "grid²",
      G: "rectangle: 0.25 + 0.10·min(1,|ln(Lx/Ly)|)",
      H: "homogeneous medium: 0",
      nu: "linear damped wave: 0",
    },
  };
}

function buildP5(spec: Extract<ProblemSpec, { problem: "P5" }>): ModelPart {
  const p = spec.params;
  const [l0, l1] = p.lambda;
  const hRef = (l1 - l0) / (p.samples - 1);
  const indices = [p.nIncident, ...p.layers.map((l) => l.n), p.nSubstrate];
  const nRatio = Math.max(...indices) / Math.min(...indices);
  const nodeFactor = p.layers.length * p.depthPointsPerLayer;
  const domain: Domain = { dimension: 1, bounds: [[l0, l1]], geometry: "layered" };
  const base: TaskFeatures = {
    N: p.samples * nodeFactor,
    G: Math.min(1, 0.1 + 0.05 * p.layers.length),
    H: clamp(Math.log10(nRatio) / 0.6),
    nu: 0,
    R: 1,
    coupling: 0,
    dimension: 1,
    multiphysics: false,
  };
  return {
    problem: "P5",
    kernel: "transfer",
    domain,
    hRef: [hRef],
    nodeFactor,
    timeDependent: false,
    horizon: 0,
    tau: () => undefined,
    hBounds: {},
    // Interference fringes are denser at short wavelengths: ℓ ∝ (λ_max/λ − 1) normalized.
    field: (u) => {
      const lambda = l0 + (u[0] ?? 0) * (l1 - l0);
      return 0.2 + 0.8 * clamp((l1 / lambda - 1) / (l1 / l0 - 1));
    },
    base,
    physics: {},
    provenance: {
      N: "samples · layers · depth points (the |E(z,λ)| map)",
      G: "min(1, 0.1 + 0.05·layers)",
      H: "log10(n_max/n_min)/0.6 over incident, layers, substrate",
      nu: "linear optics: 0",
    },
  };
}

function buildP6(spec: Extract<ProblemSpec, { problem: "P6" }>): ModelPart {
  const p = spec.params;
  const hRef = 1 / (p.mesh - 1);
  const domain: Domain = {
    dimension: 2,
    bounds: [
      [0, 1],
      [0, 1],
    ],
    geometry: p.scenario === "multilayer" ? "layered" : "rectangle",
  };
  const rand = mulberry32(p.seed);
  const spots = Array.from({ length: 3 }, () => ({
    cx: 0.15 + 0.7 * rand(),
    cy: 0.15 + 0.7 * rand(),
    w: 0.08 + 0.06 * rand(),
  }));
  let base: TaskFeatures;
  let field: (u: readonly number[]) => number;
  let provenance: Record<string, string>;
  const N = p.mesh * p.mesh;
  switch (p.scenario) {
    case "hotspots":
      base = {
        N,
        G: clamp(0.5 + 0.2 * Math.log10(1 / p.hotspotRefinement)),
        H: 0.4,
        nu: 0.3,
        R: 1,
        coupling: 0.3,
        dimension: 2,
        multiphysics: false,
      };
      field = (u) =>
        0.05 +
        0.95 *
          Math.max(...spots.map((s) => gauss(u[0] ?? 0, s.cx, s.w) * gauss(u[1] ?? 0, s.cy, s.w)));
      provenance = {
        N: "mesh²",
        G: "0.5 + 0.2·log10(1/hotspotRefinement)",
        H: "hot-spot scenario: 0.4",
        nu: "hot-spot scenario: 0.3",
      };
      break;
    case "multilayer": {
      const groups = Math.min(6, Math.max(2, Math.round(p.layers / 20)));
      base = {
        N,
        G: clamp(0.2 + (0.3 * p.layers) / 300),
        H: clamp(Math.log10(p.contrast) / 6),
        nu: 0.2,
        R: 1,
        coupling: 0.4,
        dimension: 2,
        multiphysics: false,
      };
      field = (u) => 0.1 + 0.9 * Math.abs(Math.sin(groups * Math.PI * (u[1] ?? 0)));
      provenance = {
        N: "mesh²",
        G: "0.2 + 0.3·layers/300",
        H: "log10(contrast)/6",
        nu: "multilayer scenario: 0.2",
      };
      break;
    }
    default:
      base = {
        N,
        G: 0.6,
        H: 0.7,
        nu: 0.6,
        R: 1,
        coupling: 0.7,
        dimension: 2,
        multiphysics: true,
      };
      field = (u) =>
        0.1 +
        0.9 *
          clamp(
            gauss(u[0] ?? 0, 0.35, 0.22) * gauss(u[1] ?? 0, 0.5, 0.25) +
              0.7 * gauss(u[0] ?? 0, 0.7, 0.18) * gauss(u[1] ?? 0, 0.45, 0.2),
          );
      provenance = {
        N: "mesh²",
        G: "multiphysics scenario: 0.6",
        H: "multiphysics scenario: 0.7",
        nu: "multiphysics scenario: 0.6",
      };
  }
  const D = 0.01;
  const hMin = p.scenario === "hotspots" ? p.hotspotRefinement * hRef : undefined;
  return {
    problem: "P6",
    kernel: p.scenario === "multiphysics" ? "multiphysics" : "diffusion",
    domain,
    hRef: [hRef, hRef],
    nodeFactor: 1,
    timeDependent: true,
    horizon: 1,
    // Synthetic multi-physics scenario: CFL-type time step τ = 0.5·h (cost ∝ h^−(d+1)).
    tau: (h) => 0.5 * h,
    hBounds: hMin === undefined ? {} : { min: hMin },
    field,
    base,
    physics: { diffusivity: D },
    provenance,
  };
}

/** Build the problem model (domain, steps, local field, features) for any ProblemSpec. */
export function buildProblemModel(
  spec: ProblemSpec,
  resources: readonly Resource[] = defaultResources(),
): ProblemModel {
  let part: ModelPart;
  switch (spec.problem) {
    case "P1":
      part = buildP1(spec);
      break;
    case "P2":
      part = buildP2(spec);
      break;
    case "P3":
      part = buildP3(spec);
      break;
    case "P4":
      part = buildP4(spec);
      break;
    case "P5":
      part = buildP5(spec);
      break;
    default:
      part = buildP6(spec);
  }
  const { base, provenance, ...rest } = part;
  const withTargets: TaskFeatures = {
    ...base,
    R: resourceCapacity(resources),
    accuracyTarget: spec.tolerance,
    timeBudgetMs: spec.timeBudgetMs,
  };
  const features = applyOverrides(withTargets, spec);
  const prov = { ...provenance, R: "Σ capacity·speed of available real resources" } as Record<
    string,
    string
  >;
  for (const key of Object.keys(spec.featureOverrides ?? {})) prov[key] = "featureOverrides";
  return { ...rest, features, provenance: prov };
}

/** Problem Analyzer module (SPEC §6). */
export class ProblemAnalyzerImpl implements ProblemAnalyzer {
  constructor(private readonly resources: readonly Resource[] = defaultResources()) {}

  analyze(spec: ProblemSpec): AnalysisResult {
    const model = buildProblemModel(spec, this.resources);
    const nodes = Math.max(1, Math.round(model.features.N));
    const discretization: Discretization = {
      domain: model.domain,
      h: model.hRef,
      nodes,
      ...(model.timeDependent ? { tau: model.tau(hReference(model)) } : {}),
    };
    return { features: model.features, domain: model.domain, discretization, model };
  }
}
