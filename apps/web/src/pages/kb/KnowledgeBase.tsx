import type { KnowledgeRecord } from "@ams/core";
import { useInfiniteQuery, useQuery } from "@tanstack/react-query";
import { type MouseEvent, useEffect, useMemo, useRef, useState } from "react";
import { useI18n } from "../../i18n/index.tsx";
import { api } from "../../lib/api.ts";
import { TierBadge } from "../../ui/Badge.tsx";
import { Button, ButtonLink } from "../../ui/Button.tsx";
import { cn } from "../../ui/cn.ts";
import { type Column, DataTable } from "../../ui/DataTable.tsx";
import { FieldGrid, TextField } from "../../ui/Inputs.tsx";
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
import { kbListKey, useArrivedIds, useKbLive } from "./useKbLive.ts";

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
  const { t, fmt, loc, lang } = useI18n();
  const f = useKbFormat();
  useTitle(t("nav.knowledgeBase"));

  const [problem, setProblem] = useState("all");
  const [search, setSearch] = useState("");
  const [page, setPage] = useState(1);
  // The pointer is over the table or focus is inside it: rows must not move now.
  // Tracked separately: the pointer can leave while focus stays in the table, and the other way round.
  const [pointerIn, setPointerIn] = useState(false);
  const [focusIn, setFocusIn] = useState(false);
  const engaged = pointerIn || focusIn;
  const tableRef = useRef<HTMLDivElement>(null);

  const problems = useQuery({
    queryKey: ["meta", "problems"],
    queryFn: () => api.problems(),
    staleTime: Number.POSITIVE_INFINITY,
  });

  const list = useInfiniteQuery({
    queryKey: kbListKey(problem),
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

  // Live: records stored while the page is open. They go straight into the list only when that moves
  // nothing the user is working with — first page, no search, pointer and focus away from the table;
  // otherwise a control in the card header offers them and the user applies them.
  const { count: arriving, apply } = useKbLive({ problem, data: list.data });
  const arrived = useArrivedIds(problem, records);
  const auto = current === 1 && !searching && !engaged && !list.isFetching;
  useEffect(() => {
    if (arriving > 0 && auto) apply();
  }, [arriving, auto, apply]);
  const plural = useMemo(() => new Intl.PluralRules(lang), [lang]);
  const category = plural.select(arriving);
  const newLabel = t(
    category === "one" || category === "few" || category === "many"
      ? (`kb.new.${category}` as const)
      : "kb.new.other",
    { n: arriving },
  );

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
  // The table can leave the page under a resting pointer or focus (no `pointerleave` / `blur` then): do not stay "engaged".
  const tableShown = !list.isPending && !list.isError && !empty;
  useEffect(() => {
    if (!tableShown) {
      setPointerIn(false);
      setFocusIn(false);
    }
  }, [tableShown]);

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
        <Card
          title={t("kb.list.title")}
          testId="kb-card"
          actions={
            // The live region exists before its content does, so a screen reader announces the news.
            <div role="status" aria-live="polite" className="flex">
              {arriving > 0 && !auto && (
                <Button
                  size="sm"
                  // Same height as the title line: the card header does not grow when this appears.
                  className="ams-enter -my-1.5"
                  data-testid="kb-new"
                  onClick={(e: MouseEvent) => {
                    apply();
                    // The control disappears: a keyboard user's focus goes to the list it just changed.
                    if (e.detail === 0) tableRef.current?.querySelector("section")?.focus();
                  }}
                >
                  <svg
                    viewBox="0 0 16 16"
                    width="14"
                    height="14"
                    fill="none"
                    stroke="currentColor"
                    strokeWidth="1.75"
                    strokeLinecap="round"
                    strokeLinejoin="round"
                    aria-hidden="true"
                  >
                    <path d="M8 13V3M3.5 7.5 8 3l4.5 4.5" />
                  </svg>
                  <span data-testid="kb-new-count">{newLabel}</span>
                  <span className="text-muted">· {t("kb.new.show")}</span>
                </Button>
              )}
            </div>
          }
        >
          <FieldGrid className="sm:grid-cols-[minmax(0,15rem)_minmax(0,1fr)]">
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
          </FieldGrid>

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
                {/* biome-ignore lint/a11y/noStaticElementInteractions: only tracks pointer and focus (to hold back live inserts); it has no behaviour of its own */}
                <div
                  ref={tableRef}
                  onPointerEnter={() => setPointerIn(true)}
                  onPointerLeave={() => setPointerIn(false)}
                  onFocus={() => setFocusIn(true)}
                  onBlur={(e) => {
                    if (!e.currentTarget.contains(e.relatedTarget)) setFocusIn(false);
                  }}
                >
                  <DataTable
                    caption={t("kb.table.caption")}
                    columns={columns}
                    rows={shown}
                    getKey={(r) => r.id}
                    testId="kb-table"
                    rowTestId="kb-row"
                    dense
                    empty={loadingRows ? t("kb.loadingMore") : t("kb.noMatch")}
                    rowClassName={(r) =>
                      cn(
                        "transition-[background-color] duration-1000 ease-out-strong",
                        arrived.has(r.id) && "bg-accent-soft",
                      )
                    }
                  />
                </div>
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
