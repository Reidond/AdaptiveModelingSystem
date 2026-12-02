import { useQuery } from "@tanstack/react-query";
import { useMemo } from "react";
import type { ModelDetail, ModelKind, ModelSummary } from "../../../shared/api.ts";
import { ChartCard } from "../../charts/ChartCard.tsx";
import { canUseLog, curveOption } from "../../charts/mlrl-curves.ts";
import { useChartTheme } from "../../charts/theme.ts";
import type { DictKey } from "../../i18n/dict.ts";
import { useI18n } from "../../i18n/index.tsx";
import { api } from "../../lib/api.ts";
import { Badge } from "../../ui/Badge.tsx";
import { type Column, DataTable } from "../../ui/DataTable.tsx";
import { Disclosure } from "../../ui/Disclosure.tsx";
import { Card, Fields } from "../../ui/Page.tsx";
import { ErrorState, Skeleton } from "../../ui/States.tsx";
import { useMetricFormat, useStatusLabel } from "./labels.ts";

const isRecord = (v: unknown): v is Record<string, unknown> =>
  typeof v === "object" && v !== null && !Array.isArray(v);

const strings = (v: unknown): string[] =>
  Array.isArray(v) ? v.filter((x): x is string => typeof x === "string") : [];

/** `{ env: { steps: 400 } }` → `[["env.steps", "400"]]`: the card shows every hyperparameter on one level. */
function flatten(value: unknown, prefix = ""): [string, string][] {
  if (!isRecord(value)) return [];
  return Object.entries(value).flatMap(([k, v]) => {
    const path = prefix ? `${prefix}.${k}` : k;
    if (isRecord(v)) return flatten(v, path);
    return [[path, Array.isArray(v) ? `[${v.join(", ")}]` : String(v)] as [string, string]];
  });
}

interface CurveGroup {
  id: string;
  /** Dictionary key of the title; curves no group knows about are titled with their raw key. */
  title: DictKey | null;
  y: DictKey;
  x: DictKey;
  series: { key: string; label: DictKey }[];
  /** Logarithmic y axis when every value is positive (losses). */
  log: boolean;
}

const MLP_GROUPS: CurveGroup[] = [
  {
    id: "loss",
    title: "mlrl.curve.loss",
    y: "mlrl.axis.loss",
    x: "mlrl.axis.epoch",
    series: [
      { key: "train", label: "mlrl.series.train" },
      { key: "val", label: "mlrl.series.val" },
    ],
    log: true,
  },
];

const ppo = (
  id: string,
  title: DictKey,
  y: DictKey,
  log = false,
  x: DictKey = "mlrl.axis.iteration",
): CurveGroup => ({
  id,
  title,
  y,
  x,
  series: [{ key: id, label: y }],
  log,
});

const PPO_GROUPS: CurveGroup[] = [
  ppo("trainReturn", "mlrl.curve.return", "mlrl.axis.return"),
  ppo("meanL2Percent", "mlrl.curve.l2", "mlrl.axis.l2"),
  ppo("costRatio", "mlrl.curve.cost", "mlrl.axis.cost"),
  ppo("entropy", "mlrl.curve.entropy", "mlrl.axis.entropy"),
  ppo("valueLoss", "mlrl.curve.valueLoss", "mlrl.axis.valueLoss", true),
  ppo("policyLoss", "mlrl.curve.policyLoss", "mlrl.axis.policyLoss"),
  ppo("approxKl", "mlrl.curve.kl", "mlrl.axis.kl", true),
  ppo("clipFraction", "mlrl.curve.clip", "mlrl.axis.clip"),
  ppo("klRef", "mlrl.curve.klRef", "mlrl.axis.klRef"),
  // one point per checkpoint (BC start, DAgger rounds, every few PPO iterations), scored on the validation split
  ppo("valReward", "mlrl.curve.valReward", "mlrl.axis.valReward", false, "mlrl.axis.checkpoint"),
  ppo("valDelta", "mlrl.curve.valDelta", "mlrl.axis.valDelta", false, "mlrl.axis.checkpoint"),
];

