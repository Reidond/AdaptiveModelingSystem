import type { UseQueryResult } from "@tanstack/react-query";
import { type ReactNode, useMemo, useState } from "react";
import type { ExperimentResponse } from "../../../shared/api.ts";
import { ChartCard, type ChartTable } from "../../charts/ChartCard.tsx";
import type { Option } from "../../charts/options.ts";
import type { DictKey } from "../../i18n/dict.ts";
import { useI18n } from "../../i18n/index.tsx";
import { type Column, DataTable } from "../../ui/DataTable.tsx";
import { Disclosure } from "../../ui/Disclosure.tsx";
import { Modal } from "../../ui/Overlays.tsx";
import { Card, Stat } from "../../ui/Page.tsx";
import { ErrorState } from "../../ui/States.tsx";
import { TimingBadge } from "../../ui/TimingBadge.tsx";

export type Payload = ExperimentResponse;
export type Row = Record<string, unknown>;
export type PayloadTable = Payload["tables"][number];

export const isNum = (v: unknown): v is number => typeof v === "number" && Number.isFinite(v);

/** Numeric field of a payload row (NaN when missing, so charts drop the point). */
export const numAt = (row: Row, key: string): number => {
  const v = row[key];
  return isNum(v) ? v : Number.NaN;
};

export function tableOf(payload: Payload, id: string): PayloadTable | undefined {
  return payload.tables.find((t) => t.id === id);
}

export function rowsOf(payload: Payload, id: string): Row[] {
  return (tableOf(payload, id)?.rows ?? []) as Row[];
}

export const summaryNum = (payload: Payload, key: string): number | undefined => {
  const v = payload.summary[key];
  return isNum(v) ? v : undefined;
};

// ───────────────────────────── curves ─────────────────────────────

/** Linear interpolation of the curve `c` at `x` (clamped to the end values). */
export function interp(c: { x: readonly number[]; y: readonly number[] }, x: number): number {
  const n = c.x.length;
  if (n === 0) return Number.NaN;
  if (x <= (c.x[0] as number)) return c.y[0] as number;
  if (x >= (c.x[n - 1] as number)) return c.y[n - 1] as number;
  let lo = 0;
  let hi = n - 1;
  while (hi - lo > 1) {
    const mid = (lo + hi) >> 1;
    if ((c.x[mid] as number) <= x) lo = mid;
    else hi = mid;
  }
  const x0 = c.x[lo] as number;
  const x1 = c.x[hi] as number;
  const w = x1 === x0 ? 0 : (x - x0) / (x1 - x0);
  return (c.y[lo] as number) * (1 - w) + (c.y[hi] as number) * w;
}

/** `count + 1` equally spaced abscissae over [a, b] (down-sampled summaries of long curves). */
export const gridOf = (a: number, b: number, count: number): number[] =>
  Array.from({ length: count + 1 }, (_, i) => a + ((b - a) * i) / count);

/** Every `stride`-th point so that at most `max` remain (first and last kept). */
export function thinRows<T>(items: readonly T[], max: number): { rows: T[]; stride: number } {
  if (items.length <= max) return { rows: [...items], stride: 1 };
  const stride = Math.ceil((items.length - 1) / (max - 1));
  const rows = items.filter((_, i) => i % stride === 0);
  const last = items[items.length - 1];
  if (last !== undefined && rows[rows.length - 1] !== last) rows.push(last);
  return { rows, stride };
}

// ───────────────────────────── localized payload strings ─────────────────────────────

/** Method names as the payload prints them → dictionary keys (the payload strings are English only). */
export const METHOD_KEYS: Record<string, DictKey> = {
  "Uniform h=0.01": "experiments.method.uniformFine",
  "Uniform h=0.05": "experiments.method.uniformCoarse",
  Adaptive: "experiments.method.adaptive",
  Uniform: "experiments.method.uniform",
  "Adaptive (grid selection)": "experiments.method.gridSelection",
  "Reference fine": "experiments.method.reference",
  "Uniform coarse": "experiments.method.coarse",
  "Adaptive (heuristic Δx)": "experiments.method.heuristic",
};

// ───────────────────────────── number / time formatting ─────────────────────────────

