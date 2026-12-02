import type { KnowledgeRecord } from "@ams/core";
import { useInfiniteQuery, useQuery } from "@tanstack/react-query";
import { useEffect, useMemo, useState } from "react";
import { useI18n } from "../../i18n/index.tsx";
import { api } from "../../lib/api.ts";
import { TierBadge } from "../../ui/Badge.tsx";
import { Button, ButtonLink } from "../../ui/Button.tsx";
import { type Column, DataTable } from "../../ui/DataTable.tsx";
import { TextField } from "../../ui/Inputs.tsx";
import { Card, PageHeading } from "../../ui/Page.tsx";
import { Pager } from "../../ui/Pager.tsx";
import { SelectField } from "../../ui/Select.tsx";
import { EmptyState, ErrorState, Skeleton } from "../../ui/States.tsx";
import { useTitle } from "../useTitle.ts";
import { DraftNeighbours } from "./DraftNeighbours.tsx";
import {
  AdmissibleBadge,
  ModelsProvenance,
  NOWRAP,
  RecordCell,
  TimeNote,
  tierOf,
  useKbFormat,
} from "./shared.tsx";

/** Rows per table page. */
const PAGE = 15;
/** Records per request (`LIMITS.pageSize` of the API). */
const FETCH = 100;
/** While a text search is active every page is fetched, up to this many records. */
const SEARCH_CAP = 1000;

const haystack = (r: KnowledgeRecord): string =>
  [r.id, r.problem, r.strategy.method, r.strategy.level, tierOf(r)].join(" ").toLowerCase();

