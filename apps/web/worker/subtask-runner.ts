/**
 * Edge fan-out target. The run coordinator invokes `run` over a service binding of the same Worker
 * (`SUBTASKS` in `cloudflare.config.ts`): every call is a separate Worker invocation, so subtasks of
 * an iteration can run in parallel isolates. The entrypoint is reachable only through the binding,
 * not from the public internet.
 */
import { WorkerEntrypoint } from "cloudflare:workers";
import { runSubtask, type SubtaskCall, type SubtaskReply } from "./execution/subtask-run.ts";

export class SubtaskRunner extends WorkerEntrypoint<Env> {
  async run(call: SubtaskCall): Promise<SubtaskReply> {
    return runSubtask(call);
  }
}
