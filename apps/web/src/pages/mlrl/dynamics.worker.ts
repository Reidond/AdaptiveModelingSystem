/**
 * Web Worker behind fig 4.6 (RL mesh dynamics): solves problem P3 (profiles A–D, default spec) with the
 * production adaptive solver of `@ams/core` under two Δx controllers — the deterministic heuristic and
 * the bundled PPO policy (`PPOPolicyController` over `BUNDLED_MODELS.policy`, the smoke-trained model
 * the registry lists as `bundled:policy`) — and returns the series the figure needs: the number of
 * cells over time `nodes(t)`, the cell size at T `dx(x) at T`, the final solution and the scalars.
 * Everything is computed here, off the main thread; the page treats the worker as optional.
 */
import {
  BUNDLED_MODELS,
  type ModelResult,
  PPOPolicyController,
  ProblemSpecSchema,
  solveProblem,
} from "@ams/core";
import type {
  ControllerKind,
  ControllerRun,
  Curve,
  DynamicsRequest,
  DynamicsResponse,
  MeshDynamicsData,
  MeshProfile,
  P3ProfileId,
  RunScalars,
} from "./dynamics-types.ts";

// The `DOM` lib types `self` as Window; this module is a dedicated worker scope.
const scope = self as unknown as {
  onmessage: ((ev: MessageEvent<DynamicsRequest>) => void) | null;
  postMessage(message: DynamicsResponse): void;
};

const PROFILES: readonly P3ProfileId[] = ["A", "B", "C", "D"];

function seriesOf(result: ModelResult, name: string): Curve {
  const s = result.series.find((q) => q.name === name);
  if (!s) throw new Error(`series "${name}" is missing in the P3 result`);
  return { x: Array.from(s.x), y: Array.from(s.y) };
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

const scalar = (r: ModelResult, key: string): number | null => {
  const v = r.scalars[key];
  return typeof v === "number" && Number.isFinite(v) ? v : null;
};

function runOf(kind: ControllerKind, result: ModelResult): ControllerRun {
  const scalars: RunScalars = {
    Nx: scalar(result, "Nx"),
    NxMax: scalar(result, "NxMax"),
    NxMin: scalar(result, "NxMin"),
    dxMin: scalar(result, "dxMin"),
    dxMax: scalar(result, "dxMax"),
    Nt: scalar(result, "Nt"),
    remeshes: scalar(result, "remeshes"),
    l2ErrorPercent: scalar(result, "l2ErrorPercent"),
    maxErrorPercent: scalar(result, "maxErrorPercent"),
    costRatio: scalar(result, "costRatio"),
  };
  const controller = result.meta.controller;
  return {
    kind,
    controller: typeof controller === "string" ? controller : null,
    nodes: seriesOf(result, "nodes(t)"),
    dx: seriesOf(result, "dx(x) at T"),
    u: seriesOf(result, "u(x,T)"),
    scalars,
  };
}

async function run(): Promise<MeshDynamicsData> {
  const policy = PPOPolicyController.fromJson(BUNDLED_MODELS.policy);
  const profiles: MeshProfile[] = [];
  for (const id of PROFILES) {
    const spec = ProblemSpecSchema.parse({ problem: "P3", params: { profile: id } });
    const reference = await solveProblem(spec, { variant: "reference", compare: false });
    const heuristic = await solveProblem(spec, { variant: "adaptive" });
    const rl = await solveProblem(spec, { variant: "adaptive", controller: policy });
    profiles.push({
      id,
      reference: thin(seriesOf(reference.result, "u(x,T)"), 513),
      heuristic: runOf("heuristic", heuristic.result),
      policy: runOf("policy", rl.result),
    });
  }
  return {
    profiles,
    policy: {
      active: policy.active,
      warning: policy.warning ?? null,
      outOfRangeCalls: policy.outOfRangeCalls,
    },
  };
}

scope.onmessage = async (ev) => {
  const { id } = ev.data;
  try {
    scope.postMessage({ id, ok: true, data: await run() });
  } catch (e) {
    scope.postMessage({ id, ok: false, message: e instanceof Error ? e.message : String(e) });
  }
};
