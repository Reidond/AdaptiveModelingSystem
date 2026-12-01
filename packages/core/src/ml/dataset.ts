/**
 * Supervised datasets (row-major float32) and their JSON form (`ams-dataset` v1) used to move
 * generated solver data between Workflow steps through R2.
 */
import { decodeF32, encodeF32 } from "./codec.ts";

export interface Dataset {
  inputDim: number;
  outputDim: number;
  n: number;
  /** n × inputDim, row-major. */
  x: Float64Array;
  /** n × outputDim, row-major. */
  y: Float64Array;
  inputNames: string[];
  outputNames: string[];
  /** Per-output transform the *targets were stored in* (`log10`: y = log₁₀ value). */
  outputTransform: Array<"log10" | "none">;
  /** Free-form provenance (generator, seeds, solver configs …). */
  meta: Record<string, unknown>;
}

/** Appends rows with float32 rounding (so storage round-trips are exact). */
export class DatasetBuilder {
  private readonly xs: number[] = [];
  private readonly ys: number[] = [];
  private rows = 0;

  constructor(
    private readonly inputNames: string[],
    private readonly outputNames: string[],
    private readonly outputTransform: Array<"log10" | "none">,
    private readonly meta: Record<string, unknown> = {},
  ) {}

  add(x: readonly number[], y: readonly number[]): void {
    if (x.length !== this.inputNames.length || y.length !== this.outputNames.length) {
      throw new Error("sample dimensions do not match the dataset schema");
    }
    if (!x.every(Number.isFinite) || !y.every(Number.isFinite)) return; // drop degenerate runs
    for (const v of x) this.xs.push(Math.fround(v));
    for (const v of y) this.ys.push(Math.fround(v));
    this.rows++;
  }

  get size(): number {
    return this.rows;
  }

  build(): Dataset {
    return {
      inputDim: this.inputNames.length,
      outputDim: this.outputNames.length,
      n: this.rows,
      x: Float64Array.from(this.xs),
      y: Float64Array.from(this.ys),
      inputNames: [...this.inputNames],
      outputNames: [...this.outputNames],
      outputTransform: [...this.outputTransform],
      meta: this.meta,
    };
  }
}

export interface DatasetJson {
  format: "ams-dataset";
  version: 1;
  n: number;
  inputNames: string[];
  outputNames: string[];
  outputTransform: Array<"log10" | "none">;
  meta: Record<string, unknown>;
  x: string;
  y: string;
}

export function datasetToJson(d: Dataset): DatasetJson {
  return {
    format: "ams-dataset",
    version: 1,
    n: d.n,
    inputNames: d.inputNames,
    outputNames: d.outputNames,
    outputTransform: d.outputTransform,
    meta: d.meta,
    x: encodeF32(d.x.subarray(0, d.n * d.inputDim)),
    y: encodeF32(d.y.subarray(0, d.n * d.outputDim)),
  };
}

export function datasetFromJson(j: DatasetJson): Dataset {
  if (j.format !== "ams-dataset" || j.version !== 1) throw new Error("not an ams-dataset v1 file");
  const inputDim = j.inputNames.length;
  const outputDim = j.outputNames.length;
  const x = decodeF32(j.x);
  const y = decodeF32(j.y);
  if (x.length !== j.n * inputDim || y.length !== j.n * outputDim) {
    throw new Error("dataset payload size does not match its header");
  }
  return {
    inputDim,
    outputDim,
    n: j.n,
    x,
    y,
    inputNames: j.inputNames,
    outputNames: j.outputNames,
    outputTransform: j.outputTransform,
    meta: j.meta,
  };
}

/** Concatenate datasets with identical schemas (batches produced by parallel workers). */
export function concatDatasets(parts: readonly Dataset[]): Dataset {
  const first = parts[0];
  if (!first) throw new Error("no datasets to concatenate");
  let n = 0;
  for (const p of parts) {
    if (p.inputDim !== first.inputDim || p.outputDim !== first.outputDim) {
      throw new Error("cannot concatenate datasets with different schemas");
    }
    n += p.n;
  }
  const x = new Float64Array(n * first.inputDim);
  const y = new Float64Array(n * first.outputDim);
  let row = 0;
  for (const p of parts) {
    x.set(p.x.subarray(0, p.n * p.inputDim), row * first.inputDim);
    y.set(p.y.subarray(0, p.n * p.outputDim), row * first.outputDim);
    row += p.n;
  }
  // Per-row provenance arrays (`meta.diagnostics.*`) stay aligned with the rows: a part without them
  // (e.g. knowledge-base samples next to traced solver runs) contributes `null` for each of its rows.
  const diagOf = (p: Dataset): Record<string, unknown[]> | undefined =>
    p.meta.diagnostics as Record<string, unknown[]> | undefined;
  const keys = new Set(parts.flatMap((p) => Object.keys(diagOf(p) ?? {})));
  const merged: Record<string, unknown[]> = {};
  for (const key of keys) {
    merged[key] = parts.flatMap((p) => diagOf(p)?.[key] ?? new Array<null>(p.n).fill(null));
  }
  const { diagnostics: _first, ...baseMeta } = first.meta;
  return {
    ...first,
    n,
    x,
    y,
    meta: { ...baseMeta, parts: parts.length, ...(keys.size ? { diagnostics: merged } : {}) },
  };
}
