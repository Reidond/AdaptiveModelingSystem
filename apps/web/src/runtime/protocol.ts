/** Messages between the pool and its Web Workers. */
import type { MethodId, MethodParams, ModelResult, ProblemSpec, Subtask } from "@ams/core";
import type { SolverMode } from "../../shared/api.ts";

export interface PoolRequest {
  type: "run";
  id: number;
  spec: ProblemSpec;
  method: MethodId;
  params: MethodParams;
  subtask: Subtask;
  iteration: number;
  attempt: number;
  solver: SolverMode;
  /** Work budget in node-steps (the solver throws `WorkBudgetError` beyond it). */
  maxNodeSteps?: number;
}

export type PoolResponse =
  | { type: "done"; id: number; result: ModelResult; wallMs: number }
  | { type: "error"; id: number; message: string }
  /** A Web Worker's request got Cloudflare's Managed Challenge: only the page can reload itself (`lib/challenge.ts`). */
  | { type: "challenge" };

/** Cloudflare marks the response of a request it challenged (WAF "Managed Challenge") with this header. */
export const isChallengeResponse = (res: Response): boolean =>
  res.headers.get("cf-mitigated") === "challenge";
