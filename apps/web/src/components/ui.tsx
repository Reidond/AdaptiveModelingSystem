import type { ReactNode } from "react";
import { useI18n } from "../i18n/index.tsx";

export function PageHeading({ title, lead }: { title: string; lead?: string }) {
  return (
    <div className="mb-6 max-w-3xl">
      <h1 className="m-0 text-2xl font-semibold tracking-tight sm:text-3xl">{title}</h1>
      {lead && <p className="mt-2 text-[15px] leading-relaxed text-muted">{lead}</p>}
    </div>
  );
}

export function Card({
  title,
  children,
  className = "",
}: {
  title: string;
  children: ReactNode;
  className?: string;
}) {
  return (
    <section className={`rounded-xl border border-line bg-surface p-5 ${className}`}>
      <h2 className="m-0 mb-3 text-base font-semibold">{title}</h2>
      {children}
    </section>
  );
}

/** Label/value rows; values default to “—” until live data exists. */
export function Fields({ rows }: { rows: { label: string; value?: ReactNode }[] }) {
  const { t } = useI18n();
  return (
    <dl className="m-0 grid grid-cols-[minmax(0,1fr)_auto] gap-x-4 gap-y-2 text-sm">
      {rows.map((r) => (
        <div key={r.label} className="contents">
          <dt className="text-muted">{r.label}</dt>
          <dd className="m-0 text-right font-mono text-fg">{r.value ?? t("common.none")}</dd>
        </div>
      ))}
    </dl>
  );
}

export function PlaceholderBadge({ milestone }: { milestone: string }) {
  const { t } = useI18n();
  return (
    <p className="m-0 mb-4 flex flex-wrap items-center gap-2 text-xs">
      <span className="rounded-full bg-accent-soft px-2.5 py-1 font-semibold text-accent">
        {t("placeholder.badge")}
      </span>
      <span className="text-muted">{t("placeholder.planned", { milestone })}</span>
    </p>
  );
}
