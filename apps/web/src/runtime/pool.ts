/**
 * Browser CPU pool (`browser-cpu` resource, SPEC §7): a fixed set of Web Workers running `@ams/core`
 * subtasks in parallel on the client's cores. `browser-gpu` is intentionally absent — WebGPU kernels
 * are not implemented, and the system never fakes GPU numbers.
 */
import type { MethodId, MethodParams, ModelResult, ProblemSpec, Subtask } from "@ams/core";
import type { SolverMode } from "../../shared/api.ts";
import { handleChallenge } from "../lib/challenge.ts";
import type { PoolRequest, PoolResponse } from "./protocol.ts";

export interface PoolJob {
  spec: ProblemSpec;
  method: MethodId;
  params: MethodParams;
  subtask: Subtask;
  iteration: number;
  attempt: number;
  solver: SolverMode;
  /** Work budget in node-steps, as given by the coordinator's `browser.work` task. */
  maxNodeSteps?: number;
}

export interface PoolOutcome {
  result: ModelResult;
  wallMs: number;
  /** `browser-cpu#<worker index>` */
  resource: string;
}

interface Slot {
  worker: Worker;
  busy: boolean;
}

/** Pool size from `navigator.hardwareConcurrency` (at least 1, at most 16). */
export function defaultPoolSize(): number {
  const n = typeof navigator === "undefined" ? 1 : navigator.hardwareConcurrency || 1;
  return Math.max(1, Math.min(16, n));
}

export class SubtaskPool {
  readonly size: number;
  private readonly slots: Slot[] = [];
  private readonly waiting: Array<() => void> = [];
  private readonly pending = new Map<
    number,
    { resolve: (o: PoolOutcome) => void; reject: (e: Error) => void; slot: number }
  >();
  private seq = 0;

  constructor(size = defaultPoolSize()) {
    this.size = Math.max(1, Math.min(16, size));
    for (let i = 0; i < this.size; i++) {
      const worker = new Worker(new URL("./pool.worker.ts", import.meta.url), { type: "module" });
      worker.onmessage = (ev: MessageEvent<PoolResponse>) => this.onMessage(i, ev.data);
      worker.onerror = (ev) => this.onCrash(i, ev.message);
      this.slots.push({ worker, busy: false });
    }
  }

  private onMessage(slotIndex: number, m: PoolResponse): void {
    if (m.type === "challenge") {
      handleChallenge(); // a worker cannot reload the page: it asked us to
      return;
    }
    const p = this.pending.get(m.id);
    const slot = this.slots[slotIndex];
    if (!p || !slot) return;
    this.pending.delete(m.id);
    slot.busy = false;
    if (m.type === "done") {
      p.resolve({ result: m.result, wallMs: m.wallMs, resource: `browser-cpu#${slotIndex}` });
    } else p.reject(new Error(m.message));
    this.waiting.shift()?.();
  }

  private onCrash(slotIndex: number, message: string): void {
    for (const [id, p] of this.pending) {
      if (p.slot === slotIndex) {
        this.pending.delete(id);
        p.reject(new Error(message || "worker crashed"));
      }
    }
    const slot = this.slots[slotIndex];
    if (slot) slot.busy = false;
    this.waiting.shift()?.();
  }

  private async acquire(): Promise<number> {
    for (;;) {
      const i = this.slots.findIndex((s) => !s.busy);
      if (i >= 0) {
        (this.slots[i] as Slot).busy = true;
        return i;
      }
      await new Promise<void>((r) => this.waiting.push(r));
    }
  }

  /** Runs a subtask on a free worker (queues when all are busy). */
  async run(job: PoolJob): Promise<PoolOutcome> {
    const slotIndex = await this.acquire();
    const id = ++this.seq;
    const req: PoolRequest = { type: "run", id, ...job };
    return new Promise<PoolOutcome>((resolve, reject) => {
      this.pending.set(id, { resolve, reject, slot: slotIndex });
      (this.slots[slotIndex] as Slot).worker.postMessage(req);
    });
  }

  dispose(): void {
    for (const s of this.slots) s.worker.terminate();
    this.slots.length = 0;
    for (const p of this.pending.values()) p.reject(new Error("pool disposed"));
    this.pending.clear();
  }
}
