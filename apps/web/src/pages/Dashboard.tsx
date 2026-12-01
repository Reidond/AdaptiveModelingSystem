import { useQuery } from "@tanstack/react-query";
import { Card, Fields, PageHeading } from "../components/ui.tsx";
import { useI18n } from "../i18n/index.tsx";
import { api } from "../lib/api.ts";
import { useTitle } from "./useTitle.ts";

export function Dashboard() {
  const { t, lang } = useI18n();
  useTitle(t("nav.dashboard"));
  const problems = useQuery({ queryKey: ["problems"], queryFn: api.problems });

  return (
    <>
      <PageHeading title={t("dashboard.title")} lead={t("dashboard.lead")} />

      <div className="grid gap-4 md:grid-cols-3">
        <Card title={t("dashboard.cardTask")}>
          <Fields
            rows={[
              { label: t("dashboard.f.type") },
              { label: t("dashboard.f.dimension") },
              { label: t("dashboard.f.mesh") },
              { label: t("dashboard.f.nonlinearity") },
              { label: t("dashboard.f.coupling") },
              { label: t("dashboard.f.heterogeneity") },
              { label: t("dashboard.f.complexity") },
            ]}
          />
        </Card>
        <Card title={t("dashboard.cardStrategy")}>
          <Fields
            rows={[
              { label: t("dashboard.f.method") },
              { label: t("dashboard.f.step") },
              { label: t("dashboard.f.tau") },
              { label: t("dashboard.f.epsilon") },
              { label: t("dashboard.f.level") },
              { label: t("dashboard.f.subtasks") },
              { label: t("dashboard.f.resources") },
            ]}
          />
        </Card>
        <Card title={t("dashboard.cardResults")}>
          <Fields
            rows={[
              { label: t("dashboard.f.error") },
              { label: t("dashboard.f.time") },
              { label: t("dashboard.f.convergence") },
              { label: t("dashboard.f.cpu") },
              { label: t("dashboard.f.gpu") },
              { label: t("dashboard.f.memory") },
              { label: t("dashboard.f.status") },
            ]}
          />
        </Card>
      </div>

      <Card title={t("dashboard.chart")} className="mt-4">
        <div className="grid min-h-40 place-items-center rounded-lg border border-dashed border-line bg-sunken p-6 text-center text-sm text-muted">
          {t("dashboard.chartEmpty")}
        </div>
      </Card>

      <section aria-labelledby="catalog-heading" className="mt-8">
        <h2 id="catalog-heading" className="m-0 text-lg font-semibold">
          {t("dashboard.catalog")}
        </h2>
        <p className="mb-4 mt-1 text-sm text-muted">{t("dashboard.catalogLead")}</p>
        {problems.isPending && <p className="text-sm text-muted">{t("common.loading")}</p>}
        {problems.isError && (
          <p role="alert" className="text-sm text-bad">
            {t("newTask.loadError")}
          </p>
        )}
        {problems.data && (
          <ul
            data-testid="problem-catalog"
            className="m-0 grid list-none gap-3 p-0 sm:grid-cols-2 lg:grid-cols-3"
          >
            {problems.data.map((p) => (
              <li
                key={p.id}
                className="rounded-xl border border-line bg-surface p-4"
                data-testid={`problem-${p.id}`}
              >
                <div className="flex items-baseline gap-2">
                  <span className="font-mono text-sm font-semibold text-accent">{p.id}</span>
                  <h3 className="m-0 text-[15px] font-semibold leading-snug">{p.name[lang]}</h3>
                </div>
                <p className="mb-0 mt-2 text-sm leading-relaxed text-muted">
                  {p.description[lang]}
                </p>
              </li>
            ))}
          </ul>
        )}
      </section>
    </>
  );
}
