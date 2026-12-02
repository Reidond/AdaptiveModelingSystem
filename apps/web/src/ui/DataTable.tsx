import type { ReactNode } from "react";
import { cn } from "./cn.ts";

export interface Column<Row> {
  key: string;
  header: ReactNode;
  /** Cell content; defaults to `row[key]`. */
  cell?: (row: Row, index: number) => ReactNode;
  align?: "left" | "right" | "center";
  /** Extra classes of header and cells. */
  className?: string;
  /** Marks reference columns (thesis values) so they read differently from computed ones. */
  reference?: boolean;
  /** Accessible name of the column when `header` is not text. */
  label?: string;
}

/**
 * A plain, accessible data table: caption, sticky header, tabular figures. The scroll container is
 * keyboard-focusable (WCAG 2.1.1) so wide tables can be scrolled without a pointer.
 */
export function DataTable<Row>({
  caption,
  columns,
  rows,
  getKey,
  className,
  testId,
  rowTestId,
  empty,
  dense,
  hideCaption = true,
  rowClassName,
}: {
  caption: string;
  columns: Column<Row>[];
  rows: readonly Row[];
  getKey: (row: Row, index: number) => string | number;
  className?: string;
  testId?: string;
  rowTestId?: string;
  empty?: ReactNode;
  dense?: boolean;
  hideCaption?: boolean;
  rowClassName?: (row: Row, index: number) => string | undefined;
}) {
  const align = (a: Column<Row>["align"]) =>
    a === "right" ? "text-right" : a === "center" ? "text-center" : "text-left";
  const pad = dense ? "px-2.5 py-1.5" : "px-3 py-2";
  return (
    <section
      // biome-ignore lint/a11y/noNoninteractiveTabindex: a scrollable region must be keyboard-focusable (WCAG 2.1.1)
      tabIndex={0}
      aria-label={caption}
      className={cn(
        // `relative`: absolutely positioned content inside cells (sr-only text) must not escape the scroller.
        "relative max-w-full overflow-x-auto rounded-lg border border-line [scrollbar-width:thin]",
        className,
      )}
    >
      <table data-testid={testId} className="tnum w-full border-collapse text-sm">
        <caption className={hideCaption ? "sr-only" : "px-3 py-2 text-left text-sm font-medium"}>
          {caption}
        </caption>
        <thead className="bg-sunken text-xs text-muted">
          <tr>
            {columns.map((c) => (
              <th
                key={c.key}
                scope="col"
                className={cn(
                  pad,
                  "whitespace-nowrap font-medium",
                  align(c.align),
                  c.reference && "italic",
                  c.className,
                )}
              >
                {c.header}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {rows.map((row, i) => (
            <tr
              key={getKey(row, i)}
              data-testid={rowTestId}
              className={cn("border-t border-line", rowClassName?.(row, i))}
            >
              {columns.map((c) => (
                <td
                  key={c.key}
                  className={cn(
                    pad,
                    "align-top",
                    align(c.align),
                    c.reference && "text-muted italic",
                    c.className,
                  )}
                >
                  {c.cell ? c.cell(row, i) : String((row as Record<string, unknown>)[c.key] ?? "—")}
                </td>
              ))}
            </tr>
          ))}
          {rows.length === 0 && (
            <tr>
              <td colSpan={columns.length} className={cn(pad, "text-center text-muted")}>
                {empty ?? "—"}
              </td>
            </tr>
          )}
        </tbody>
      </table>
    </section>
  );
}
