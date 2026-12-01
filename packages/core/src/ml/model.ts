/**
 * Model file format (`ams-model` v1): compact JSON shared by the trainer, the registry (R2
 * `models/{kind}/{version}.json`), the CLI (`--model file`) and the in-Worker / in-browser
 * inference wrappers. Weights are little-endian float32 in base64; preprocessing travels with
 * the model so inference needs nothing else.
 */
import { z } from "zod";
import { decodeF32, encodeF32 } from "./codec.ts";
import { type Activation, Mlp, paramCount } from "./mlp.ts";

export const MODEL_FORMAT = "ams-model";
export const MODEL_VERSION = 1;

export const MODEL_KINDS = ["mlp-predictor", "rl-policy", "scheduler-cost"] as const;
export type ModelKind = (typeof MODEL_KINDS)[number];

const NetworkSchema = z.object({
  sizes: z.array(z.number().int().min(1)).min(2),
  activation: z.enum(["tanh", "relu", "silu", "identity"]),
  /** float32 little-endian, base64. */
  weights: z.string(),
  count: z.number().int().min(1),
});
export type NetworkSpec = z.infer<typeof NetworkSchema>;

const StandardizerSchema = z.object({
  names: z.array(z.string()),
  mean: z.array(z.number()),
  std: z.array(z.number().positive()),
});

const OutputSchema = z.object({
  names: z.array(z.string()),
  mean: z.array(z.number()),
  std: z.array(z.number().positive()),
  /** `log10`: the network predicts log₁₀ of the quantity. */
  transform: z.array(z.enum(["log10", "none"])),
});

export const MlModelFileSchema = z.object({
  format: z.literal(MODEL_FORMAT),
  version: z.literal(MODEL_VERSION),
  kind: z.enum(MODEL_KINDS),
  name: z.string(),
  /** Named networks: `main` (predictor, cost model) or `actor` + `critic` (PPO). */
  networks: z.record(z.string(), NetworkSchema),
  preprocessing: z.object({
    inputs: StandardizerSchema.optional(),
    outputs: OutputSchema.optional(),
    /** Free-form, kind-specific description (feature set version, action list …). */
    extra: z.record(z.string(), z.unknown()).default({}),
  }),
  training: z.object({
    seed: z.number().int(),
    profile: z.string(),
    source: z.string(),
    samples: z.number().int().min(0),
    /** Epochs (MLP) or PPO iterations. */
    iterations: z.number().int().min(0),
    hyperparameters: z.record(z.string(), z.unknown()).default({}),
    metrics: z.record(z.string(), z.number()),
    /** Down-sampled training curves (≤ 400 points each). */
    curves: z.record(z.string(), z.array(z.number())).default({}),
    notes: z.array(z.string()).default([]),
  }),
});
export type MlModelFile = z.infer<typeof MlModelFileSchema>;

export function packNetwork(mlp: Mlp): NetworkSpec {
  return {
    sizes: [...mlp.sizes],
    activation: mlp.activation,
    weights: encodeF32(mlp.params),
    count: mlp.params.length,
  };
}

export function unpackNetwork(spec: NetworkSpec): Mlp {
  if (spec.count !== paramCount(spec.sizes)) {
    throw new Error(
      `network declares ${spec.count} weights, architecture needs ${paramCount(spec.sizes)}`,
    );
  }
  const weights = decodeF32(spec.weights);
  if (weights.length !== spec.count) {
    throw new Error(`weights payload has ${weights.length} values, expected ${spec.count}`);
  }
  for (let i = 0; i < weights.length; i++) {
    if (!Number.isFinite(weights[i])) throw new Error("model contains non-finite weights");
  }
  return new Mlp({ sizes: spec.sizes, activation: spec.activation as Activation }, weights);
}

export type ParsedModel = { ok: true; model: MlModelFile } | { ok: false; error: string };

/**
 * Validates untrusted JSON (text or object) as a model file, including a decode check of every
 * network. Never throws — a missing/corrupt model must degrade to the heuristic fallback.
 */
export function parseModelFile(input: unknown, expectKind?: ModelKind): ParsedModel {
  try {
    const json = typeof input === "string" ? (JSON.parse(input) as unknown) : input;
    const r = MlModelFileSchema.safeParse(json);
    if (!r.success) {
      return { ok: false, error: `invalid model file: ${r.error.issues[0]?.message ?? "schema"}` };
    }
    if (expectKind && r.data.kind !== expectKind) {
      return { ok: false, error: `expected model kind ${expectKind}, got ${r.data.kind}` };
    }
    for (const net of Object.values(r.data.networks)) unpackNetwork(net);
    return { ok: true, model: r.data };
  } catch (e) {
    return { ok: false, error: `invalid model file: ${(e as Error).message}` };
  }
}

/** Down-sample a curve to at most `max` points (keeps first and last). */
export function thinCurve(values: readonly number[], max = 400): number[] {
  if (values.length <= max) return [...values];
  const out: number[] = [];
  for (let i = 0; i < max; i++) {
    out.push(values[Math.round((i * (values.length - 1)) / (max - 1))] as number);
  }
  return out;
}
