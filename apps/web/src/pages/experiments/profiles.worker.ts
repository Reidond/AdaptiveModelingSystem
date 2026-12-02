/**
 * Web Worker that recomputes the solution profiles behind the thesis figures (see
 * `profiles-types.ts`) with the production `@ams/core` solvers and the default problem specs the
 * experiments endpoint uses. Runs off the main thread; the page treats it as optional.
 */
import { type ModelResult, ProblemSpecSchema, solveProblem, type Variant } from "@ams/core";
import type {
  Curve,
  ProfileKind,
  ProfileMap,
  ProfileRequest,
  ProfileResponse,
} from "./profiles-types.ts";

// The `DOM` lib types `self` as Window; this module is a dedicated worker scope.
const scope = self as unknown as {
  onmessage: ((ev: MessageEvent<ProfileRequest>) => void) | null;
  postMessage(message: ProfileResponse): void;
};

const curve = (x: ArrayLike<number>, y: ArrayLike<number>): Curve => ({
  x: Array.from(x),
  y: Array.from(y),
});

function seriesOf(result: ModelResult, name: string): Curve {
  const s = result.series.find((q) => q.name === name);
  if (!s) throw new Error(`series "${name}" missing in the ${result.problem} result`);
  return curve(s.x, s.y);
}

/** Keeps at most `max` points (first, last and an even stride in between). */
function thin(c: Curve, max: number): Curve {
  if (c.x.length <= max) return c;
  const stride = Math.ceil((c.x.length - 1) / (max - 1));
  const x: number[] = [];
  const y: number[] = [];
  for (let i = 0; i < c.x.length; i += stride) {
    x.push(c.x[i] as number);
    y.push(c.y[i] as number);
  }
  const last = c.x.length - 1;
  if (x[x.length - 1] !== c.x[last]) {
    x.push(c.x[last] as number);
    y.push(c.y[last] as number);
  }
  return { x, y };
}

async function solve(spec: unknown, variant: Variant): Promise<ModelResult> {
  const parsed = ProblemSpecSchema.parse(spec);
  const { result } = await solveProblem(parsed, { variant, compare: false });
  return result;
}

const gauss = (D: number, x: number, t: number): number =>
  Math.exp(-(x * x) / (4 * D * t)) / Math.sqrt(4 * Math.PI * D * t);

async function p1(): Promise<ProfileMap["p1"]> {
  const spec = ProblemSpecSchema.parse({ problem: "P1" });
  if (spec.problem !== "P1") throw new Error("unexpected spec");
  const D = spec.params.D;
  const adaptive = await solve(spec, "adaptive");
  const uniform = await solve(spec, "uniform");
  const snapshots = spec.params.times.map((t) => {
    const a = seriesOf(adaptive, `numeric (t=${t})`);
    const u = seriesOf(uniform, `numeric (t=${t})`);
    return {
      t,
      analytic: seriesOf(adaptive, `analytic (t=${t})`),
      adaptive: a,
      adaptiveExact: a.x.map((x) => gauss(D, x, t)),
      uniform: u,
      uniformExact: u.x.map((x) => gauss(D, x, t)),
    };
  });
  return {
    diffusion: D,
    snapshots,
    nodeHistory: seriesOf(adaptive, "nodes(t)"),
    uniformNodes: uniform.scalars.nodes ?? 0,
  };
}

async function p2(): Promise<ProfileMap["p2"]> {
  const spec = ProblemSpecSchema.parse({ problem: "P2" });
  if (spec.problem !== "P2") throw new Error("unexpected spec");
  const T = spec.params.T;
  const [fine, coarse, adaptive] = [
    await solve(spec, "uniform"),
    await solve(spec, "coarse"),
    await solve(spec, "adaptive"),
  ];
  return {
    time: T,
    exact: seriesOf(fine, `exact (t=${T})`),
    fine: seriesOf(fine, `numeric (t=${T})`),
    coarse: seriesOf(coarse, `numeric (t=${T})`),
    adaptive: seriesOf(adaptive, `numeric (t=${T})`),
    nodeHistory: seriesOf(adaptive, "nodes(t)"),
  };
}

async function p3(): Promise<ProfileMap["p3"]> {
  const profiles: ProfileMap["p3"]["profiles"] = [];
  for (const id of ["A", "B", "C", "D"] as const) {
    const spec = ProblemSpecSchema.parse({ problem: "P3", params: { profile: id } });
    const reference = await solve(spec, "reference");
    const coarse = await solve(spec, "coarse");
    const adaptive = await solve(spec, "adaptive");
    profiles.push({
      id,
      reference: thin(seriesOf(reference, "u(x,T)"), 513),
      coarse: seriesOf(coarse, "u(x,T)"),
      adaptive: seriesOf(adaptive, "u(x,T)"),
      k: seriesOf(adaptive, "k(x)"),
      dx: seriesOf(adaptive, "dx(x) at T"),
    });
  }
  return { profiles };
}

async function p5(): Promise<ProfileMap["p5"]> {
  const spec = ProblemSpecSchema.parse({ problem: "P5" });
  if (spec.problem !== "P5") throw new Error("unexpected spec");
  const result = await solve(spec, "uniform");
  const field = result.fields[0];
  if (!field?.data) throw new Error("the |E| map is missing in the P5 result");
  const [rows, cols] = field.shape as [number, number];
  const lambdaAll = seriesOf(result, "λ of |E| map").y;
  const z = seriesOf(result, "z grid").y;
  const edges = (result.meta.stack as { edgesNm: number[] }).edgesNm;

  const stride = Math.max(1, Math.ceil(rows / 101));
  const lambda: number[] = [];
  const values: number[] = [];
  let maxValue = 0;
  for (let i = 0; i < rows; i += stride) {
    lambda.push(lambdaAll[i] as number);
    for (let q = 0; q < cols; q++) {
      const v = field.data[i * cols + q] as number;
      if (v > maxValue) maxValue = v;
      values.push(v);
    }
  }
  // Per-wavelength maximum over depth (every 50 nm, from the full map).
  const summary: ProfileMap["p5"]["summary"] = [];
  for (let i = 0; i < rows; i++) {
    const l = lambdaAll[i] as number;
    if (Math.abs(l / 50 - Math.round(l / 50)) > 1e-9) continue;
    let best = 0;
    let at = 0;
    for (let q = 0; q < cols; q++) {
      const v = field.data[i * cols + q] as number;
      if (v > best) {
        best = v;
        at = z[q] as number;
      }
    }
    summary.push({ lambda: l, maxAbsE: best, zAtMax: at });
  }
  return {
    lambda,
    z,
    values,
    interfaces: edges.slice(1, -1),
    maxValue,
    stride,
    samples: rows,
    summary,
  };
}

const RUNNERS: { [K in ProfileKind]: () => Promise<ProfileMap[K]> } = { p1, p2, p3, p5 };

scope.onmessage = async (ev) => {
  const { id, kind } = ev.data;
  try {
    const data = await RUNNERS[kind]();
    scope.postMessage({ id, ok: true, data });
  } catch (e) {
    scope.postMessage({ id, ok: false, message: e instanceof Error ? e.message : String(e) });
  }
};
