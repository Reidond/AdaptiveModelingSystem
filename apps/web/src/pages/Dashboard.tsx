import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Link, useSearchParams } from "react-router";
import type { RunListItem } from "../../shared/api.ts";
import { isLive } from "../features/run/derive.ts";
import { RunCards, RunCardsSkeleton } from "../features/run/RunCards.tsx";
import { DynamicsChart } from "../features/run/RunCharts.tsx";
import { useRunLive } from "../features/run/useRunLive.ts";
import { useI18n } from "../i18n/index.tsx";
import { api } from "../lib/api.ts";
import { Badge, runStatusKey, SimulatedBadge, StatusBadge } from "../ui/Badge.tsx";
import { Button, ButtonLink } from "../ui/Button.tsx";
import { type Column, DataTable } from "../ui/DataTable.tsx";
import { Card, PageHeading } from "../ui/Page.tsx";
import { SelectField } from "../ui/Select.tsx";
import { EmptyState, ErrorState, Skeleton } from "../ui/States.tsx";
import { notify } from "../ui/toast.tsx";
import { useTitle } from "./useTitle.ts";

const FIXTURE = "thesis-dashboard-example";

/** `/` — the thesis dashboard (Д1) for the selected or latest run, live; empty state invites to create a task. */
export function Dashboard() {
  const { t, fmt } = useI18n();
  useTitle(t("nav.dashboard"));
  const [params, setParams] = useSearchParams();
  const qc = useQueryClient();
  const runs = useQuery({
    queryKey: ["runs"],
    queryFn: () => api.runs({ limit: 20 }),
    refetchInterval: 10_000,
  });
  const list = runs.data?.runs ?? [];
  const chosen = params.get("run");
  const runId = chosen ?? list[0]?.id;

  const demo = useMutation({
    mutationFn: async () => {
      const fixtures = await api.fixtures();
      const spec = fixtures[FIXTURE];
      if (!spec) throw new Error(`fixture ${FIXTURE} not found`);
      return api.createRun({
        spec,
        options: { execution: "edge", solver: "demo", maxIterations: 6 },
        title: t("dashboard.demoTitle"),
      });
    },
    onSuccess: (created) => {
      void qc.invalidateQueries({ queryKey: ["runs"] });
      setParams({ run: created.id });
      notify("success", t("dashboard.demoStarted"), t("dashboard.demoStartedBody"));
    },
    onError: (e) =>
      notify("error", t("dashboard.demoFailed"), e instanceof Error ? e.message : undefined),
  });

  const demoButton = (
    <Button
      variant="secondary"
      onClick={() => demo.mutate()}
      disabled={demo.isPending}
      data-testid="demo-run"
    >
      {demo.isPending ? t("dashboard.demoStarting") : t("dashboard.demo")}
    </Button>
  );
  const newButton = (
    <ButtonLink to="/new" variant="primary">
      {t("dashboard.newTask")}
    </ButtonLink>
  );

  if (runs.isPending) {
    return (
      <>
        <PageHeading title={t("dashboard.title")} lead={t("dashboard.lead")} />
        <RunCardsSkeleton />
        <Skeleton className="mt-4 h-80" />
      </>
    );
  }
  if (runs.isError) {
    return (
      <>
        <PageHeading title={t("dashboard.title")} lead={t("dashboard.lead")} />
        <ErrorState error={runs.error} onRetry={() => void runs.refetch()} />
      </>
    );
  }
  if (!runId) {
    return (
      <>
        <PageHeading title={t("dashboard.title")} lead={t("dashboard.lead")} />
        <EmptyState
          title={t("dashboard.empty.title")}
          action={
            <>
              {newButton}
              {demoButton}
            </>
          }
        >
          {t("dashboard.empty.body")}
        </EmptyState>
      </>
    );
  }

  const label = (r: RunListItem) =>
    `${r.problem} · ${r.title ?? r.id.slice(0, 8)} · ${t(runStatusKey(r.status, r.outcome))}`;
  const options = list.map((r) => ({ value: r.id, label: label(r) }));
  if (!options.some((o) => o.value === runId))
    options.unshift({ value: runId, label: runId.slice(0, 8) });

  return (
    <>
      <PageHeading
        title={t("dashboard.title")}
        lead={t("dashboard.lead")}
        actions={
          <>
            {demoButton}
            {newButton}
          </>
        }
      />
      <div className="mb-4 flex flex-wrap items-end gap-3">
        <SelectField
          className="w-full sm:w-96"
          label={t("dashboard.pickRun")}
          value={runId}
          onValueChange={(v) => setParams({ run: v })}
          options={options}
          testId="run-picker"
        />
        <ButtonLink to={`/runs/${runId}`} variant="secondary" data-testid="open-run">
          {t("dashboard.openRun")}
        </ButtonLink>
        <span className="pb-2 text-xs text-muted">
          {chosen ? t("dashboard.selected") : t("dashboard.latest")}
        </span>
      </div>
      <SelectedRun id={runId} />
      <Card title={t("dashboard.recent")} className="mt-4" testId="recent-runs">
        <DataTable
          caption={t("dashboard.recent")}
          columns={recentColumns(t, fmt.date)}
          rows={list}
          getKey={(r) => r.id}
          rowTestId="recent-run"
          dense
          empty={t("dashboard.empty.title")}
        />
      </Card>
    </>
  );
}

