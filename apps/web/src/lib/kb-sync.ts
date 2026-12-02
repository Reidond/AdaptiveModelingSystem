/**
 * Keeps the knowledge base in step with the runs the app sees: a run writes its record `kb-<runId>`
 * just before it reaches a terminal state, so whenever any cached run (a run page, the dashboard's
 * list, the live socket's refetches) turns terminal, the KB lists are invalidated — an open KB page
 * refetches at once, a closed one refetches when it is next opened instead of showing a 15 s old copy.
 *
 * One subscriber on the query cache covers every place that sees a run finish, so no page has to
 * remember to do it. Records are immutable (`staleTime: Infinity` on the record page), so they are
 * left alone.
 */
import type { Query, QueryClient } from "@tanstack/react-query";
import type { RunDetail, RunListResponse, RunState } from "../../shared/api.ts";

const FINISHED: ReadonlySet<RunState> = new Set<RunState>(["succeeded", "failed", "cancelled"]);

interface Seen {
  id: string;
  status: RunState;
  finishedAt: number | null;
}

/** The runs a cache entry holds: `["run", id]` is one run, `["runs", …]` a list (not `["run", id, "iterations"]`). */
function runsOf(query: Query): Seen[] {
  const [head, , tail] = query.queryKey;
  const data = query.state.data as RunDetail | RunListResponse | undefined;
  if (!data) return [];
  if (head === "runs" && "runs" in data) return data.runs;
  if (head === "run" && tail === undefined && "status" in data) return [data];
  return [];
}

/** Invalidates the KB lists and the live probe (not the immutable records). */
export function invalidateKb(qc: QueryClient): void {
  void qc.invalidateQueries({ queryKey: ["kb"], predicate: (q) => q.queryKey[1] !== "record" });
}

/**
 * Subscribes to the query cache of `qc`. A run counts when it was seen unfinished and is now finished,
 * or when it finished after this page was loaded (a short run can go from queued to done between two
 * polls of the dashboard); each run once. Returns the unsubscribe function.
 */
export function syncKbWithRuns(qc: QueryClient): () => void {
  const loadedAt = Date.now();
  const unfinished = new Set<string>();
  const handled = new Set<string>();
  return qc.getQueryCache().subscribe((event) => {
    if (event.type !== "updated" || event.action.type !== "success") return;
    let finished = false;
    for (const run of runsOf(event.query)) {
      if (!FINISHED.has(run.status)) {
        unfinished.add(run.id);
        continue;
      }
      if (handled.has(run.id)) continue;
      if (unfinished.delete(run.id) || (run.finishedAt ?? 0) >= loadedAt) {
        handled.add(run.id);
        finished = true;
      }
    }
    if (finished) invalidateKb(qc);
  });
}
