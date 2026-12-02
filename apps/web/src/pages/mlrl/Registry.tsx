import { useState } from "react";
import type { ModelKind, ModelSummary } from "../../../shared/api.ts";
import { useI18n } from "../../i18n/index.tsx";
import { Badge } from "../../ui/Badge.tsx";
import { Button } from "../../ui/Button.tsx";
import { type Column, DataTable } from "../../ui/DataTable.tsx";
import { HEADLINE, useMetricFormat, useStatusLabel } from "./labels.ts";

const KIND_ORDER: readonly ModelKind[] = [
  "mlp-predictor",
  "rl-policy",
  "scheduler-cost",
  "depth-sweep",
];

/** Versions shown per kind until the list is expanded (a registry that has seen many trainings is long). */
const PER_KIND = 3;

/**
 * Registry order: by kind, the active version first, then the bundled model, then trained versions
 * newest first. Collapsed, each kind keeps its first `PER_KIND` rows (and the selected one).
 */
function arrange(
  models: readonly ModelSummary[],
  selectedId: string | null,
  expanded: boolean,
): ModelSummary[] {
  const sorted = [...models].sort(
    (a, b) =>
      KIND_ORDER.indexOf(a.kind) - KIND_ORDER.indexOf(b.kind) ||
      Number(b.active) - Number(a.active) ||
      Number(b.source === "bundled") - Number(a.source === "bundled") ||
      (b.createdAt ?? 0) - (a.createdAt ?? 0),
  );
  if (expanded) return sorted;
  const seen = new Map<string, number>();
  return sorted.filter((m) => {
    const n = seen.get(m.kind) ?? 0;
    seen.set(m.kind, n + 1);
    return n < PER_KIND || m.id === selectedId;
  });
}

function HeadlineMetrics({ model }: { model: ModelSummary }) {
  const { t } = useI18n();
  const f = useMetricFormat();
  const keys = HEADLINE[model.kind].filter((k) => typeof model.metrics[k] === "number");
  if (keys.length === 0) return <span className="text-muted">{t("common.none")}</span>;
  return (
    <ul className="m-0 list-none space-y-0.5 p-0 text-xs">
      {keys.map((k) => (
        <li key={k} className="whitespace-nowrap">
          <span className="text-muted">{f.label(k)}: </span>
          <span className="tnum font-medium">{f.value(model.metrics[k] as number, k)}</span>
        </li>
      ))}
    </ul>
  );
}

/**
 * Model registry (`GET /api/models`): trained R2 versions and the bundled smoke models. Selecting a row
 * shows its card and curves below.
 */
export function Registry({
  models,
  selectedId,
  onSelect,
  onActivate,
}: {
  models: readonly ModelSummary[];
  selectedId: string | null;
  onSelect: (id: string) => void;
  onActivate: (model: ModelSummary) => void;
}) {
  const { t, fmt } = useI18n();
  const statusLabel = useStatusLabel();
  const [expanded, setExpanded] = useState(false);
  const rows = arrange(models, selectedId, expanded);
  const hasMore = arrange(models, selectedId, false).length < models.length;
  const columns: Column<ModelSummary>[] = [
    {
      key: "kind",
      header: t("mlrl.col.kind"),
      cell: (m) => (
        <>
          <span className="block">{t(`mlrl.kind.${m.kind}`)}</span>
          <code className="block font-mono text-xs text-muted">{m.kind}</code>
        </>
      ),
    },
    {
      key: "name",
      header: `${t("mlrl.col.name")} · ${t("mlrl.col.version")}`,
      cell: (m) => (
        <>
          <button
            type="button"
            aria-pressed={m.id === selectedId}
            onClick={() => onSelect(m.id)}
            data-testid="model-select"
            data-model-id={m.id}
            className="cursor-pointer whitespace-nowrap rounded px-1 py-0.5 text-left font-medium text-accent underline-offset-2 hover:underline aria-pressed:bg-accent-soft"
          >
            {m.name}
          </button>
          <code
            title={m.version}
            className="mt-0.5 block max-w-[11rem] truncate px-1 font-mono text-xs text-muted"
            data-testid="model-version"
          >
            {m.version}
          </code>
        </>
      ),
    },
    {
      key: "source",
      header: `${t("mlrl.col.source")} · ${t("mlrl.col.active")}`,
      cell: (m) => (
        <span className="flex flex-wrap gap-1">
          {m.source === "bundled" ? (
            <Badge title={t("mlrl.source.bundled.hint")}>{t("mlrl.source.bundled")}</Badge>
          ) : (
            <Badge tone="accent" title={t("mlrl.source.r2.hint")}>
              {t("mlrl.source.r2")}
            </Badge>
          )}
          {m.active && (
            <Badge tone="ok" dot>
              {t("mlrl.active")}
            </Badge>
          )}
        </span>
      ),
    },
    {
      key: "status",
      header: t("mlrl.col.status"),
      cell: (m) => statusLabel(m.status),
    },
    { key: "metrics", header: t("mlrl.col.metrics"), cell: (m) => <HeadlineMetrics model={m} /> },
    {
      key: "created",
      header: t("mlrl.col.created"),
      cell: (m) => (m.createdAt === null ? t("common.none") : fmt.date(m.createdAt)),
    },
    {
      key: "actions",
      // A visible header: an `sr-only` (absolutely positioned) span would escape the table's scroll box.
      header: t("mlrl.col.actions"),
      cell: (m) =>
        m.source === "r2" && m.status === "ready" && !m.active ? (
          <Button size="sm" data-testid="model-activate" onClick={() => onActivate(m)}>
            {t("mlrl.activate")}
          </Button>
        ) : null,
    },
  ];
  return (
    <>
      <DataTable
        caption={t("mlrl.registry.caption")}
        columns={columns}
        rows={rows}
        getKey={(m) => m.id}
        testId="registry-table"
        rowTestId="model-row"
        dense
        rowClassName={(m) => (m.id === selectedId ? "bg-accent-soft/50" : undefined)}
      />
      {(hasMore || expanded) && (
        <Button
          size="sm"
          variant="ghost"
          className="mt-2"
          data-testid="registry-toggle"
          aria-expanded={expanded}
          onClick={() => setExpanded((e) => !e)}
        >
          {expanded
            ? t("mlrl.registry.showLess")
            : t("mlrl.registry.showAll", { n: models.length })}
        </Button>
      )}
    </>
  );
}
