/**
 * System Monitor (SPEC §3.7, thesis 3.31, 3.40): measures the efficiency vector E from the
 * executed plan and checks membership in the admissible region
 * E_dop = { error ≤ ε, time ≤ budget, memory ≤ limit }.
 */
import type { EfficiencyVector, ExecutionPlan, ModelResult } from "../control.ts";
import type { SystemMonitor } from "../modules.ts";
import type { ProblemSpec } from "../problems.ts";
import type { Resource } from "../strategy.ts";

const resourceOf = (unitId: string): string => unitId.split("#")[0] ?? unitId;

export class SystemMonitorImpl implements SystemMonitor {
  constructor(private readonly resources: readonly Resource[]) {}

  /** Memory limit of the resources a plan uses: Σ capacity·memoryMB (∞ when unknown). */
  memoryLimitMB(plan: ExecutionPlan): number {
    const used = new Set(plan.assignments.map((a) => resourceOf(a.resourceId)));
    let total = 0;
    for (const r of this.resources) {
      if (!used.has(r.id)) continue;
      if (r.memoryMB === undefined) return Number.POSITIVE_INFINITY;
      total += r.memoryMB * r.capacity;
    }
    return total || Number.POSITIVE_INFINITY;
  }

  /**
   * E = (time, ρⱼ per resource, memory, error, convergence, criteria flags).
   * `elapsedMs` is the makespan the plan was executed in (T_avail of ρⱼ = t_busy,j / T_avail).
   */
  observe(
    result: ModelResult,
    plan: ExecutionPlan,
    spec: ProblemSpec,
    elapsedMs: number,
  ): EfficiencyVector {
    const busy = new Map<string, number>();
    for (const a of plan.assignments) {
      const id = resourceOf(a.resourceId);
      busy.set(id, (busy.get(id) ?? 0) + ((a.finish ?? 0) - (a.start ?? 0)));
    }
    const utilization: Record<string, number> = {};
    for (const [id, b] of busy) {
      const cap = this.resources.find((r) => r.id === id)?.capacity ?? 1;
      utilization[id] = elapsedMs > 0 ? Math.min(1, b / (cap * elapsedMs)) : 0;
    }
    const error = result.scalars.error ?? Number.POSITIVE_INFINITY;
    const memoryMB = result.scalars.memoryMB ?? 0;
    const limit = this.memoryLimitMB(plan);
    const criteria = {
      error: error <= spec.tolerance,
      time: elapsedMs <= spec.timeBudgetMs,
      memory: memoryMB <= limit,
    };
    return {
      timeMs: elapsedMs,
      utilization,
      memoryMB,
      error: Number.isFinite(error) ? error : Number.MAX_VALUE,
      converged: criteria.error,
      criteria,
      admissible: criteria.error && criteria.time && criteria.memory,
    };
  }

  /** max ρ − min ρ over the used resources (trigger of the scheduler-local correction U′). */
  imbalance(e: EfficiencyVector): number {
    const v = Object.values(e.utilization);
    return v.length ? Math.max(...v) - Math.min(...v) : 0;
  }
}
