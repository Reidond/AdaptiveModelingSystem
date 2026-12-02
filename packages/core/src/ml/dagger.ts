/**
 * DAgger distillation of the privileged oracle into the production policy (M3e).
 *
 * The teacher ({@link OracleDxController}) sees the reference solution; the student sees only the
 * production features (`policyFeatures`). Round 0 rolls out the teacher itself; later rounds roll out
 * the *student* (optionally mixed with the teacher per decision) and let the teacher label every
 * state the student actually visits — so the student is trained on its own state distribution, not
 * only on the teacher's (Ross et al., 2011). The data of all rounds is aggregated and the student is
 * re-fitted by (class-weighted, label-smoothed) cross-entropy.
 */
import type { CellAction, DxController, MeshState } from "../solvers/controller.ts";
import { decodeF32, encodeF32 } from "./codec.ts";
import { runP3 } from "../solvers/p3.ts";
import {
  adamStep,
  type AdamConfig,
  clipGradNorm,
  DEFAULT_ADAM,
  type Mlp,
  newAdam,
} from "./mlp.ts";
import { OracleDxController, type OracleConfig, resolveOracle } from "./oracle.ts";
import { POLICY_ACTIONS, POLICY_FEATURES, policyFeatures, softmax3 } from "./policy.ts";
import {
  computeReference,
  type EnvConfig,
  sampleTask,
  taskSpec,
  type P3Task,
} from "./ppo-env.ts";
import { Rng } from "./rng.ts";

export interface TeacherConfig {
  enabled: boolean;
  oracle: Partial<OracleConfig>;
  /** DAgger rounds; round 0 rolls out the teacher. */
  rounds: number;
  tasksPerRound: number;
  /** Probability that the teacher (not the student) acts at a decision, per round (last value repeats). */
  teacherMix: number[];
  /** Labelled cells kept per decision (uniform sample). */
  perDecision: number;
  fit: FitConfig;
}

export interface FitConfig {
  epochs: number;
  lr: number;
  /** Final learning rate as a fraction of `lr` (cosine decay over the epochs). */
  lrFinal: number;
  /** Label smoothing: the target of the true class is 1 − smoothing. */
  smoothing: number;
  /** Class weights ∝ (n / (3·count))^power: 0 = unweighted, 1 = balanced. */
  weightPower: number;
  batch: number;
}

export const DEFAULT_FIT: FitConfig = {
  epochs: 30,
  lr: 3e-3,
  lrFinal: 0.1,
  smoothing: 0.1,
  weightPower: 0.5,
  batch: 256,
};

export interface DaggerBatch {
  m: number;
  features: Float32Array;
  labels: Uint8Array;
  /** Decisions simulated, decisions where the teacher acted, and the label histogram. */
  decisions: number;
  teacherDecisions: number;
  classCounts: [number, number, number];
}

/** Acts with the student (or the teacher) and records (features, teacher label) pairs. */
export class DaggerController implements DxController {
  readonly id = "dagger-collector";
  readonly features: number[] = [];
  readonly labels: number[] = [];
  decisions = 0;
  teacherDecisions = 0;
  private buf: Float64Array = new Float64Array(0);
  private ws: ReturnType<Mlp["createWorkspace"]> | null = null;

  constructor(
    private readonly student: Mlp | null,
    private readonly teacher: OracleDxController,
    private readonly teacherMix: number,
    private readonly rng: Rng,
    private readonly perDecision: number,
  ) {}

  decide(state: MeshState): readonly CellAction[] {
    const n = state.cells.length;
    const labels = this.teacher.decide(state);
    this.buf = policyFeatures(state, this.buf);
    const take = Math.min(n, this.perDecision);
    for (let t = 0; t < take; t++) {
      const i = take === n ? t : this.rng.int(n);
      for (let f = 0; f < POLICY_FEATURES; f++) {
        this.features.push(this.buf[i * POLICY_FEATURES + f] as number);
      }
      this.labels.push(POLICY_ACTIONS.indexOf(labels[i] as CellAction));
    }
    this.decisions++;
    if (!this.student || this.rng.next() < this.teacherMix) {
      this.teacherDecisions++;
      return labels;
    }
    const cap = 2 ** Math.ceil(Math.log2(Math.max(8, n)));
    if (!this.ws || this.ws.batch < cap) this.ws = this.student.createWorkspace(cap);
    const out = this.student.forwardWs(this.ws, this.buf, n);
    const acts: CellAction[] = new Array(n);
    for (let i = 0; i < n; i++) {
      const a = out[i * 3] as number;
      const b = out[i * 3 + 1] as number;
      const c = out[i * 3 + 2] as number;
      acts[i] = POLICY_ACTIONS[a >= b && a >= c ? 0 : b >= c ? 1 : 2] as CellAction;
    }
    return acts;
  }
}

