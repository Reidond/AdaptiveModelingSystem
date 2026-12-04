/**
 * Independent evidence that the hand-written trainer is correct (M3g), black-box:
 *
 *  1. `ams gradcheck` — analytic gradients of the MLP backprop and every training loss (MSE / Huber,
 *     the PPO actor's clipped surrogate, entropy and KL(π ‖ π_ref), the critic's value loss, the
 *     policy cross-entropy) against central finite differences, in float64. Asserts < 1e-6 per
 *     parameter tensor, full branch coverage of the kinks, and that deliberately wrong gradients fail.
 *  2. `ams train-trace` replayed in TensorFlow.js (`@tensorflow/tfjs-core`, cpu backend; a test-only
 *     devDependency): the same data, initial weights, loss and Adam settings must give the same
 *     per-epoch loss curves (up to tfjs's float32 arithmetic).
 *
 * The CLI is spawned as a process; nothing imports product code.
 */
import * as tf from "@tensorflow/tfjs-core";
// tfjs-core registers its gradients only through this side-effect module (the `@tensorflow/tfjs`
// bundle does it for you); the ESM sources are inlined by Vitest (tests/vitest.config.ts).
import "@tensorflow/tfjs-core/dist/register_all_gradients";
import "@tensorflow/tfjs-backend-cpu";
import { beforeAll, describe, expect, it } from "vitest";
import { ams, amsJson } from "./ams-cli.ts";
import type { Json } from "./helpers.ts";

const TOLERANCE = 1e-6;