/** A duration in ms: below the clock's resolution it reads “<1 ms” — never a speed claim. */
export function useFormatters() {
  const { fmt, t } = useI18n();
  return useMemo(() => {
    const dash = t("common.none");
    const unit = { ms: t("experiments.unit.ms"), s: t("experiments.unit.s") };
    const sig = (v: unknown, digits = 4): string => (isNum(v) ? fmt.sig(v, digits) : dash);
    const sci = (v: unknown, digits = 2): string => (isNum(v) ? fmt.sci(v, digits) : dash);
    const ms = (v: unknown): string => {
      if (!isNum(v)) return dash;
      // Non-breaking space: a value and its unit stay together.
      return (v < 1 ? `<1 ${unit.ms}` : fmt.ms(v, unit)).replace(" ", " ");
    };
    return { sig, sci, ms, unit, dash };
  }, [fmt, t]);
}

/** Localizes the English method names of the payload rows. */
export function useMethodName(): (name: unknown) => string {
  const { t } = useI18n();
  return useMemo(
    () => (name: unknown) => {
      const key = typeof name === "string" ? METHOD_KEYS[name] : undefined;
      return key ? t(key) : String(name ?? "—");
    },
    [t],
  );
}

/** Whether a measured time is above the 1 ms clock resolution (so ratios of times mean something). */
export const timeReliable = (ms: unknown): ms is number => isNum(ms) && ms >= 1;

// ───────────────────────────── reference (“reported in thesis”) cell ─────────────────────────────

const REF_LABELS: Record<string, DictKey> = {
  analytic: "experiments.refKey.analytic",
  numeric: "experiments.refKey.numeric",
  reference: "experiments.refKey.reference",
  adaptive: "experiments.refKey.adaptive",
  model: "experiments.refKey.model",
  relativeErrorPercent: "experiments.refKey.relativeErrorPercent",
  Nx: "experiments.refKey.Nx",
  dxMin: "experiments.refKey.dxMin",
  dxMax: "experiments.refKey.dxMax",
  Nt: "experiments.refKey.Nt",
  timeS: "experiments.refKey.timeS",
  l2Percent: "experiments.refKey.l2Percent",
  maxPercent: "experiments.refKey.maxPercent",
  speedup: "experiments.refKey.speedup",
  meanReward: "experiments.refKey.meanReward",
  nodes: "experiments.refKey.nodes",
  maxError: "experiments.refKey.maxError",
  adaptiveMeanDeviationPercent: "experiments.refKey.adaptiveMeanDeviationPercent",
  uniformMeanDeviationPercent: "experiments.refKey.uniformMeanDeviationPercent",
  resourceSavings: "experiments.refKey.resourceSavings",
  time: "experiments.refKey.time",
  efficiency: "experiments.refKey.efficiency",
};

/**
 * The value of a thesis table, rendered clearly apart from computed numbers (muted + italic from the column,
 * label/value pairs, never mixed into computed columns). One or two values read inline; a longer record is behind a
 * small button that opens it in a dialog, so the cell never sizes the table row.
 */
export function ThesisCell({ value }: { value: unknown }) {
  const { fmt, t } = useI18n();
  const [open, setOpen] = useState(false);
  if (value === null || value === undefined) return <span aria-hidden="true">—</span>;
  const show = (v: unknown): string =>
    isNum(v) ? fmt.sig(v, 4) : Array.isArray(v) ? v.join("–") : String(v);
  if (typeof value !== "object" || Array.isArray(value)) return <>{show(value)}</>;
  const entries = Object.entries(value as Row).filter(([, v]) => v !== null && v !== undefined);
  const pairs = entries.map(([k, v]) => ({
    key: k,
    label: REF_LABELS[k] ? t(REF_LABELS[k]) : k,
    value: show(v),
  }));
  if (pairs.length <= 2) {
    return (
      <dl className="m-0 flex flex-col gap-y-0.5 text-xs">
        {pairs.map((p) => (
          <div key={p.key} className="flex gap-1.5 whitespace-nowrap">
            <dt className="after:content-[':']">{p.label}</dt>
            <dd className="m-0">{p.value}</dd>
          </div>
        ))}
      </dl>
    );
  }
  return (
    <>
      <button
        type="button"
        data-testid="thesis-ref-open"
        aria-haspopup="dialog"
        onClick={() => setOpen(true)}
        className="inline-flex min-h-6 items-center whitespace-nowrap rounded-md px-1.5 text-xs font-medium text-accent not-italic underline decoration-dotted underline-offset-2 hover:bg-accent-soft focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-accent"
      >
        {t("experiments.ref.show", { n: pairs.length })}
      </button>
      <Modal
        open={open}
        onOpenChange={setOpen}
        title={t("common.reported")}
        description={t("experiments.ref.hint")}
        testId="thesis-ref-dialog"
      >
        <dl className="m-0 grid grid-cols-[auto_1fr] gap-x-4 gap-y-1 text-sm">
          {pairs.map((p) => (
            <div key={p.key} className="contents">
              <dt className="text-muted">{p.label}</dt>
              <dd className="tnum m-0 text-right">{p.value}</dd>
            </div>
          ))}
        </dl>
      </Modal>
    </>
  );
}

