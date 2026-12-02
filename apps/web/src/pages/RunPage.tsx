import { useMutation, useQuery } from "@tanstack/react-query";
import { useState } from "react";
import { useLocation, useParams } from "react-router";
import { PageSkeleton } from "../components/Layout.tsx";
import { rowsClock } from "../features/run/clock.ts";
import { displayIteration, isLive, latestOk } from "../features/run/derive.ts";
import { EventLog } from "../features/run/EventLog.tsx";
import { HistoryTable, Timeline } from "../features/run/History.tsx";
import { ResultViz } from "../features/run/ResultViz.tsx";
import { RunCards, RunCardsSkeleton } from "../features/run/RunCards.tsx";
import {
  DecompositionHeatmap,
  DynamicsChart,
  ErrorTimeChart,
  ForecastChart,
  UtilizationChart,
} from "../features/run/RunCharts.tsx";
import { useRunLive } from "../features/run/useRunLive.ts";
import { useI18n } from "../i18n/index.tsx";
import { ApiError, api } from "../lib/api.ts";
import { Badge, SimulatedBadge, StatusBadge, TierBadge } from "../ui/Badge.tsx";
import { Button, ButtonLink } from "../ui/Button.tsx";
import { DataTable } from "../ui/DataTable.tsx";
import { RunProgress } from "../ui/Meter.tsx";
import { Card, PageHeading } from "../ui/Page.tsx";
import { EmptyState, ErrorState, Skeleton } from "../ui/States.tsx";
import { Tab, TabList, TabPanel, Tabs } from "../ui/Tabs.tsx";
import { notify } from "../ui/toast.tsx";
import { useTitle } from "./useTitle.ts";