const DEPTH_GROUPS: CurveGroup[] = [
  {
    id: "testLoss",
    title: "mlrl.curve.depthLoss",
    y: "mlrl.axis.depthLoss",
    x: "mlrl.axis.depth",
    series: [{ key: "testLoss", label: "mlrl.series.testLoss" }],
    log: false,
  },
];

const GROUPS: Record<ModelKind, CurveGroup[]> = {
  "mlp-predictor": MLP_GROUPS,
  "scheduler-cost": MLP_GROUPS,
  "rl-policy": PPO_GROUPS,
  "depth-sweep": DEPTH_GROUPS,
};

/** Curves the trainer stored that no group knows about still get a (linear) chart of their own. */
function groupsFor(kind: ModelKind, curves: Record<string, number[]>): CurveGroup[] {
  const known = GROUPS[kind] ?? [];
  const used = new Set(known.flatMap((g) => g.series.map((s) => s.key)));
  const extra: CurveGroup[] = Object.keys(curves)
    .filter((k) => !used.has(k) && (curves[k]?.length ?? 0) > 1)
    .map((k) => ({
      id: k,
      title: null,
      y: "mlrl.axis.value" as const,
      x: "mlrl.axis.step" as const,
      series: [{ key: k, label: "mlrl.axis.value" as const }],
      log: false,
    }));
  return [...known, ...extra].filter((g) => g.series.some((s) => (curves[s.key]?.length ?? 0) > 0));
}

function CurveChart({
  group,
  curves,
  expectedPoints,
}: {
  group: CurveGroup;
  curves: Record<string, number[]>;
  /** Number of epochs the metrics report: a shorter curve was down-sampled. */
  expectedPoints: number | null;
}) {
  const { t, fmt } = useI18n();
  const theme = useChartTheme();
  const lines = useMemo(
    () =>
      group.series
        .map((s) => ({ key: s.key, name: t(s.label), values: curves[s.key] ?? [] }))
        .filter((l) => l.values.length > 0),
    [group, curves, t],
  );
  const log = group.log && canUseLog(lines);
  const yName = `${t(group.y)}${log ? `, ${t("chart.logScale")}` : ""}`;
  const option = useMemo(
    () =>
      curveOption(theme, {
        lines,
        xName: t(group.x),
        yName,
        log,
        formatY: (v) => fmt.sig(v, 3),
        formatX: (v) => fmt.int(v),
      }),
    [theme, lines, group.x, yName, log, fmt, t],
  );
  const points = Math.max(...lines.map((l) => l.values.length));
  const rows = Array.from({ length: points }, (_, i) => i);
  const columns: Column<number>[] = [
    { key: "i", header: t(group.x), align: "right", cell: (i) => i + 1 },
    ...lines.map((l) => ({
      key: l.key,
      header: l.name,
      align: "right" as const,
      cell: (i: number) => fmt.sig(l.values[i], 4),
    })),
  ];
  const downsampled =
    expectedPoints !== null && expectedPoints > points && group.x === "mlrl.axis.epoch";
  return (
    <ChartCard
      headingLevel={3}
      title={group.title ? t(group.title) : group.id}
      subtitle={log ? t("mlrl.logNote") : undefined}
      option={lines.length > 0 ? option : null}
      height={240}
      testId={`curve-${group.id}`}
      footer={
        downsampled ? t("mlrl.downsampled", { n: points, epochs: expectedPoints }) : undefined
      }
      table={{ columns, rows, getKey: (i) => i }}
    />
  );
}

/** Charts of every curve a trainer stored for a model kind (also used for the live curves of a training run). */
export function CurvesView({
  kind,
  curves,
  epochs = null,
  testId = "curves",
}: {
  kind: ModelKind;
  curves: Record<string, number[]>;
  epochs?: number | null;
  testId?: string;
}) {
  const { t } = useI18n();
  const groups = groupsFor(kind, curves);
  if (groups.length === 0) {
    return (
      <p className="m-0 text-sm text-muted" data-testid={`${testId}-none`}>
        {t("mlrl.curves.none")}
      </p>
    );
  }
  return (
    <div
      data-testid={testId}
      className={kind === "rl-policy" ? "grid gap-4 md:grid-cols-2" : "space-y-4"}
    >
      {groups.map((g) => (
        <CurveChart key={g.id} group={g} curves={curves} expectedPoints={epochs} />
      ))}
    </div>
  );
}