/** One DAgger round's data: rollouts of `student` (null = the teacher alone) on the given tasks. */
export function collectDagger(
  env: EnvConfig,
  teacher: TeacherConfig,
  profiles: readonly P3Task["profile"][],
  student: Mlp | null,
  teacherMix: number,
  taskSeeds: readonly number[],
): DaggerBatch {
  const oracleCfg = resolveOracle(teacher.oracle);
  const parts: DaggerBatch[] = [];
  for (const seed of taskSeeds) {
    const rng = new Rng(seed);
    const task = sampleTask(rng, profiles);
    const spec = taskSpec(task, env);
    const ref = computeReference(spec, env);
    const oracle = new OracleDxController(ref, env, oracleCfg);
    const c = new DaggerController(student, oracle, teacherMix, rng.fork(3), teacher.perDecision);
    runP3(spec, "adaptive", {}, { controller: c });
    const counts: [number, number, number] = [0, 0, 0];
    for (const l of c.labels) counts[l] = (counts[l] as number) + 1;
    parts.push({
      m: c.labels.length,
      features: Float32Array.from(c.features),
      labels: Uint8Array.from(c.labels),
      decisions: c.decisions,
      teacherDecisions: c.teacherDecisions,
      classCounts: counts,
    });
  }
  return mergeDagger(parts);
}

export function mergeDagger(parts: readonly DaggerBatch[]): DaggerBatch {
  let m = 0;
  for (const p of parts) m += p.m;
  const features = new Float32Array(m * POLICY_FEATURES);
  const labels = new Uint8Array(m);
  const counts: [number, number, number] = [0, 0, 0];
  let decisions = 0;
  let teacherDecisions = 0;
  let row = 0;
  for (const p of parts) {
    features.set(p.features, row * POLICY_FEATURES);
    labels.set(p.labels, row);
    row += p.m;
    decisions += p.decisions;
    teacherDecisions += p.teacherDecisions;
    for (let k = 0; k < 3; k++) counts[k] = (counts[k] as number) + (p.classCounts[k] as number);
  }
  return { m, features, labels, decisions, teacherDecisions, classCounts: counts };
}

/**
 * Cross-entropy fit of the actor to labelled cells (in place). Returns the accuracy of the last
 * epoch (argmax = label). Class weights ∝ (n/(3·count))^power, label smoothing keeps the policy
 * stochastic enough for PPO to explore.
 */
export function fitClassifier(
  actor: Mlp,
  features: Float32Array,
  labels: Uint8Array,
  rng: Rng,
  fit: FitConfig,
  /** Epoch range `[from, to)` of the schedule (a Workflow runs a fit in several steps; Adam restarts per range). */
  range: { from: number; to: number } = { from: 0, to: fit.epochs },
): number {
  const n = labels.length;
  if (n < fit.batch) return 0;
  const bs = fit.batch;
  const ws = actor.createWorkspace(bs);
  const xb = new Float64Array(bs * POLICY_FEATURES);
  const d = new Float64Array(bs * 3);
  const grads = new Float64Array(actor.params.length);
  const adam = newAdam(actor.params.length);
  const p = new Float64Array(3);
  const counts = [0, 0, 0];
  for (let i = 0; i < n; i++) counts[labels[i] as number] = (counts[labels[i] as number] as number) + 1;
  const w = counts.map((c) => (c > 0 ? (n / (3 * c)) ** fit.weightPower : 0));
  let acc = 0;
  for (let epoch = range.from; epoch < Math.min(range.to, fit.epochs); epoch++) {
    const frac = fit.epochs > 1 ? epoch / (fit.epochs - 1) : 0;
    const lr = fit.lr * (fit.lrFinal + (1 - fit.lrFinal) * 0.5 * (1 + Math.cos(Math.PI * frac)));
    const adamCfg: AdamConfig = { ...DEFAULT_ADAM, lr };
    const perm = rng.permutation(n);
    let correct = 0;
    let seen = 0;
    for (let i = 0; i + bs <= n; i += bs) {
      for (let b = 0; b < bs; b++) {
        const r = perm[i + b] as number;
        for (let f = 0; f < POLICY_FEATURES; f++) {
          xb[b * POLICY_FEATURES + f] = features[r * POLICY_FEATURES + f] as number;
        }
      }
      const out = actor.forwardWs(ws, xb, bs);
      for (let b = 0; b < bs; b++) {
        const a = labels[perm[i + b] as number] as number;
        softmax3(out, b * 3, p);
        let best = 0;
        for (let k = 1; k < 3; k++) if ((p[k] as number) > (p[best] as number)) best = k;
        if (best === a) correct++;
        seen++;
        for (let k = 0; k < 3; k++) {
          const target = k === a ? 1 - fit.smoothing : fit.smoothing / 2;
          d[b * 3 + k] = (((p[k] as number) - target) * (w[a] as number)) / bs;
        }
      }
      grads.fill(0);
      actor.backward(ws, d, bs, grads);
      clipGradNorm(grads, 5);
      adamStep(actor.params, grads, adam, adamCfg);
    }
    acc = seen > 0 ? correct / seen : 0;
  }
  return acc;
}

/** JSON form of a batch (float32 base64), for hand-over between Workflow steps via R2. */
export interface DaggerBatchJson {
  m: number;
  features: string;
  labels: string;
  decisions: number;
  teacherDecisions: number;
  classCounts: [number, number, number];
}

export function daggerBatchToJson(b: DaggerBatch): DaggerBatchJson {
  return {
    m: b.m,
    features: encodeF32(b.features),
    labels: encodeF32(b.labels),
    decisions: b.decisions,
    teacherDecisions: b.teacherDecisions,
    classCounts: b.classCounts,
  };
}

export function daggerBatchFromJson(j: DaggerBatchJson): DaggerBatch {
  return {
    m: j.m,
    features: Float32Array.from(decodeF32(j.features)),
    labels: Uint8Array.from(decodeF32(j.labels)),
    decisions: j.decisions,
    teacherDecisions: j.teacherDecisions,
    classCounts: j.classCounts,
  };
}