// ───────────────────────────── tables ─────────────────────────────

export interface ColumnTweak {
  hidden?: boolean;
  digits?: number;
  align?: "left" | "right" | "center";
  header?: ReactNode;
  cell?: (row: Row, index: number) => ReactNode;
  className?: string;
}

/**
 * A payload table: every computed column, plus the thesis column (labelled “reported in thesis,
 * reference only”). `tweaks` adjust single columns by key.
 */
export function ExperimentTableCard({
  table,
  tweaks = {},
  order,
  subtitle,
  footer,
  rowClassName,
  thesisHeader,
  headingLevel = 2,
  title,
  actions,
}: {
  table: PayloadTable;
  tweaks?: Record<string, ColumnTweak>;
  order?: string[];
  subtitle?: ReactNode;
  footer?: ReactNode;
  rowClassName?: (row: Row, index: number) => string | undefined;
  thesisHeader?: string;
  headingLevel?: 2 | 3;
  /** Replaces the payload's table title (e.g. when it is not localized). */
  title?: string;
  actions?: ReactNode;
}) {
  const { t, loc } = useI18n();
  const f = useFormatters();
  const rows = table.rows as Row[];

  const columns = useMemo(() => {
    const byKey = new Map(table.columns.map((c) => [c.key, c]));
    const keys = order ? order.filter((k) => byKey.has(k)) : table.columns.map((c) => c.key);
    const out: Column<Row>[] = [];
    for (const key of keys) {
      const c = byKey.get(key);
      if (!c) continue;
      const tweak = tweaks[key] ?? {};
      if (tweak.hidden) continue;
      const isThesis = c.source === "thesis";
      const sample = rows.find((r) => r[key] !== null && r[key] !== undefined)?.[key];
      const align = tweak.align ?? (isNum(sample) ? "right" : "left");
      const title: ReactNode = isThesis ? (
        <span
          data-testid="thesis-column"
          className="inline-block max-w-[12rem] whitespace-normal align-top"
        >
          {thesisHeader ?? t("common.reported")}
        </span>
      ) : (
        (tweak.header ?? (
          <span className="inline-block max-w-[12rem] whitespace-normal align-top">
            {loc(c.label)}
          </span>
        ))
      );
      // A column of times (or of ratios of times) states where they come from — a modelled number is never
      // presented as measured (SPEC §9).
      const header: ReactNode =
        !isThesis && c.timing ? (
          <span
            className={`inline-flex flex-col gap-1 align-top ${align === "right" ? "items-end" : "items-start"}`}
          >
            {title}
            <TimingBadge source={c.timing} />
          </span>
        ) : (
          title
        );
      out.push({
        key,
        header,
        label: isThesis ? (thesisHeader ?? t("common.reported")) : loc(c.label),
        align,
        reference: isThesis,
        className: [isThesis && "border-l border-line-strong", tweak.className]
          .filter(Boolean)
          .join(" "),
        cell:
          tweak.cell ??
          ((row) => {
            const v = row[key];
            if (isThesis) return <ThesisCell value={v} />;
            if (typeof v === "boolean") return v ? t("common.yes") : t("common.no");
            if (isNum(v)) return f.sig(v, tweak.digits ?? 4);
            if (v && typeof v === "object" && "uk" in v && "en" in v)
              return loc(v as { uk: string; en: string });
            return v === null || v === undefined ? f.dash : String(v);
          }),
      });
    }
    return out;
  }, [table.columns, order, tweaks, rows, t, loc, f]);

  const heading = title ?? loc(table.title);
  return (
    <Card
      title={heading}
      subtitle={subtitle}
      headingLevel={headingLevel}
      testId={`exp-table-card-${table.id}`}
      {...(actions ? { actions } : {})}
    >
      <DataTable
        caption={heading}
        columns={columns}
        rows={rows}
        getKey={(_, i) => i}
        dense
        testId={`exp-table-${table.id}`}
        rowTestId="exp-row"
        {...(rowClassName ? { rowClassName } : {})}
      />
      {footer && <div className="mt-2 text-xs text-muted">{footer}</div>}
    </Card>
  );
}