/** `/runs/:id` — one run, live: cards, iteration timeline, decomposition (Д2), error/time (Д3), resources (Д4), history (Д5), events, result. */
export function RunPage() {
  const { t, fmt } = useI18n();
  const { id } = useParams();
  const location = useLocation();
  // The tab that created a browser-mode run executes its subtasks in the Web Worker pool.
  const execute = (location.state as { execute?: boolean } | null)?.execute === true;
  const { run, rows, events, connected, warnings } = useRunLive(id, { execute });
  const [tab, setTab] = useState("monitoring");
  const [picked, setPicked] = useState<number | null>(null);
  const data = run.data;
  useTitle(data ? (data.title ?? `${t("run.title")} ${data.id.slice(0, 8)}`) : t("run.title"));

  const cancel = useMutation({
    mutationFn: () => api.cancelRun(id as string),
    onSuccess: () => notify("info", t("run.cancelRequested")),
    onError: (e) =>
      notify("error", t("run.cancelFailed"), e instanceof Error ? e.message : undefined),
  });
  const terminal = !!data && !isLive(data.status);
  const result = useQuery({
    queryKey: ["run", id, "result"],
    queryFn: () => api.runResult(id as string),
    enabled: !!id && terminal && data?.status !== "failed",
    staleTime: Infinity,
  });

  if (run.isPending) {
    return (
      <div role="status" aria-label={t("a11y.loading")} className="space-y-6">
        <Skeleton className="h-9 w-80 max-w-full" />
        <RunCardsSkeleton />
        <Skeleton className="h-80" />
      </div>
    );
  }
  if (run.isError) {
    const notFound = run.error instanceof ApiError && run.error.status === 404;
    return notFound ? (
      <EmptyState
        title={t("run.notFound")}
        action={
          <ButtonLink to="/" variant="primary">
            {t("run.toDashboard")}
          </ButtonLink>
        }
      >
        {t("run.notFound.body")}
      </EmptyState>
    ) : (
      <ErrorState error={run.error} onRetry={() => void run.refetch()} />
    );
  }
  if (!data) return <PageSkeleton />;

  const live = isLive(data.status);
  const epsilon = data.task.spec?.tolerance ?? null;
  const last = latestOk(rows);
  const selected = picked ?? last?.iteration ?? null;
  const max = data.maxIterations ?? null;
  const shortId = data.id.slice(0, 8);

  return (
    <div data-testid="run-page" data-run-status={data.status}>
      <PageHeading
        eyebrow={
          <span className="inline-flex flex-wrap items-center gap-2">
            <span className="font-mono">{shortId}</span>
            <span>{fmt.date(data.createdAt)}</span>
          </span>
        }
        title={data.title ?? `${t("run.title")} ${shortId}`}
        lead={
          <span className="flex flex-wrap items-center gap-2">
            <StatusBadge status={data.status} outcome={data.outcome} />
            <TierBadge tier={data.task.tier} />
            <Badge tone="accent">{data.problem}</Badge>
            <Badge>{t(`exec.${data.execution}`)}</Badge>
            <Badge>{t(`solver.${data.solver}`)}</Badge>
            {(data.simulated || data.solver === "demo") && <SimulatedBadge />}
            {live && (
              <Badge tone={connected ? "ok" : "warn"} dot testId="live-badge">
                {connected ? t("run.live") : t("run.polling")}
              </Badge>
            )}
          </span>
        }
        actions={
          <>
            {live && (
              <Button
                variant="danger"
                onClick={() => cancel.mutate()}
                disabled={cancel.isPending || cancel.isSuccess}
                data-testid="cancel-run"
              >
                {t("run.cancel")}
              </Button>
            )}
            <ButtonLink to={`/new?from=${data.id}`} variant="secondary">
              {t("run.again")}
            </ButtonLink>
            <ButtonLink to={`/?run=${data.id}`} variant="ghost">
              {t("run.openDashboard")}
            </ButtonLink>
          </>
        }
      />

      {(live || (max !== null && rows.length > 0)) && max !== null && (
        <div className="mb-4" data-testid="run-progress">
          <div className="mb-1.5 flex items-baseline justify-between text-xs text-muted">
            <span>
              {live
                ? t("run.progress.live", { k: Math.min(rows.length + 1, max), max })
                : t("run.progress.done", { k: rows.length, max })}
            </span>
            {data.execution === "browser" && execute && live && (
              <span>{t("run.progress.executing")}</span>
            )}
          </div>
          <RunProgress value={live ? rows.length : max} max={max} label={t("run.progress.label")} />
        </div>
      )}

      {data.status === "failed" && data.error && (
        <div role="alert" className="mb-4 rounded-xl border border-bad/30 bg-bad-soft p-4 text-sm">
          <p className="m-0 font-semibold text-bad">{t("run.failed")}</p>
          <p className="mt-1 mb-0 break-words text-muted">{data.error}</p>
        </div>
      )}

      <RunCards run={data} rows={rows} />

      <div className="mt-4 grid gap-4">
        <DynamicsChart rows={rows} epsilon={epsilon} />
        <Card title={t("run.timeline")} testId="timeline-card">
          {rows.length === 0 && !live ? (
            <p className="m-0 text-sm text-muted">{t("run.chart.waiting")}</p>
          ) : (
            <Timeline rows={rows} selected={selected} onSelect={setPicked} live={live} max={max} />
          )}
          {last && (
            <p className="mb-0 mt-3 text-xs text-muted">
              {t("run.timeline.hint", { k: displayIteration(selected ?? last.iteration) })}
            </p>
          )}
        </Card>
      </div>

      <Tabs value={tab} onValueChange={(v) => v && setTab(v)} className="mt-6">
        <TabList label={t("run.tabs")}>
          <Tab value="monitoring" testId="tab-monitoring">
            {t("run.tab.monitoring")}
          </Tab>
          <Tab value="decomposition" testId="tab-decomposition">
            {t("run.tab.decomposition")}
          </Tab>
          <Tab value="history" testId="tab-history">
            {t("run.tab.history")}
          </Tab>
          <Tab value="result" testId="tab-result">
            {t("run.tab.result")}
          </Tab>
          <Tab value="events" testId="tab-events">
            {t("run.tab.events")}
          </Tab>
        </TabList>
        <TabPanel value="monitoring">
          <div className="grid gap-4">
            <div className="grid gap-4 lg:grid-cols-2">
              <ErrorTimeChart rows={rows} clock={rowsClock(rows, data)} />
              <UtilizationChart rows={rows} />
            </div>
            <ForecastChart rows={rows} />
          </div>
        </TabPanel>
        <TabPanel value="decomposition">
          <DecompositionHeatmap rows={rows} selected={selected} onSelect={setPicked} />
        </TabPanel>
        <TabPanel value="history">
          <HistoryTable rows={rows} />
        </TabPanel>
        <TabPanel value="result">
          <div className="grid gap-4">
            {result.data?.result && (
              <Card
                title={t("run.result.aggregate")}
                subtitle={t("run.result.aggregate.sub")}
                testId="result-summary"
              >
                <DataTable
                  caption={t("run.result.aggregate")}
                  dense
                  columns={[
                    {
                      key: "name",
                      header: t("run.viz.scalar"),
                      cell: (r) => <span className="font-mono">{r.name}</span>,
                    },
                    {
                      key: "value",
                      header: t("run.viz.value"),
                      align: "right",
                      cell: (r) => fmt.sig(r.value, 5),
                    },
                  ]}
                  rows={Object.entries(result.data.result.scalars).map(([name, value]) => ({
                    name,
                    value,
                  }))}
                  getKey={(r) => r.name}
                />
              </Card>
            )}
            <ResultViz spec={data.task.spec} ready={data.status === "succeeded"} />
          </div>
        </TabPanel>
        <TabPanel value="events">
          <EventLog events={events} warnings={warnings} />
        </TabPanel>
      </Tabs>
    </div>
  );
}
