import { useQuery } from "@tanstack/react-query";
import type { ReactNode } from "react";
import { Link } from "react-router";
import type { ExperimentIndexResponse } from "../../../shared/api.ts";
import { useI18n } from "../../i18n/index.tsx";
import { api } from "../../lib/api.ts";
import { Badge, SimulatedBadge } from "../../ui/Badge.tsx";
import { PageHeading } from "../../ui/Page.tsx";
import { ErrorState, Skeleton } from "../../ui/States.tsx";
import { useTitle } from "../useTitle.ts";
import { useFormatters } from "./common.tsx";
import { EXPERIMENT_IDS, META, ML_LINKS } from "./meta.ts";

type IndexRow = ExperimentIndexResponse["experiments"][number];

/** A whole-card link (stretched link: the title is the focusable, named link). */
function CardShell({
  to,
  testId,
  id,
  title,
  badges,
  lead,
  meta,
  footer,
}: {
  to: string;
  testId: string;
  id: string;
  title: string;
  badges?: ReactNode;
  lead: string;
  meta: string;
  footer: ReactNode;
}) {
  return (
    <li
      data-testid={testId}
      data-id={id}
      className="group relative flex min-h-[13rem] flex-col rounded-[14px] border border-line bg-surface p-4 shadow-card transition-[box-shadow,border-color,transform] duration-150 ease-out-strong hover:border-line-strong hover:shadow-pop focus-within:border-accent motion-reduce:transition-none sm:p-5 dark:border-transparent"
    >
      {badges && <div className="mb-2 flex flex-wrap items-center gap-1.5">{badges}</div>}
      <h3 className="m-0 text-base font-semibold leading-snug">
        <Link
          to={to}
          className="cursor-pointer text-fg no-underline after:absolute after:inset-0 after:rounded-[14px] group-hover:text-accent"
        >
          {title}
        </Link>
      </h3>
      <p className="mt-1.5 mb-0 text-sm leading-relaxed text-muted">{lead}</p>
      <p className="mt-2 mb-0 text-xs text-muted">{meta}</p>
      <div className="mt-auto pt-3 text-xs text-muted">{footer}</div>
    </li>
  );
}

/** `/experiments` — index of the thesis experiments (chapter 4), computed live. */
export function ExperimentsIndexPage() {
  const { t, loc, fmt } = useI18n();
  const f = useFormatters();
  useTitle(t("nav.experiments"));
  const query = useQuery({
    queryKey: ["experiments-index"],
    queryFn: api.experiments,
    staleTime: 15_000,
  });
  const rows = new Map<string, IndexRow>((query.data?.experiments ?? []).map((e) => [e.id, e]));

  return (
    <>
      <PageHeading
        title={t("experiments.title")}
        lead={
          <>
            {t("experiments.lead")} {t("experiments.lead2")}
          </>
        }
      />

      <section aria-labelledby="exp-numerical" className="mb-8">
        <h2 id="exp-numerical" className="mt-0 mb-1 text-lg font-semibold">
          {t("experiments.group.numerical")}
        </h2>
        <p className="mt-0 mb-4 text-sm text-muted">{t("experiments.group.numericalLead")}</p>
        {query.isError ? (
          <ErrorState error={query.error} onRetry={() => void query.refetch()} />
        ) : (
          <ul
            data-testid="exp-cards"
            className="m-0 grid list-none gap-4 p-0 sm:grid-cols-2 xl:grid-cols-3"
          >
            {query.isPending
              ? EXPERIMENT_IDS.map((id) => (
                  <li key={id} aria-hidden="true">
                    <Skeleton className="h-[13rem] rounded-[14px]" />
                  </li>
                ))
              : EXPERIMENT_IDS.map((id) => {
                  const row = rows.get(id);
                  const meta = META[id];
                  return (
                    <CardShell
                      key={id}
                      id={id}
                      testId="exp-card"
                      to={`/experiments/${id}`}
                      title={row ? loc(row.title) : id}
                      badges={
                        <>
                          <Badge tone="accent">{t(meta.problem)}</Badge>
                          {meta.simulated && <SimulatedBadge />}
                        </>
                      }
                      lead={t(meta.desc)}
                      meta={t(meta.ref)}
                      footer={
                        row?.cached ? (
                          <span data-testid="exp-card-cache">
                            {t("experiments.index.cached", {
                              date: fmt.date(row.cachedAt),
                              time: f.ms(row.computeMs),
                            })}
                          </span>
                        ) : (
                          <span data-testid="exp-card-cache">
                            {t("experiments.index.notComputed")}
                          </span>
                        )
                      }
                    />
                  );
                })}
          </ul>
        )}
      </section>

      <section aria-labelledby="exp-ml">
        <h2 id="exp-ml" className="mt-0 mb-1 text-lg font-semibold">
          {t("experiments.group.ml")}
        </h2>
        <p className="mt-0 mb-4 text-sm text-muted">{t("experiments.group.mlLead")}</p>
        <ul
          data-testid="exp-ml-cards"
          className="m-0 grid list-none gap-4 p-0 sm:grid-cols-2 xl:grid-cols-3"
        >
          {ML_LINKS.map((l) => (
            <CardShell
              key={l.id}
              id={l.id}
              testId="exp-ml-card"
              to={l.to}
              title={t(l.title)}
              badges={<Badge tone="intelligent">{t("experiments.ml.badge")}</Badge>}
              lead={t(l.desc)}
              meta={t(l.ref)}
              footer={t("experiments.ml.footer")}
            />
          ))}
        </ul>
      </section>
    </>
  );
}
