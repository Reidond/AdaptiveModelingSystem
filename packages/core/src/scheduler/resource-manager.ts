/**
 * Resource Manager (SPEC §6): inventory and allocation of R, with utilization
 * ρⱼ = t_busy,j / T_avail per resource.
 */
import type { ResourceManager } from "../modules.ts";
import type { Resource, Subtask } from "../strategy.ts";

export interface ResourceManagerOptions {
  /** Allow simulated resources (virtual cluster) to be acquired. */
  allowSimulated?: boolean;
}

export class InMemoryResourceManager implements ResourceManager {
  private readonly used = new Map<string, number>();
  private readonly busy = new Map<string, number>();

  constructor(
    private readonly resources: readonly Resource[],
    private readonly options: ResourceManagerOptions = {},
  ) {}

  list(): Resource[] {
    return this.resources.map((r) => ({ ...r }));
  }

  /** Free parallel units of a resource. */
  free(resourceId: string): number {
    const r = this.resources.find((x) => x.id === resourceId);
    return r ? r.capacity - (this.used.get(resourceId) ?? 0) : 0;
  }

  /** Reserve one unit on the fastest admissible resource with room for the subtask's memory. */
  acquire(subtask: Subtask): Resource | null {
    let best: Resource | null = null;
    for (const r of this.resources) {
      if (!r.available || (r.simulated && !this.options.allowSimulated)) continue;
      if (subtask.admissibleKinds && !subtask.admissibleKinds.includes(r.kind)) continue;
      if (
        r.memoryMB !== undefined &&
        subtask.memoryMB !== undefined &&
        subtask.memoryMB > r.memoryMB
      )
        continue;
      if (this.free(r.id) <= 0) continue;
      if (
        !best ||
        r.relativeSpeed > best.relativeSpeed ||
        (r.relativeSpeed === best.relativeSpeed && this.free(r.id) > this.free(best.id))
      ) {
        best = r;
      }
    }
    if (best) this.used.set(best.id, (this.used.get(best.id) ?? 0) + 1);
    return best ? { ...best } : null;
  }

  release(resourceId: string, _subtask: Subtask): void {
    this.used.set(resourceId, Math.max(0, (this.used.get(resourceId) ?? 0) - 1));
  }

  /** Account busy time of one unit of a resource. */
  recordBusy(resourceId: string, duration: number): void {
    this.busy.set(resourceId, (this.busy.get(resourceId) ?? 0) + duration);
  }

  /** ρⱼ = t_busy,j / (capacity·T_avail) per resource. */
  utilization(elapsed: number): Record<string, number> {
    const out: Record<string, number> = {};
    for (const r of this.resources) {
      const avail = r.capacity * elapsed;
      out[r.id] = avail > 0 ? Math.min(1, (this.busy.get(r.id) ?? 0) / avail) : 0;
    }
    return out;
  }
}