/** `/knowledge-base` — paged, filterable list of records K = (X, S, Z, E) and the draft-task neighbour search. */
export function KnowledgeBasePage() {
  const { t, fmt, loc } = useI18n();
  const f = useKbFormat();
  useTitle(t("nav.knowledgeBase"));

  const [problem, setProblem] = useState("all");
  const [search, setSearch] = useState("");
  const [page, setPage] = useState(1);

  const problems = useQuery({
    queryKey: ["meta", "problems"],
    queryFn: () => api.problems(),
    staleTime: Number.POSITIVE_INFINITY,
  });

  const list = useInfiniteQuery({
    queryKey: ["kb", "list", problem],
    queryFn: ({ pageParam }) =>
      api.kb({
        limit: FETCH,
        ...(pageParam ? { cursor: pageParam } : {}),
        ...(problem === "all" ? {} : { problem }),
      }),
    initialPageParam: undefined as string | undefined,
    getNextPageParam: (last) => last.nextCursor ?? undefined,
  });

  const records = useMemo(() => list.data?.pages.flatMap((p) => p.records) ?? [], [list.data]);
  const total = list.data?.pages.at(-1)?.total ?? 0;
  const needle = search.trim().toLowerCase();
  const searching = needle.length > 0;
  const rows = useMemo(
    () => (searching ? records.filter((r) => haystack(r).includes(needle)) : records),
    [records, needle, searching],
  );

  // Cursor paging: fetch the next server page whenever the visible page (or a text search, which has
  // to see every record) needs rows that are not loaded yet.
  const wanted = searching ? Math.min(SEARCH_CAP, total) : Math.min(page * PAGE, total);
  const { hasNextPage, isFetchingNextPage, isFetchNextPageError, fetchNextPage } = list;
  useEffect(() => {
    if (hasNextPage && !isFetchingNextPage && !isFetchNextPageError && records.length < wanted) {
      void fetchNextPage();
    }
  }, [
    hasNextPage,
    isFetchingNextPage,
    isFetchNextPageError,
    fetchNextPage,
    records.length,
    wanted,
  ]);

  const matches = searching ? rows.length : total;
  const pageCount = Math.max(1, Math.ceil(matches / PAGE));
  const current = Math.min(page, pageCount);
  const shown = rows.slice((current - 1) * PAGE, current * PAGE);
  const loadingRows =
    list.isFetchingNextPage || (searching && hasNextPage && records.length < SEARCH_CAP);
  const capped = searching && hasNextPage && records.length >= SEARCH_CAP;

  const columns: Column<KnowledgeRecord>[] = [
    { key: "id", header: t("kb.col.id"), cell: (r) => <RecordCell record={r} /> },
    { key: "problem", header: t("kb.col.problem"), cell: (r) => r.problem },
    {
      key: "complexity",
      header: t("kb.col.complexity"),
      className: NOWRAP,
      cell: (r) => (
        <span className="inline-flex items-center gap-2">
          {f.complexity(r.complexity)}
          <TierBadge tier={tierOf(r)} />
        </span>
      ),
    },
    {
      key: "method",
      header: `${t("kb.col.method")} · ${t("kb.col.level")}`,
      cell: (r) => (
        <>
          <span className="block">{r.strategy.method}</span>
          <span className="block text-xs text-muted" title={t(`level.${r.strategy.level}`)}>
            {r.strategy.level}
          </span>
        </>
      ),
    },
    {
      key: "error",
      header: t("kb.col.error"),
      align: "right",
      className: NOWRAP,
      cell: (r) => f.error(r.efficiency.error),
    },
    {
      key: "time",
      header: t("kb.col.time"),
      align: "right",
      className: NOWRAP,
      cell: (r) => f.time(r.efficiency.timeMs),
    },
    {
      key: "admissible",
      header: t("kb.col.admissible"),
      cell: (r) => <AdmissibleBadge ok={r.efficiency.admissible} />,
    },
    {
      key: "models",
      header: t("kb.col.models"),
      cell: (r) => <ModelsProvenance models={r.result.models} />,
    },
    {
      key: "created",
      header: t("kb.col.created"),
      cell: (r) => fmt.date(r.createdAt),
    },
  ];

  const filters = problem !== "all" || searching;
  const empty = !list.isPending && !list.isError && total === 0 && !filters;

  return (
    <>
      <PageHeading
        title={t("kb.title")}
        lead={t("kb.lead")}
        actions={
          <Button
            data-testid="kb-refresh"
            disabled={list.isRefetching}
            onClick={() => void list.refetch()}
          >
            {t("kb.refresh")}
          </Button>
        }
      />

      <div className="space-y-6">
        <Card title={t("kb.list.title")} testId="kb-card">
          <div className="grid gap-3 sm:grid-cols-[minmax(0,15rem)_minmax(0,1fr)]">
            <SelectField
              label={t("kb.filter.problem")}
              testId="kb-problem"
              value={problem}
              onValueChange={(v) => {
                setProblem(v);
                setPage(1);
              }}
              options={[
                { value: "all", label: t("kb.filter.all") },
                ...(problems.data ?? []).map((p) => ({
                  value: p.id,
                  label: `${p.id} — ${loc(p.name)}`,
                })),
              ]}
            />
            <TextField
              type="search"
              label={t("common.search")}
              testId="kb-search"
              placeholder={t("kb.search.placeholder")}
              clearLabel={t("kb.search.clear")}
              value={search}
              onValueChange={(v) => {
                setSearch(v);
                setPage(1);
              }}
            />
          </div>

          <div className="mt-4 min-h-24">
            {list.isPending ? (
              <div role="status" aria-label={t("common.loading")} className="space-y-2">
                <Skeleton className="h-9 w-full" />
                <Skeleton className="h-64 w-full" />
              </div>
            ) : list.isError ? (
              <ErrorState error={list.error} onRetry={() => void list.refetch()} />
            ) : empty ? (
              <EmptyState
                title={t("kb.empty.title")}
                action={
                  <ButtonLink to="/new" variant="primary" data-testid="kb-empty-new">
                    {t("kb.empty.action")}
                  </ButtonLink>
                }
              >
                {t("kb.empty.body")}
              </EmptyState>
            ) : (
              <>
                <DataTable
                  caption={t("kb.table.caption")}
                  columns={columns}
                  rows={shown}
                  getKey={(r) => r.id}
                  testId="kb-table"
                  rowTestId="kb-row"
                  dense
                  empty={loadingRows ? t("kb.loadingMore") : t("kb.noMatch")}
                />
                <TimeNote />
                <div className="mt-3 flex flex-wrap items-center justify-between gap-x-4 gap-y-2">
                  <p
                    className="tnum m-0 text-sm text-muted"
                    data-testid="kb-range"
                    aria-live="polite"
                  >
                    {matches === 0
                      ? t("kb.range.none")
                      : searching
                        ? t("kb.range.search", {
                            count: matches,
                            loaded: records.length,
                            total,
                          })
                        : t("kb.range", {
                            from: (current - 1) * PAGE + 1,
                            to: Math.min(current * PAGE, total),
                            total,
                          })}
                    {loadingRows && ` · ${t("kb.loadingMore")}`}
                  </p>
                  {pageCount > 1 && (
                    <Pager page={current} pageCount={pageCount} onPageChange={setPage} />
                  )}
                </div>
                {capped && (
                  <p className="mt-2 mb-0 text-xs text-muted">
                    {t("kb.capReached", { n: SEARCH_CAP })}
                  </p>
                )}
              </>
            )}
          </div>
        </Card>

        <DraftNeighbours />
      </div>
    </>
  );
}
