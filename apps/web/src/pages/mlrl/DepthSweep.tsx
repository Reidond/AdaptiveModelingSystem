import { useQuery } from "@tanstack/react-query";
import { type ReactNode, useMemo } from "react";
import type { ModelSummary } from "../../../shared/api.ts";
import { ChartCard } from "../../charts/ChartCard.tsx";
import { depthOption } from "../../charts/mlrl-curves.ts";
import { useChartTheme } from "../../charts/theme.ts";
import { useI18n } from "../../i18n/index.tsx";
import { api } from "../../lib/api.ts";
import { Button } from "../../ui/Button.tsx";
import type { Column } from "../../ui/DataTable.tsx";
import { Card, Stat } from "../../ui/Page.tsx";
import { EmptyState, ErrorState, Skeleton } from "../../ui/States.tsx";

interface DepthRow {
  depth: number;
  loss: number;
  best: boolean;
}

/**
 * Fig. 4.5 — the ML Predictor's accuracy against the number of hidden layers. The numbers come from
 * a `depth-sweep` registry entry written by the training Workflow (one MLP per depth 1–10, same data
 * split and seed); the registry stores the normalised test loss per depth.
 */
export function DepthSweep({
  models,
  onTrain,
}: {
  models: readonly ModelSummary[];
  /** Opens the admin dialog preselected for a depth sweep. */
  onTrain: () => void;
}) {
  const { t, fmt } = useI18n();
  const theme = useChartTheme();
  const sweeps = models.filter((m) => m.kind === "depth-sweep" && m.status === "ready");
  const chosen = sweeps.find((m) => m.active) ?? sweeps[0];

  const q = useQuery({
    queryKey: ["models", "detail", chosen?.id],
    queryFn: () => api.model((chosen as ModelSummary).id),
    enabled: chosen !== undefined,
  });

  const detail = q.data;
  const values = detail?.curves.testLoss ?? [];
  const best = detail?.metrics.bestDepth ?? null;
  // A trained sweep keeps `width` on the card, the bundled report under `hyperparameters`.
  const hyper = detail?.card.hyperparameters;
  const width =
    typeof detail?.card.width === "number"
      ? detail.card.width
      : typeof hyper === "object" &&
          hyper !== null &&
          typeof (hyper as { width?: unknown }).width === "number"
        ? (hyper as { width: number }).width
        : null;

  const option = useMemo(
    () =>
      values.length > 0
        ? depthOption(theme, {
            name: t("mlrl.series.testLoss"),
            values,
            best,
            xName: t("mlrl.axis.depth"),
            yName: t("mlrl.axis.depthLoss"),
            bestLabel: t("mlrl.depth.best"),
            formatY: (v) => fmt.sig(v, 3),
            formatX: (v) => fmt.int(v),
          })
        : null,
    [theme, values, best, t, fmt],
  );

  const rows: DepthRow[] = values.map((loss, i) => ({ depth: i + 1, loss, best: i + 1 === best }));
  const columns: Column<DepthRow>[] = [
    { key: "depth", header: t("mlrl.axis.depth"), align: "right", cell: (r) => r.depth },
    {
      key: "loss",
      header: t("mlrl.axis.depthLoss"),
      align: "right",
      cell: (r) => fmt.sig(r.loss, 4),
    },
    {
      key: "best",
      header: t("mlrl.depth.bestCol"),
      cell: (r) => (r.best ? t("common.yes") : t("common.none")),
    },
  ];

  const heading = t("mlrl.depth.title");
  let body: ReactNode;
  if (chosen === undefined) {
    body = (
      <Card title={heading} subtitle={t("mlrl.depth.subtitle")} testId="depth-sweep-card">
        <EmptyState
          title={t("mlrl.depth.empty.title")}
          action={
            <Button data-testid="depth-train" onClick={onTrain}>
              {t("mlrl.depth.empty.action")}
            </Button>
          }
        >
          {t("mlrl.depth.empty.body")}
        </EmptyState>
      </Card>
    );
  } else if (q.isPending) {
    body = <Skeleton className="h-96" />;
  } else if (q.isError) {
    body = (
      <Card title={heading} testId="depth-sweep-card">
        <ErrorState error={q.error} onRetry={() => void q.refetch()} />
      </Card>
    );
  } else {
    body = (
      <ChartCard
        title={heading}
        subtitle={`${t("mlrl.depth.subtitle")} · ${chosen.name}`}
        option={option}
        height={280}
        testId="depth-sweep-chart"
        table={{ columns, rows, getKey: (r) => r.depth }}
        footer={
          <span className="block space-y-1">
            <span className="block">{t("mlrl.depth.note")}</span>
            <span className="block">{t("mlrl.depth.thesis")}</span>
          </span>
        }
      />
    );
  }

  return (
    <div id="depth-sweep" className="scroll-mt-28 space-y-4">
      {body}
      {detail && values.length > 0 && (
        <div className="grid gap-3 sm:grid-cols-3" data-testid="depth-stats">
          <Stat
            label={t("mlrl.m.bestDepth")}
            value={best === null ? t("common.none") : fmt.int(best)}
            tone="ok"
          />
          <Stat label={t("mlrl.m.samples")} value={fmt.int(detail.metrics.samples ?? null)} />
          <Stat
            label={t("mlrl.depth.width")}
            value={width === null ? t("common.none") : fmt.int(width)}
          />
        </div>
      )}
    </div>
  );
}
