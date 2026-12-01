/**
 * `ams metrics <json|@file|->` — the SPEC §3.9 metrics as a pure command.
 *
 * Input (all sections optional):
 *   { "num": [...], "ref": [...], "scale": 1, "nearZero": 1e-6,
 *     "speedup": { "t1": 10, "tp": 2, "p": 8 },
 *     "integral": { "eBase": 5.8, "eAdaptive": 1.4, "tBase": 1, "tAdaptive": 0.13 } }
 * Output: the corresponding `pointErrors`, `field`, `speedup`, `integralEfficiency` sections.
 */
import { z } from "zod";
import {
  fieldErrors,
  integralEfficiency,
  parallelEfficiency,
  relativePointError,
  speedup,
} from "../../src/index.ts";
import { invalidInput, print, readJsonArg, usageError } from "./shared.ts";

const Num = z.number();
const InputSchema = z
  .object({
    num: z.array(Num).min(1).optional(),
    ref: z.array(Num).min(1).optional(),
    scale: z.number().positive().optional(),
    nearZero: z.number().positive().optional(),
    speedup: z
      .object({
        t1: z.number().positive(),
        tp: z.number().positive(),
        p: z.number().positive().optional(),
      })
      .optional(),
    integral: z
      .object({
        eBase: z.number().nonnegative(),
        eAdaptive: z.number().positive(),
        tBase: z.number().positive(),
        tAdaptive: z.number().positive(),
      })
      .optional(),
  })
  .refine((v) => (v.num === undefined) === (v.ref === undefined), {
    message: "num and ref must be given together",
    path: ["num"],
  })
  .refine((v) => v.num === undefined || v.ref === undefined || v.num.length === v.ref.length, {
    message: "num and ref must have the same length",
    path: ["ref"],
  })
  .refine((v) => v.num || v.speedup || v.integral, {
    message: "give at least one of num/ref, speedup, integral",
    path: [],
  });

export async function runMetrics(argv: string[]): Promise<number> {
  const source = argv[0];
  if (!source || argv.length > 1) return usageError("usage", "usage: ams metrics <json|@file|->");
  let json: unknown;
  try {
    json = readJsonArg(source);
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code) {
      return usageError("io_error", `cannot read ${source}: ${(e as Error).message}`);
    }
    return invalidInput("invalid_json", (e as Error).message);
  }
  const parsed = InputSchema.safeParse(json);
  if (!parsed.success) {
    return invalidInput(
      "validation_error",
      `${parsed.error.issues.length} validation issue(s)`,
      parsed.error.issues.map((i) => ({
        path: i.path.map(String).join("."),
        code: i.code,
        message: i.message,
      })),
    );
  }
  const v = parsed.data;
  const out: Record<string, unknown> = {};
  if (v.num && v.ref) {
    let scale = v.scale;
    if (scale === undefined) {
      scale = Math.max(...v.ref.map(Math.abs));
      if (scale === 0) scale = 1;
    }
    out.pointErrors = v.num.map((n, i) => {
      const r = v.ref?.[i] as number;
      const e = relativePointError(n, r, {
        scale,
        ...(v.nearZero ? { nearZero: v.nearZero } : {}),
      });
      return { num: n, ref: r, relativePercent: e.percent, fallback: e.fallback };
    });
    out.field = fieldErrors(v.num, v.ref);
  }
  if (v.speedup) {
    const s = speedup(v.speedup.t1, v.speedup.tp);
    out.speedup = {
      speedup: s,
      ...(v.speedup.p ? { parallelEfficiency: parallelEfficiency(s, v.speedup.p) } : {}),
    };
  }
  if (v.integral) out.integralEfficiency = integralEfficiency(v.integral);
  print(out);
  return 0;
}
