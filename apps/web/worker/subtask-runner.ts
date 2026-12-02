/**
 * Edge fan-out target. The run coordinator invokes `run` over a service binding of the same Worker
 * (`SUBTASKS` in `cloudflare.config.ts`): every call is a separate Worker invocation, so subtasks of
 * an iteration can run in parallel isolates. The entrypoint is reachable only through the binding,
 * not from the public internet.
 */

import { WorkerEntrypoint } from "cloudflare:workers";
import type { ExperimentResult } from "@ams/core";
import { type ExperimentRequest, runExperimentRequest } from "./execution/experiment-run.ts";
import { runSubtask, type SubtaskCall, type SubtaskReply } from "./execution/subtask-run.ts";

export class SubtaskRunner extends WorkerEntrypoint<Env> {
  async run(call: SubtaskCall): Promise<SubtaskReply> {
    return runSubtask(call);
  }

  /** One experiment of `/api/experiments` (computed here so the caller can time the round trip). */
  async experiment(req: ExperimentRequest): Promise<ExperimentResult> {
    return runExperimentRequest(req);
  }
}
