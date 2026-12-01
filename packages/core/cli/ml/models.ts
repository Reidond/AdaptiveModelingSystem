/**
 * Model resolution for the ML CLI commands: an explicit `--model file`, else the bundled smoke
 * model. Problems never throw: an unreadable or invalid file yields a warning and the heuristic
 * fallback (SPEC §5.4).
 */
import { readFileSync } from "node:fs";
import { BUNDLED_MODELS, type ModelKind } from "../../src/index.ts";

export interface Resolved {
  /** Parsed JSON (untrusted) or `null` when nothing could be loaded. */
  json: unknown;
  source: "file" | "bundled" | "none";
  path?: string;
  warning?: string;
}

const BUNDLED_KEY = {
  "mlp-predictor": "predictor",
  "rl-policy": "policy",
  "scheduler-cost": "cost",
} as const satisfies Record<ModelKind, keyof typeof BUNDLED_MODELS>;

export function resolveModel(
  kind: ModelKind,
  file: string | undefined,
  useBundled = true,
): Resolved {
  if (file !== undefined) {
    try {
      return { json: JSON.parse(readFileSync(file, "utf8")), source: "file", path: file };
    } catch (e) {
      return {
        json: null,
        source: "file",
        path: file,
        warning: `cannot load model ${file}: ${(e as Error).message}; using heuristic fallback`,
      };
    }
  }
  if (useBundled) return { json: BUNDLED_MODELS[BUNDLED_KEY[kind]], source: "bundled" };
  return { json: null, source: "none" };
}
