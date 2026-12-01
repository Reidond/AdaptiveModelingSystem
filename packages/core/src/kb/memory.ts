/**
 * Knowledge Base K = (X, S, Z, E) — in-memory implementation (the D1-backed one arrives in M3a)
 * with kNN on the normalized feature vector (SPEC §3.8, thesis 3.34–3.36). Neighbours are priors
 * for the Decision Engine; the KB never changes methods by itself.
 */
import type { KnowledgeRecord } from "../control.ts";
import type { TaskFeatures } from "../domain.ts";
import { ComplexityEstimatorImpl } from "../intelligence/complexity.ts";
import type { KnowledgeBase } from "../modules.ts";
import type { ProblemId } from "../problems.ts";

export interface Neighbour {
  record: KnowledgeRecord;
  /** Euclidean distance in the normalized feature space (0 = identical features). */
  distance: number;
}

/** Normalized feature vector: Ñ, G̃, H̃, ν̃, R̃, coupling, dimension/3, multiphysics. */
export function featureVector(
  features: TaskFeatures,
  estimator: ComplexityEstimatorImpl,
): number[] {
  const n = estimator.normalize(features);
  return [
    n.N,
    n.G,
    n.H,
    n.nu,
    n.R,
    Math.min(1, features.coupling ?? 0),
    (features.dimension ?? 1) / 3,
    features.multiphysics ? 1 : 0,
  ];
}

export function featureDistance(a: readonly number[], b: readonly number[]): number {
  let s = 0;
  for (let i = 0; i < a.length; i++) s += ((a[i] ?? 0) - (b[i] ?? 0)) ** 2;
  return Math.sqrt(s);
}

export class InMemoryKnowledgeBase implements KnowledgeBase {
  private readonly records: KnowledgeRecord[] = [];
  private readonly estimator: ComplexityEstimatorImpl;

  constructor(estimator?: ComplexityEstimatorImpl) {
    this.estimator = estimator ?? new ComplexityEstimatorImpl();
  }

  async add(record: KnowledgeRecord): Promise<void> {
    this.records.push(record);
  }

  size(): number {
    return this.records.length;
  }

  all(): readonly KnowledgeRecord[] {
    return this.records;
  }

  async nearest(features: TaskFeatures, k: number): Promise<KnowledgeRecord[]> {
    return this.query(features, k).map((n) => n.record);
  }

  /** k nearest records with distances; optionally restricted to one problem. Ties → insertion order. */
  query(features: TaskFeatures, k: number, opts: { problem?: ProblemId } = {}): Neighbour[] {
    const q = featureVector(features, this.estimator);
    return this.records
      .map((record, i) => ({ record, i }))
      .filter(({ record }) => opts.problem === undefined || record.problem === opts.problem)
      .map(({ record, i }) => ({
        record,
        i,
        distance: featureDistance(q, featureVector(record.features, this.estimator)),
      }))
      .sort((a, b) => a.distance - b.distance || a.i - b.i)
      .slice(0, Math.max(0, k))
      .map(({ record, distance }) => ({ record, distance }));
  }
}