function recentColumns(
  t: ReturnType<typeof useI18n>["t"],
  date: (ms: number | null | undefined) => string,
): Column<RunListItem>[] {
  return [
    {
      key: "run",
      header: t("dashboard.col.run"),
      cell: (r) => (
        <Link
          to={`/runs/${r.id}`}
          className="font-medium text-accent underline-offset-2 hover:underline"
        >
          {r.title ?? r.id.slice(0, 8)}
        </Link>
      ),
    },
    {
      key: "problem",
      header: t("common.problem"),
      cell: (r) => <Badge tone="accent">{r.problem}</Badge>,
    },
    {
      key: "status",
      header: t("dashboard.f.status"),
      cell: (r) => <StatusBadge status={r.status} outcome={r.outcome} />,
    },
    { key: "exec", header: t("dashboard.col.exec"), cell: (r) => t(`exec.${r.execution}`) },
    {
      key: "iter",
      header: t("dashboard.col.iterations"),
      align: "right",
      cell: (r) => `${r.currentIteration}${r.maxIterations ? ` / ${r.maxIterations}` : ""}`,
    },
    {
      key: "sim",
      header: t("dashboard.col.mode"),
      cell: (r) => (r.simulated ? <SimulatedBadge /> : t(`solver.${r.solver}`)),
    },
    { key: "created", header: t("dashboard.col.created"), cell: (r) => date(r.createdAt) },
  ];
}

/** Cards + dynamics chart of one run, kept live through the run's event stream. */
function SelectedRun({ id }: { id: string }) {
  const { t } = useI18n();
  const { run, rows, connected } = useRunLive(id);
  if (run.isPending) {
    return (
      <>
        <RunCardsSkeleton />
        <Skeleton className="mt-4 h-80" />
      </>
    );
  }
  if (run.isError || !run.data) {
    return <ErrorState error={run.error} onRetry={() => void run.refetch()} />;
  }
  const data = run.data;
  return (
    <div data-testid="dashboard-run" data-run-id={id} data-run-status={data.status}>
      {isLive(data.status) && (
        <p className="mb-3 mt-0 text-sm text-muted" role="status">
          <Badge tone={connected ? "ok" : "warn"} dot>
            {connected ? t("run.live") : t("run.polling")}
          </Badge>
        </p>
      )}
      <RunCards run={data} rows={rows} />
      <div className="mt-4">
        <DynamicsChart rows={rows} epsilon={data.task.spec?.tolerance ?? null} deferLoad />
      </div>
    </div>
  );
}