/** A right-aligned numeric column of a chart's data-table fallback. */
export function numColumn(
  key: string,
  header: ReactNode,
  sig: (v: unknown, digits?: number) => string,
  digits = 4,
): Column<Row> {
  return { key, header, align: "right", cell: (r) => sig(r[key], digits) };
}

// ───────────────────────────── headline numbers ─────────────────────────────

export interface StatItem {
  key: string;
  label: string;
  value: ReactNode;
  hint?: ReactNode;
  tone?: "ok" | "bad" | "warn";
}

export function StatGrid({ items }: { items: StatItem[] }) {
  return (
    <div data-testid="exp-stats" className="grid grid-cols-2 gap-3 sm:grid-cols-3 xl:grid-cols-4">
      {items.map((s) => (
        <Stat
          key={s.key}
          label={s.label}
          value={s.value}
          {...(s.hint ? { hint: s.hint } : {})}
          {...(s.tone ? { tone: s.tone } : {})}
        />
      ))}
    </div>
  );
}

// ───────────────────────────── charts computed in the browser ─────────────────────────────

/** A chart whose data comes from a Web Worker query: skeleton → chart, or an error with retry. */
export function ChartSlot<Row>({
  query,
  option,
  table,
  title,
  subtitle,
  height = 300,
  renderer,
  testId,
  actions,
  footer,
  className,
}: {
  query: Pick<UseQueryResult<unknown, Error>, "isPending" | "isError" | "error" | "refetch">;
  option: Option | null;
  table: ChartTable<Row>;
  title: string;
  subtitle?: ReactNode;
  height?: number;
  renderer?: "svg" | "canvas";
  testId: string;
  actions?: ReactNode;
  footer?: ReactNode;
  className?: string;
}) {
  const { t } = useI18n();
  if (query.isPending || query.isError) {
    return (
      <Card title={title} subtitle={subtitle} className={className} testId={testId}>
        {query.isError ? (
          <ErrorState
            compact
            title={t("experiments.profilesError")}
            error={query.error}
            onRetry={() => void query.refetch()}
          />
        ) : (
          <div role="status" aria-label={t("experiments.profilesLoading")}>
            <div aria-hidden="true" className="ams-skeleton w-full rounded-lg" style={{ height }} />
          </div>
        )}
      </Card>
    );
  }
  return (
    <ChartCard
      title={title}
      subtitle={subtitle}
      option={option}
      height={height}
      {...(renderer ? { renderer } : {})}
      table={table}
      testId={testId}
      {...(actions ? { actions } : {})}
      {...(footer ? { footer } : {})}
      {...(className ? { className } : {})}
    />
  );
}

// ───────────────────────────── honest differences ─────────────────────────────

export function HonestyCard({ items, serverNotes }: { items: string[]; serverNotes: string[] }) {
  const { t } = useI18n();
  return (
    <Card
      title={t("experiments.honesty.title")}
      subtitle={t("experiments.honesty.lead")}
      testId="exp-honesty"
    >
      <ul className="m-0 list-disc space-y-1.5 pl-5 text-sm leading-relaxed">
        {items.map((s) => (
          <li key={s}>{s}</li>
        ))}
      </ul>
      {serverNotes.length > 0 && (
        <Disclosure
          className="mt-3"
          summary={t("experiments.serverNotes")}
          testId="exp-server-notes"
        >
          <p className="mt-0 mb-2 text-xs text-muted">{t("experiments.serverNotes.lead")}</p>
          <ul className="m-0 list-disc space-y-1 pl-5 text-xs leading-relaxed text-muted">
            {serverNotes.map((s) => (
              <li key={s} lang="en">
                {s}
              </li>
            ))}
          </ul>
        </Disclosure>
      )}
    </Card>
  );
}

/** Caveat under tables that contain times: what their source (`ExperimentResult.timing`) allows to say about them. */
export function TimingNote({ timing }: { timing: string | null | undefined }) {
  const { t } = useI18n();
  return (
    <>
      {t(timing === "work-model" ? "experiments.timingNote" : "experiments.timingNote.unlabelled")}
    </>
  );
}