function Curves({ model }: { model: ModelDetail }) {
  const { t } = useI18n();
  const epochs = typeof model.metrics.epochs === "number" ? model.metrics.epochs : null;
  return (
    <section aria-labelledby="curves-heading" className="flex flex-col gap-4">
      <h2 id="curves-heading" className="m-0 text-lg font-semibold">
        {t("mlrl.curves.title")}
      </h2>
      <CurvesView kind={model.kind} curves={model.curves} epochs={epochs} />
    </section>
  );
}

function MetricsCard({ model }: { model: ModelDetail }) {
  const { t } = useI18n();
  const f = useMetricFormat();
  const rows = Object.entries(model.metrics).sort(([a], [b]) => a.localeCompare(b));
  const columns: Column<[string, number]>[] = [
    {
      key: "metric",
      header: t("mlrl.card.metric"),
      cell: ([k]) => {
        const label = f.label(k);
        return (
          <>
            <span className="block">{label}</span>
            {label !== k && <code className="block font-mono text-xs text-muted">{k}</code>}
          </>
        );
      },
    },
    {
      key: "value",
      header: t("mlrl.card.value"),
      align: "right",
      cell: ([k, v]) => f.value(v, k),
    },
  ];
  return (
    <Card title={t("mlrl.card.metrics")} testId="model-metrics">
      <DataTable
        caption={t("mlrl.card.metrics")}
        columns={columns}
        rows={rows}
        getKey={([k]) => k}
        dense
        empty={t("mlrl.card.noMetrics")}
      />
    </Card>
  );
}

/** The held-out verdict of a learned policy: does it beat the heuristic, with its 95 % CI (the activation gate). */
function beatsHeuristicText(
  m: Record<string, number>,
  t: ReturnType<typeof useI18n>["t"],
  fmt: ReturnType<typeof useI18n>["fmt"],
): string {
  const n = m.confirmTasks;
  if (typeof m.beatsHeuristic !== "number" || typeof n !== "number" || n < 1) {
    return t("mlrl.card.beatsNone");
  }
  return t(m.beatsHeuristic === 1 ? "mlrl.card.beatsYes" : "mlrl.card.beatsNo", {
    delta: fmt.sig(m.confirmDeltaReward ?? 0, 3),
    lo: fmt.sig(m.confirmDeltaCiLo ?? 0, 3),
    hi: fmt.sig(m.confirmDeltaCiHi ?? 0, 3),
    n: fmt.int(n),
  });
}

