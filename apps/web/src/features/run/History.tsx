import type { IterationRow } from "@ams/core";
import { useI18n } from "../../i18n/index.tsx";
import { Badge } from "../../ui/Badge.tsx";
import { cn } from "../../ui/cn.ts";
import { type Column, DataTable } from "../../ui/DataTable.tsx";
import { Card } from "../../ui/Page.tsx";
import { displayIteration } from "./derive.ts";
import { levelName, resourcesLabel } from "./names.ts";

/** Adaptation history table (thesis Д5): iteration, method, h, level L, subtasks, resources, error, criteria, correction, predictor ratio. */
export function HistoryTable({ rows }: { rows: readonly IterationRow[] }) {
  const { t, fmt } = useI18n();
  const flag = (ok: boolean, label: string) => (
    <Badge tone={ok ? "ok" : "bad"} title={label}>
      <span aria-hidden="true">{ok ? "✓" : "✗"}</span>
      <span className="sr-only">{ok ? t("common.yes") : t("common.no")} </span>
      {label}
    </Badge>
  );
  const cols: Column<IterationRow>[] = [
    {
      key: "k",
      header: t("run.col.iteration"),
      cell: (r) => <span className="font-semibold">{displayIteration(r.iteration)}</span>,
    },
    {
      key: "method",
      header: t("run.col.method"),
      cell: (r) => (
        <span>
          <span className="font-mono">{r.method}</span>
          {Object.keys(r.methodMix).length > 1 && (
            <span className="block text-xs text-muted">
              {Object.entries(r.methodMix)
                .map(([m, n]) => `${m}×${n}`)
                .join(", ")}
            </span>
          )}
        </span>
      ),
    },
    { key: "h", header: "h", align: "right", cell: (r) => fmt.sig(r.h, 4) },
    {
      key: "level",
      header: t("run.col.level"),
      cell: (r) => <span title={levelName(t, r.level)}>{r.level}</span>,
    },
    {
      key: "subtasks",
      header: t("run.col.subtasks"),
      align: "right",
      cell: (r) => fmt.int(r.subtasks),
    },
    {
      key: "resources",
      header: t("run.col.resources"),
      cell: (r) => <span className="whitespace-nowrap">{resourcesLabel(t, r.resources)}</span>,
    },
    {
      key: "error",
      header: t("run.axis.error"),
      align: "right",
      cell: (r) => (r.status === "ok" ? fmt.sci(r.error, 3) : t("run.status.solverError")),
    },
    {
      key: "criteria",
      header: t("run.col.criteria"),
      cell: (r) =>
        r.status === "ok" ? (
          <span className="flex flex-wrap gap-1">
            {flag(r.criteria.error, "ε")}
            {flag(r.criteria.time, "t")}
            {flag(r.criteria.memory, "mem")}
          </span>
        ) : (
          <Badge tone="bad">{t("run.status.solverError")}</Badge>
        ),
    },
    {
      key: "correction",
      header: t("run.col.correction"),
      cell: (r) => (
        <Badge
          tone={
            r.correction === "initial" ? "neutral" : r.correction === "S'" ? "accent" : "adaptive"
          }
          title={t(`correction.${r.correction}`)}
        >
          {r.correction === "initial" ? t("run.correction.initial") : r.correction}
        </Badge>
      ),
    },
    {
      key: "ratio",
      header: t("run.col.ratio"),
      align: "right",
      cell: (r) => (r.status === "ok" ? `×${fmt.sig(r.ratio.error, 3)}` : t("common.none")),
    },
    {
      key: "models",
      header: t("run.col.models"),
      cell: (r) =>
        r.models ? (
          <span className="block max-w-56 text-xs leading-snug text-muted">
            {Object.entries(r.models)
              .map(([k, v]) => `${k}: ${v}`)
              .join(" · ")}
          </span>
        ) : (
          t("common.none")
        ),
    },
    {
      key: "changes",
      header: t("run.col.changes"),
      cell: (r) =>
        r.changes.length ? (
          <span className="block max-w-64 text-xs leading-snug">{r.changes.join("; ")}</span>
        ) : (
          t("common.none")
        ),
    },
  ];
  return (
    <Card title={t("run.history.title")} subtitle={t("run.history.sub")} testId="history">
      <DataTable
        caption={t("run.history.title")}
        columns={cols}
        rows={rows}
        getKey={(r) => r.iteration}
        rowTestId="history-row"
        testId="history-table"
        empty={t("run.chart.waiting")}
        rowClassName={(r) => cn(r.status !== "ok" && "bg-bad-soft/50")}
      />
    </Card>
  );
}

/** Compact iteration timeline: one chip per iteration; the selected one drives the decomposition view. */
export function Timeline({
  rows,
  selected,
  onSelect,
  live,
  max,
}: {
  rows: readonly IterationRow[];
  selected: number | null;
  onSelect: (iteration: number) => void;
  live: boolean;
  max: number | null;
}) {
  const { t, fmt } = useI18n();
  return (
    <ol
      aria-label={t("run.timeline")}
      data-testid="timeline"
      className="m-0 flex list-none gap-2 overflow-x-auto p-0 pb-1 [scrollbar-width:thin]"
    >
      {rows.map((r) => {
        const sel = r.iteration === selected;
        return (
          <li key={r.iteration} className="shrink-0">
            <button
              type="button"
              data-testid="timeline-item"
              aria-pressed={sel}
              onClick={() => onSelect(r.iteration)}
              className={cn(
                "flex min-w-32 cursor-pointer flex-col gap-0.5 rounded-lg border px-3 py-2 text-left transition-[border-color,background-color,transform] duration-150 active:scale-[0.97]",
                sel ? "border-accent bg-accent-soft" : "border-line bg-surface hover:bg-sunken",
              )}
            >
              <span className="flex items-center justify-between gap-2 text-xs font-semibold">
                <span>
                  {t("run.col.iteration")} {displayIteration(r.iteration)}
                </span>
                <span
                  aria-hidden="true"
                  className={
                    r.status !== "ok" ? "text-bad" : r.criteriaMet ? "text-ok" : "text-warn"
                  }
                >
                  {r.status !== "ok" ? "✗" : r.criteriaMet ? "✓" : "…"}
                </span>
              </span>
              <span className="font-mono text-xs">{r.method}</span>
              <span className="tnum text-xs text-muted">
                {r.status === "ok" ? fmt.sci(r.error, 2) : t("run.status.solverError")}
              </span>
              <span className="text-[11px] text-muted">
                {r.correction === "initial" ? t("run.correction.initial") : r.correction}
              </span>
            </button>
          </li>
        );
      })}
      {live && (
        <li className="shrink-0" aria-hidden="true">
          <div className="ams-skeleton flex h-[5.5rem] min-w-32 items-center justify-center rounded-lg border border-dashed border-line-strong text-xs text-muted">
            {t("run.timeline.running", { k: rows.length + 1, max: max ?? "?" })}
          </div>
        </li>
      )}
    </ol>
  );
}
