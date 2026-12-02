import type { KnowledgeRecord } from "@ams/core";
import { type InfiniteData, useQuery, useQueryClient } from "@tanstack/react-query";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { KbListResponse } from "../../../shared/api.ts";
import { api } from "../../lib/api.ts";

/** One probe per visible tab every 5 s (12 requests a minute; the server allows 120 per client). */
export const KB_POLL_MS = 5_000;
/** After a failed probe (e.g. 429) the page waits this long before asking again. */
const KB_POLL_BACKOFF_MS = 30_000;
/** Records per probe: more than this many new records at once are fetched as a normal refresh. */
const PROBE_LIMIT = 100;
/** How long freshly inserted rows stay highlighted. */
export const HIGHLIGHT_MS = 2_400;

/** The cache entry of the list (`useInfiniteQuery`); the page params are never read here. */
export type KbListData = InfiniteData<KbListResponse, unknown>;
type Pos = Pick<KnowledgeRecord, "createdAt" | "id">;

export const kbListKey = (problem: string) => ["kb", "list", problem] as const;

/** `<createdAt>:<id>` — the cursor format of `GET /api/kb`. */
const cursorOf = (r: Pos): string => `${r.createdAt}:${r.id}`;

/** The list order of the API (newest first, ties by id): is `a` strictly newer than `b`? */
const newer = (a: Pos, b: Pos): boolean =>
  a.createdAt > b.createdAt || (a.createdAt === b.createdAt && a.id > b.id);

export interface KbLive {
  /** Records stored since the list was fetched (0 when none). */
  count: number;
  /** Puts them into the list — in place when the probe holds all of them, else by refetching the list. */
  apply: () => void;
}

/**
 * Live view of the knowledge base list. While the page is visible it asks `GET /api/kb?after=<newest
 * record the list holds>` every few seconds: an indexed range scan that is empty (and tiny) unless a
 * run stored a record. The caller decides when the news may be applied: it never replaces rows by
 * itself, so a user who is paging, searching or reading is not surprised by a list that moves.
 *
 * The count is `max(records newer than the head, total − known total)`: the second term also sees a
 * record that was committed with an older timestamp than the head (clock skew between edge nodes), and
 * makes `apply` fall back to a full refetch instead of trusting an incomplete probe.
 */
export function useKbLive(o: { problem: string; data: KbListData | undefined }): KbLive {
  const { problem, data } = o;
  const qc = useQueryClient();
  const head = data?.pages[0]?.records[0];
  const known = data?.pages.at(-1)?.total ?? 0;
  const loaded = data !== undefined;

  const probe = useQuery({
    queryKey: ["kb", "live", problem],
    queryFn: () =>
      api.kb({
        limit: PROBE_LIMIT,
        // `0:` = everything (an empty knowledge base has no head yet).
        after: head ? cursorOf(head) : "0:",
        ...(problem === "all" ? {} : { problem }),
      }),
    enabled: loaded,
    // Polls only while the tab is visible; coming back to the tab probes at once (stale at 0).
    refetchInterval: (q) => (q.state.status === "error" ? KB_POLL_BACKOFF_MS : KB_POLL_MS),
    refetchIntervalInBackground: false,
    staleTime: 0,
    retry: false,
  });

  // Whatever an older server (or a stale probe) returned: only records strictly newer than the head count.
  const fresh = useMemo(
    () => (probe.data?.records ?? []).filter((r) => !head || newer(r, head)),
    [probe.data, head],
  );
  const total = probe.data?.total ?? 0;
  const count = probe.data ? Math.max(fresh.length, total - known) : 0;

  const apply = useCallback(() => {
    const p = probe.data;
    if (!p || count === 0) return;
    const complete = !p.nextCursor && fresh.length > 0 && total === known + fresh.length;
    if (!complete) {
      void qc.invalidateQueries({ queryKey: kbListKey(problem) });
      return;
    }
    qc.setQueryData<KbListData>(kbListKey(problem), (old) => {
      const [first, ...rest] = old?.pages ?? [];
      if (!old || !first) return old;
      const have = new Set(first.records.map((r) => r.id));
      const added = fresh.filter((r) => !have.has(r.id));
      return {
        ...old,
        pages: [
          { ...first, records: [...added, ...first.records], total },
          ...rest.map((pg) => ({ ...pg, total })),
        ],
      };
    });
  }, [probe.data, count, fresh, total, known, qc, problem]);

  return { count, apply };
}

const NONE: ReadonlySet<string> = new Set();

/**
 * Ids of the records that arrived in the list since the previous render of the same filter — whether a
 * live apply, a refetch or the refresh button brought them — for a short highlight. The first load of a
 * filter highlights nothing.
 */
export function useArrivedIds(
  problem: string,
  records: readonly KnowledgeRecord[],
): ReadonlySet<string> {
  const prev = useRef<(Pos & { problem: string }) | null>(null);
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const [arrived, setArrived] = useState<ReadonlySet<string>>(NONE);

  useEffect(() => {
    const head = records[0];
    if (!head) return;
    const before = prev.current;
    if (before && before.problem === problem && before.id === head.id) return; // head unchanged
    prev.current = { problem, id: head.id, createdAt: head.createdAt };
    if (!before || before.problem !== problem) return;
    const ids = records.filter((r) => newer(r, before)).map((r) => r.id);
    if (ids.length === 0) return;
    setArrived(new Set(ids));
    clearTimeout(timer.current);
    timer.current = setTimeout(() => setArrived(NONE), HIGHLIGHT_MS);
  }, [problem, records]);

  useEffect(() => () => clearTimeout(timer.current), []);
  return arrived;
}