function CardBody({ model }: { model: ModelDetail }) {
  const { t, fmt } = useI18n();
  const statusLabel = useStatusLabel();
  const card = isRecord(model.card) ? model.card : {};
  const networks = isRecord(card.networks) ? Object.entries(card.networks) : [];
  const notes = strings(card.notes);
  const hyper = flatten(card.hyperparameters);
  const profile = typeof card.profile === "string" ? card.profile : undefined;
  const samples = typeof card.samples === "number" ? card.samples : undefined;
  const none = t("common.none");
  const hyperColumns: Column<[string, string]>[] = [
    {
      key: "k",
      header: t("mlrl.card.param"),
      cell: ([k]) => <code className="font-mono text-xs">{k}</code>,
    },
    {
      key: "v",
      header: t("mlrl.card.value"),
      cell: ([, v]) => <span className="font-mono text-xs">{v}</span>,
    },
  ];
  return (
    <Card
      title={t("mlrl.card.title")}
      subtitle={`${t(`mlrl.kind.${model.kind}`)} · ${model.name}`}
      testId="model-card"
    >
      <Fields
        rows={[
          {
            label: t("mlrl.card.id"),
            value: <code className="break-all font-mono text-xs">{model.id}</code>,
          },
          {
            label: t("mlrl.col.kind"),
            value: <code className="font-mono text-xs">{model.kind}</code>,
          },
          {
            label: t("mlrl.col.version"),
            value: <code className="break-all font-mono text-xs">{model.version}</code>,
          },
          {
            label: t("mlrl.col.source"),
            value:
              model.source === "bundled" ? (
                <Badge>{t("mlrl.source.bundled")}</Badge>
              ) : (
                <Badge tone="accent">{t("mlrl.source.r2")}</Badge>
              ),
          },
          { label: t("mlrl.col.status"), value: statusLabel(model.status) },
          { label: t("mlrl.col.active"), value: t(model.active ? "common.yes" : "common.no") },
          ...(model.kind === "rl-policy"
            ? [
                {
                  label: t("mlrl.card.beats"),
                  value: (
                    <span data-testid="model-beats">
                      {beatsHeuristicText(model.metrics, t, fmt)}
                    </span>
                  ),
                },
              ]
            : []),
          {
            label: t("mlrl.col.created"),
            value: model.createdAt === null ? none : fmt.date(model.createdAt),
          },
          ...(profile ? [{ label: t("mlrl.card.profile"), value: profile }] : []),
          ...(samples === undefined
            ? []
            : [{ label: t("mlrl.card.samples"), value: fmt.int(samples) }]),
          ...(model.trainingRunId
            ? [
                {
                  label: t("mlrl.card.run"),
                  value: <code className="break-all font-mono text-xs">{model.trainingRunId}</code>,
                },
              ]
            : []),
        ]}
      />
      <p
        className="mt-4 mb-0 rounded-lg bg-sunken px-3 py-2 text-xs text-muted"
        data-testid="model-provenance"
      >
        {model.source === "bundled" ? t("mlrl.card.bundledNote") : t("mlrl.card.r2Note")}
      </p>

      {networks.length > 0 && (
        <>
          <h3 className="mt-5 mb-2 text-sm font-semibold">{t("mlrl.card.networks")}</h3>
          <ul className="m-0 list-none space-y-1 p-0 text-sm" data-testid="model-networks">
            {networks.map(([name, n]) => {
              const net = isRecord(n) ? n : {};
              const sizes = Array.isArray(net.sizes) ? net.sizes.join(" → ") : none;
              const activation = typeof net.activation === "string" ? net.activation : undefined;
              return (
                <li key={name}>
                  <span className="text-muted">{name}: </span>
                  <span className="tnum font-mono text-xs">{sizes}</span>
                  {activation && <span className="text-muted"> · {activation}</span>}
                </li>
              );
            })}
          </ul>
        </>
      )}

      {notes.length > 0 && (
        <>
          <h3 className="mt-5 mb-2 text-sm font-semibold">{t("mlrl.card.notes")}</h3>
          <ul className="m-0 list-disc space-y-1 pl-5 text-sm text-muted" data-testid="model-notes">
            {notes.map((n) => (
              <li key={n}>{n}</li>
            ))}
          </ul>
        </>
      )}

      {hyper.length > 0 && (
        <Disclosure className="mt-3" summary={t("mlrl.card.hyper")} testId="model-hyper">
          <DataTable
            caption={t("mlrl.card.hyper")}
            columns={hyperColumns}
            rows={hyper}
            getKey={([k]) => k}
            dense
          />
        </Disclosure>
      )}
    </Card>
  );
}

function PanelSkeleton() {
  const { t } = useI18n();
  return (
    <div role="status" aria-label={t("common.loading")} className="space-y-4">
      <div className="grid gap-4 lg:grid-cols-2">
        <Skeleton className="h-80" />
        <Skeleton className="h-80" />
      </div>
      <Skeleton className="h-72" />
    </div>
  );
}

/** Card, metrics and training curves of the selected model (`GET /api/models/:id`). */
export function ModelPanel({ summary }: { summary: ModelSummary }) {
  const q = useQuery({
    queryKey: ["models", "detail", summary.id],
    queryFn: () => api.model(summary.id),
  });
  if (q.isPending) return <PanelSkeleton />;
  if (q.isError) return <ErrorState error={q.error} onRetry={() => void q.refetch()} />;
  return (
    <div className="space-y-4" data-testid="model-panel" data-model={q.data.id}>
      <div className="grid items-start gap-4 lg:grid-cols-2">
        <CardBody model={q.data} />
        <MetricsCard model={q.data} />
      </div>
      <Curves model={q.data} />
    </div>
  );
}