describe("ams gradcheck — analytic gradients vs finite differences", () => {
  let report: Json;

  beforeAll(() => {
    const r = ams(["gradcheck"]);
    expect(r.code, r.stderr).toBe(0);
    report = JSON.parse(r.stdout);
  }, 120_000);

  it("states its method: 4-point central differences, float64 tolerance 1e-6", () => {
    expect(report.method.tolerance).toBe(TOLERANCE);
    expect(report.method.stencil).toMatch(/8\(f\(θ\+h\) − f\(θ−h\)\)/);
    expect(report.method.h).toBeGreaterThan(0);
    expect(report.summary.passed).toBe(true);
    expect(report.summary.cases).toBe(report.cases.length);
  });

  it("every parameter tensor of every check agrees to < 1e-6 and no kink is crossed", () => {
    for (const c of report.cases) {
      expect(c.kinkCrossings, c.id).toBe(0);
      expect(c.maxRelErr, c.id).toBeLessThan(TOLERANCE);
      expect(c.tensors.length, c.id).toBe(2 * (c.sizes.length - 1));
      for (const t of c.tensors) {
        expect(t.maxRelErr, `${c.id} ${t.name}`).toBeLessThan(TOLERANCE);
        expect(t.maxAbsGrad, `${c.id} ${t.name}`).toBeGreaterThan(0);
      }
      expect(c.params, c.id).toBe(
        c.tensors.reduce(
          (s: number, t: Json) => s + t.shape.reduce((a: number, b: number) => a * b, 1),
          0,
        ),
      );
      if (c.kinkMargin !== null)
        expect(c.kinkMargin, c.id).toBeGreaterThanOrEqual(report.method.margin);
    }
    expect(report.summary.worstRelErr).toBe(
      Math.max(...report.cases.map((c: Json) => c.maxRelErr)),
    );
  });

  it("covers the MLP regressors: MSE and Huber, every activation, 0 to 5 hidden layers", () => {
    const mlp = report.cases.filter((c: Json) => c.group === "mlp");
    expect(new Set(mlp.map((c: Json) => c.activation))).toEqual(
      new Set(["tanh", "relu", "silu", "identity"]),
    );
    expect(new Set(mlp.map((c: Json) => c.loss))).toEqual(new Set(["mse", "huber(δ=1)"]));
    expect(new Set(mlp.map((c: Json) => c.sizes.length - 2))).toEqual(new Set([0, 1, 3, 5]));
    for (const act of ["tanh", "relu", "silu", "identity"]) {
      for (const loss of ["mse", "huber(δ=1)"]) {
        const depths = mlp
          .filter((c: Json) => c.activation === act && c.loss === loss)
          .map((c: Json) => c.sizes.length - 2);
        expect(depths.filter((d: number) => d > 0).length, `${act} ${loss}`).toBe(3);
      }
    }
    // Both sides of every kink are exercised.
    for (const c of mlp) {
      if (c.loss.startsWith("huber")) {
        expect(c.coverage.huberQuadratic, c.id).toBeGreaterThan(0);
        expect(c.coverage.huberLinear, c.id).toBeGreaterThan(0);
      }
      if (c.activation === "relu" && c.sizes.length > 2) {
        expect(c.coverage.reluActive, c.id).toBeGreaterThan(0);
        expect(c.coverage.reluInactive, c.id).toBeGreaterThan(0);
      }
    }
  });

  it("covers the PPO actor terms alone and together, with clipped and unclipped samples", () => {
    const byId = new Map(report.cases.map((c: Json) => [c.id, c]));
    for (const id of [
      "ppo-actor/surrogate",
      "ppo-actor/entropy",
      "ppo-actor/kl",
      "ppo-actor/production",
      "ppo-critic/value",
      "classifier/dagger",
      "classifier/bc",
    ]) {
      expect(byId.has(id), id).toBe(true);
    }
    for (const id of ["ppo-actor/surrogate", "ppo-actor/production"]) {
      const c = byId.get(id) as Json;
      expect(c.coverage.clippedSamples, id).toBeGreaterThan(0);
      expect(c.coverage.clippedSamples, id).toBeLessThan(c.coverage.rows);
      expect(c.coverage.ratioBelowClip, id).toBeGreaterThan(0);
      expect(c.coverage.ratioAboveClip, id).toBeGreaterThan(0);
      expect(c.coverage.ratioInsideClip, id).toBeGreaterThan(0);
    }
    const prod = byId.get("ppo-actor/production") as Json;
    expect(prod.description).toMatch(/0\.001·H \+ 1·KL/);
    const critic = byId.get("ppo-critic/value") as Json;
    expect(critic.coverage.huberQuadratic).toBeGreaterThan(0);
    expect(critic.coverage.huberLinear).toBeGreaterThan(0);
    // The production policy shape: 16 features → 32 → 32 → 3 actions.
    expect(prod.sizes).toEqual([16, 32, 32, 3]);
  });

  it("rejects deliberately wrong gradients (the check can see a 1e-5 relative error)", () => {
    const byId = new Map(report.controls.map((c: Json) => [c.id, c]));
    expect(report.summary.controlsDetected).toBe(true);
    expect((byId.get("control/wrong-activation-derivative") as Json).maxRelErr).toBeGreaterThan(
      1e-2,
    );
    const scaled = (byId.get("control/scaled-gradient") as Json).maxRelErr;
    expect(scaled).toBeGreaterThan(5e-6);
    expect(scaled).toBeLessThan(2e-5);
  });

  it("passes on another seed; fails (exit 1) when the step is too coarse or the controls go unseen", () => {
    const other = amsJson(["gradcheck", "--seed", "7", "--summary"]);
    expect(other.summary.passed).toBe(true);
    expect(other.summary.worstRelErr).toBeLessThan(TOLERANCE);
    const coarse = ams(["gradcheck", "--h", "0.5", "--batch", "4", "--summary"]);
    expect(coarse.code).toBe(1);
    const j = JSON.parse(coarse.stdout);
    expect(j.summary.passed).toBe(false);
    expect(j.summary.worstRelErr).toBeGreaterThan(TOLERANCE);
    // A huge error floor hides the 1e-5 control: the run must not count as a pass.
    const blind = ams(["gradcheck", "--floor", "100", "--batch", "4", "--summary"]);
    expect(blind.code).toBe(1);
    const b = JSON.parse(blind.stdout);
    expect(b.summary.worstRelErr).toBeLessThan(TOLERANCE);
    expect(b.summary.controlsDetected).toBe(false);
    expect(b.summary.passed).toBe(false);
  }, 90_000);

  it("rejects invalid options with a usage error", () => {
    for (const args of [
      ["--h", "-1"],
      ["--batch", "2.5"],
      ["--seed", "x"],
    ]) {
      const r = ams(["gradcheck", ...args]);
      expect(r.code, args.join(" ")).toBe(2);
      expect(JSON.parse(r.stderr).error.code).toBe("usage");
    }
  });
});

// ───────────────────────────── reference library ─────────────────────────────

interface Replay {
  train: number[];
  val: number[];
  final: number[];
}

