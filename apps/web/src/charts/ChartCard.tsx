import type { ReactNode } from "react";
import { useI18n } from "../i18n/index.tsx";
import { type Column, DataTable } from "../ui/DataTable.tsx";
import { Disclosure } from "../ui/Disclosure.tsx";
import { Card } from "../ui/Page.tsx";
import { EmptyState } from "../ui/States.tsx";
import { EChart } from "./EChart.tsx";
import type { Option } from "./options.ts";

export interface ChartTable<Row> {
  columns: Column<Row>[];
  rows: readonly Row[];
  getKey: (row: Row, index: number) => string | number;
  /** Cap on rendered rows (big series); the rest is summarised in a note. */
  maxRows?: number;
}

/**
 * A titled chart with its data-table fallback ("Show data table" disclosure under the plot).
 * `option === null` renders an empty state instead of a chart.
 */
export function ChartCard<Row>({
  title,
  subtitle,
  option,
  height = 280,
  renderer,
  table,
  testId,
  actions,
  footer,
  empty,
  className,
  headingLevel = 2,
  deferLoad = false,
}: {
  title: string;
  subtitle?: ReactNode;
  option: Option | null;
  height?: number;
  renderer?: "svg" | "canvas";
  table: ChartTable<Row>;
  testId?: string;
  actions?: ReactNode;
  footer?: ReactNode;
  empty?: ReactNode;
  className?: string;
  headingLevel?: 2 | 3;
  /** Load the chart library only when the chart nears the viewport (below-the-fold charts of the first page). */
  deferLoad?: boolean;
}) {
  const { t } = useI18n();
  const cap = table.maxRows ?? 200;
  const shown = table.rows.length > cap ? table.rows.slice(0, cap) : table.rows;
  return (
    <Card
      title={title}
      subtitle={subtitle}
      actions={actions}
      className={className}
      testId={testId}
      headingLevel={headingLevel}
    >
      {option ? (
        <EChart
          option={option}
          height={height}
          {...(renderer ? { renderer } : {})}
          label={title}
          testId={testId ? `${testId}-plot` : undefined}
          defer={deferLoad}
        />
      ) : (
        <EmptyState title={t("chart.empty")} className="py-8">
          {empty}
        </EmptyState>
      )}
      {footer && <div className="mt-2 text-xs text-muted">{footer}</div>}
      {table.rows.length > 0 && (
        <Disclosure
          testId={testId ? `${testId}-data` : undefined}
          className="mt-2"
          summary={t("chart.showData")}
        >
          <DataTable
            caption={`${title} — ${t("chart.dataTable")}`}
            columns={table.columns}
            rows={shown}
            getKey={table.getKey}
            dense
            testId={testId ? `${testId}-table` : undefined}
          />
          {table.rows.length > cap && (
            <p className="mt-2 mb-0 text-xs text-muted">
              {t("chart.truncated", { n: cap, total: table.rows.length })}
            </p>
          )}
        </Disclosure>
      )}
    </Card>
  );
}
