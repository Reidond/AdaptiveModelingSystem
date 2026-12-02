import type { ReactNode } from "react";
import { useI18n } from "../i18n/index.tsx";
import { cn } from "./cn.ts";

export function PageHeading({
  title,
  lead,
  actions,
  eyebrow,
}: {
  title: string;
  lead?: ReactNode;
  actions?: ReactNode;
  eyebrow?: ReactNode;
}) {
  return (
    <div className="mb-6 flex flex-wrap items-end justify-between gap-x-6 gap-y-3">
      <div className="min-w-0 max-w-3xl">
        {eyebrow && <div className="mb-1 text-xs font-medium text-muted">{eyebrow}</div>}
        <h1 className="m-0 text-balance text-2xl font-semibold tracking-tight sm:text-3xl">
          {title}
        </h1>
        {lead && (
          <p className="mt-2 mb-0 text-pretty text-[15px] leading-relaxed text-muted">{lead}</p>
        )}
      </div>
      {actions && <div className="flex flex-wrap items-center gap-2">{actions}</div>}
    </div>
  );
}

/** A titled surface. The outer radius is 14px; inner sunken blocks use 8px (concentric with the 20px padding minus the gap). */
export function Card({
  title,
  subtitle,
  actions,
  children,
  className,
  headingLevel = 2,
  id,
  testId,
}: {
  title?: string;
  subtitle?: ReactNode;
  actions?: ReactNode;
  children: ReactNode;
  className?: string;
  headingLevel?: 2 | 3;
  id?: string;
  testId?: string;
}) {
  const H = headingLevel === 2 ? "h2" : "h3";
  return (
    // Not a named landmark: dozens of cards per page would flood the landmark list; the heading names it.
    <section
      id={id}
      data-testid={testId}
      className={cn("min-w-0 rounded-[14px] bg-surface p-4 shadow-card sm:p-5", className)}
    >
      {(title || actions) && (
        <header className="mb-3 flex flex-wrap items-start justify-between gap-x-4 gap-y-2">
          <div className="min-w-0">
            {title && (
              <H className="m-0 text-base font-semibold leading-snug">
                {title}
              </H>
            )}
            {subtitle && <p className="mt-0.5 mb-0 text-sm text-muted">{subtitle}</p>}
          </div>
          {actions && <div className="flex items-center gap-2">{actions}</div>}
        </header>
      )}
      {children}
    </section>
  );
}

/** Label / value rows; values default to “—” until live data exists. */
export function Fields({
  rows,
  testId,
}: {
  rows: { label: string; value?: ReactNode; hint?: string }[];
  testId?: string;
}) {
  const { t } = useI18n();
  return (
    <dl
      data-testid={testId}
      className="m-0 grid grid-cols-[minmax(5.5rem,max-content)_minmax(0,1fr)] gap-x-4 gap-y-2.5 text-sm"
    >
      {rows.map((r) => (
        <div key={r.label} className="contents">
          <dt className="text-muted">{r.label}</dt>
          <dd
            className="tnum m-0 min-w-0 text-balance break-words text-right font-medium text-fg [&>span]:justify-end"
            title={r.hint}
          >
            {r.value ?? t("common.none")}
          </dd>
        </div>
      ))}
    </dl>
  );
}

/** Visually grouped row of small facts (key figures). */
export function Stat({
  label,
  value,
  hint,
  tone,
}: {
  label: string;
  value: ReactNode;
  hint?: ReactNode;
  tone?: "ok" | "bad" | "warn";
}) {
  return (
    <div className="min-w-0 rounded-lg bg-sunken px-3 py-2.5">
      <div className="text-xs text-muted">{label}</div>
      <div
        className={cn(
          "tnum mt-0.5 truncate text-lg font-semibold leading-tight",
          tone === "ok" && "text-ok",
          tone === "bad" && "text-bad",
          tone === "warn" && "text-warn",
        )}
      >
        {value}
      </div>
      {hint && <div className="mt-0.5 text-xs text-muted">{hint}</div>}
    </div>
  );
}