/** Trains the traced network in TensorFlow.js (float32) from the traced initial weights. */
function replay(trace: Json, lrScale = 1): Replay {
  const { sizes, activation, loss, huberDelta, adam, epochs } = trace.config;
  const vars = trace.layout.map((t: Json) =>
    tf.variable(tf.tensor(trace.init.slice(t.offset, t.offset + t.size), t.shape)),
  ) as tf.Variable[];
  const act = (z: tf.Tensor): tf.Tensor =>
    activation === "tanh"
      ? tf.tanh(z)
      : activation === "relu"
        ? tf.relu(z)
        : activation === "silu"
          ? tf.mul(z, tf.sigmoid(z))
          : z;
  const forward = (x: tf.Tensor): tf.Tensor => {
    let h = x;
    for (let l = 0; l + 1 < sizes.length; l++) {
      h = tf.add(tf.matMul(h, vars[2 * l] as tf.Variable), vars[2 * l + 1] as tf.Variable);
      if (l + 2 < sizes.length) h = act(h);
    }
    return h;
  };
  const lossOf = (x: tf.Tensor, y: tf.Tensor): tf.Scalar =>
    (loss === "huber"
      ? tf.losses.huberLoss(y, forward(x), undefined, huberDelta)
      : tf.mul(0.5, tf.losses.meanSquaredError(y, forward(x)))) as tf.Scalar;
  const xT = tf.tensor2d(trace.train.x, [trace.train.n, sizes[0]]);
  const yT = tf.tensor2d(trace.train.y, [trace.train.n, sizes.at(-1)]);
  const xV = tf.tensor2d(trace.val.x, [trace.val.n, sizes[0]]);
  const yV = tf.tensor2d(trace.val.y, [trace.val.n, sizes.at(-1)]);
  const opt = tf.train.adam(adam.lr * lrScale, adam.beta1, adam.beta2, adam.eps);
  const out: Replay = { train: [], val: [], final: [] };
  for (let e = 0; e < epochs; e++) {
    const cost = opt.minimize(() => lossOf(xT, yT), true, vars) as tf.Scalar;
    out.train.push((cost.dataSync() as Float32Array)[0] as number);
    cost.dispose();
    const v = tf.tidy(() => lossOf(xV, yV));
    out.val.push((v.dataSync() as Float32Array)[0] as number);
    v.dispose();
  }
  for (const v of vars) out.final.push(...(v.dataSync() as Float32Array));
  opt.dispose();
  tf.dispose([...vars, xT, yT, xV, yV]);
  return out;
}

const maxRelDiff = (a: number[], b: number[]): number =>
  Math.max(...a.map((x, i) => Math.abs(x - (b[i] as number)) / Math.abs(x)));

describe("ams train-trace — the MLP trainer agrees with TensorFlow.js", () => {
  beforeAll(async () => {
    await tf.setBackend("cpu");
    await tf.ready();
  });

  // Smooth activations: the two runs differ only by tfjs's float32 rounding (observed ≈ 2·10⁻⁵).
  // ReLU: float32 rounding flips a few units across the kink, so the paths drift further apart
  // (observed ≈ 10⁻³ on the validation curve), still far below what a 10 % change of the learning
  // rate does (> 10⁻¹).
  for (const [activation, loss, tol] of [
    ["tanh", "huber", 1e-4],
    ["relu", "mse", 5e-3],
    ["silu", "huber", 1e-4],
  ] as const) {
    it(`${activation} + ${loss}: same per-epoch losses and weights after 300 full-batch Adam epochs`, () => {
      const trace = amsJson(["train-trace", "--activation", activation, "--loss", loss]);
      expect(trace.config.batch).toBe("full");
      expect(trace.stopReason).toBe("max-epochs");
      expect(trace.trainCurve).toHaveLength(300);
      expect(trace.init.every((w: number) => Math.fround(w) === w)).toBe(true);
      // Training made progress (both curves fall by more than half), so the comparison is not vacuous.
      expect(trace.trainCurve.at(-1)).toBeLessThan(0.5 * trace.trainCurve[0]);
      expect(trace.valCurve.at(-1)).toBeLessThan(0.5 * trace.valCurve[0]);

      const ref = replay(trace);
      // Epoch 0 is the loss at the shared initial weights: equal up to float32 rounding.
      const e0 = Math.abs((ref.train[0] as number) - trace.trainCurve[0]) / trace.trainCurve[0];
      expect(e0).toBeLessThan(1e-6);
      expect(maxRelDiff(trace.trainCurve, ref.train)).toBeLessThan(tol);
      expect(maxRelDiff(trace.valCurve, ref.val)).toBeLessThan(tol);
      const wMax = Math.max(...trace.final.map(Math.abs));
      const wDiff = Math.max(
        ...trace.final.map((w: number, i: number) => Math.abs(w - (ref.final[i] as number))),
      );
      expect(wDiff / wMax).toBeLessThan(tol);

      // Control: a 10 % different learning rate is clearly told apart by the same comparison.
      const off = replay(trace, 1.1);
      expect(maxRelDiff(trace.trainCurve, off.train)).toBeGreaterThan(1e-2);
    }, 60_000);
  }
});
