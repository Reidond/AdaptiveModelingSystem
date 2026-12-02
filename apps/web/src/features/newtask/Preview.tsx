import type { UseQueryResult } from "@tanstack/react-query";
import type { AnalyzeResponse, CandidateView, DecideResponse } from "../../../shared/api.ts";
import { useI18n } from "../../i18n/index.tsx";
import { ApiError } from "../../lib/api.ts";
import { Badge, SimulatedBadge, TierBadge } from "../../ui/Badge.tsx";
import { type Column, DataTable } from "../../ui/DataTable.tsx";
import { Disclosure } from "../../ui/Disclosure.tsx";
import { ComplexityGauge } from "../../ui/Meter.tsx";
import { InfoTip } from "../../ui/Overlays.tsx";
import { Card, Fields } from "../../ui/Page.tsx";
import { Skeleton } from "../../ui/States.tsx";
import { levelName, resourceName, resourcesLabel } from "../run/names.ts";

/** Validation / limit problems of a failed preview as a list. */
export function PreviewProblems({ error }: { error: unknown }) {
  const { t } = useI18n();
  if (!(error instanceof ApiError)) return null;
  if (error.status === 429) {
    return (
      <p
        role="alert"
        className="m-0 rounded-lg bg-warn-soft p-3 text-sm text-warn"
        data-testid="preview-limited"
      >
        {t("newTask.preview.rateLimited")}
      </p>
    );
  }
  return (
    <div
      role="alert"
      className="rounded-lg border border-bad/30 bg-bad-soft p-3 text-sm"
      data-testid="preview-error"
    >
      <p className="m-0 font-semibold text-bad">
        {error.code === "limit_exceeded"
          ? t("newTask.preview.limit")
          : t("newTask.preview.invalid")}
      </p>
      {error.issues.length > 0 ? (
        <ul className="mt-1.5 mb-0 list-disc space-y-0.5 pl-5 text-muted">
          {error.issues.map((i) => (
            <li key={`${i.path}:${i.message}`}>
              <span className="font-mono text-xs">{i.path || "—"}</span>: {i.message}
            </li>
          ))}
        </ul>
      ) : (
        <p className="mt-1 mb-0 text-muted">{error.message}</p>
      )}
    </div>
  );
}

const FEATURES = ["N", "G", "H", "nu", "R"] as const;

function featureRows(a: AnalyzeResponse) {
  const f = a.features as unknown as Record<string, number | boolean | undefined>;
  const rows = FEATURES.map((k) => ({
    key: k,
    value: f[k] as number | undefined,
    normalized: a.complexity.normalized[k],
    contribution: a.complexity.contributions[k],
  }));
  const extras = (["coupling", "dimension"] as const)
    .filter((k) => f[k] !== undefined)
    .map((k) => ({
      key: k,
      value: f[k] as number,
      normalized: undefined,
      contribution: undefined,
    }));
  return [...rows, ...extras];
}

export function Preview({
  analyze,
  decide,
}: {
  analyze: UseQueryResult<AnalyzeResponse>;
  decide: UseQueryResult<DecideResponse>;
}) {
  const { t, fmt, tx } = useI18n();
  const a = analyze.data;
  const d = decide.data;

  if (analyze.isError && !a) {
    return (
      <div className="grid gap-3" data-testid="preview">
        <PreviewProblems error={analyze.error} />
      </div>
    );
  }
  if (!a) {
    return (
      <div className="grid gap-4" data-testid="preview" aria-busy="true">
        <Skeleton className="h-60" />
        <Skeleton className="h-72" />
      </div>
    );
  }

  const sel = d?.selected ?? null;
  const featureCols: Column<ReturnType<typeof featureRows>[number]>[] = [
    {
      key: "name",
      header: t("newTask.feat.name"),
      cell: (r) => (
        <span title={tx(`newTask.feat.${r.key}.hint`, "")}>
          {tx(`newTask.feat.${r.key}`, r.key)}
        </span>
      ),
    },
    {
      key: "value",
      header: t("newTask.feat.value"),
      align: "right",
      cell: (r) => fmt.sig(r.value, 4),
    },
    {
      key: "norm",
      header: t("newTask.feat.normalized"),
      align: "right",
      cell: (r) => (r.normalized === undefined ? t("common.none") : fmt.fixed(r.normalized, 3)),
    },
    {
      key: "contrib",
      header: t("newTask.feat.contribution"),
      align: "right",
      cell: (r) => (r.contribution === undefined ? t("common.none") : fmt.fixed(r.contribution, 3)),
    },
  ];
  const candCols: Column<CandidateView>[] = [
    {
      key: "rank",
      header: "Q",
      align: "right",
      cell: (c) => (
        <span className={c.selected ? "font-semibold text-accent" : ""}>{fmt.fixed(c.Q, 3)}</span>
      ),
    },
    {
      key: "method",
      header: t("common.method"),
      cell: (c) => (
        <span className="font-mono">
          {c.method}
          {c.selected && (
            <Badge tone="accent" className="ml-2">
              S*
            </Badge>
          )}
        </span>
      ),
    },
    {
      key: "h",
      header: "h",
      align: "right",
      cell: (c) => (c.h === null ? t("common.none") : fmt.sig(c.h, 3)),
    },
    { key: "level", header: t("run.col.level"), cell: (c) => c.level },
    {
      key: "res",
      header: t("run.col.resources"),
      cell: (c) => (
        <span className="whitespace-nowrap">
          {resourcesLabel(
            t,
            c.resources.filter((r) => r.available),
          )}
        </span>
      ),
    },
    { key: "sub", header: t("run.col.subtasks"), align: "right", cell: (c) => fmt.int(c.subtasks) },
    {
      key: "err",
      header: t("newTask.cand.forecastError"),
      align: "right",
      cell: (c) => fmt.sci(c.forecast.error, 2),
    },
    {
      key: "time",
      header: t("newTask.cand.forecastTime"),
      align: "right",
      cell: (c) => fmt.ms(c.forecast.timeMs, { ms: t("unit.ms"), s: t("unit.s") }),
    },
    {
      key: "adm",
      header: t("newTask.cand.admissible"),
      cell: (c) => (
        <Badge tone={c.admissible ? "ok" : "bad"}>
          <span aria-hidden="true">{c.admissible ? "✓" : "✗"}</span>
          <span className="sr-only">{c.admissible ? t("common.yes") : t("common.no")}</span>
        </Badge>
      ),
    },
    {
      key: "why",
      header: t("newTask.cand.rejections"),
      cell: (c) =>
        c.rejections.length ? (
          <span className="block max-w-72 text-xs leading-snug text-muted">
            {c.rejections.join("; ")}
          </span>
        ) : (
          t("common.none")
        ),
    },
  ];

  return (
    <div
      className="grid gap-4"
      data-testid="preview"
      aria-busy={analyze.isFetching || decide.isFetching}
    >
      <Card
        title={t("newTask.preview.complexity")}
        subtitle={t("newTask.preview.live")}
        testId="preview-complexity"
        headingLevel={3}
      >
        <div className="flex flex-wrap items-center gap-x-4 gap-y-2">
          <span className="tnum text-3xl font-semibold" data-testid="preview-c">
            {fmt.fixed(a.complexity.value, 3)}
          </span>
          <TierBadge tier={a.tier} />
          <InfoTip text={a.complexity.formula} label={t("newTask.preview.formula")} />
        </div>
        <p className="mt-2 mb-3 text-sm text-muted">{t(`tier.${a.tier}.desc`)}</p>
        <ComplexityGauge
          value={a.complexity.value}
          c1={a.thresholds.C1}
          c2={a.thresholds.C2}
          testId="preview-gauge"
        />
        <div className="mt-4">
          <DataTable
            caption={t("newTask.preview.features")}
            columns={featureCols}
            rows={featureRows(a)}
            getKey={(r) => r.key}
            dense
            testId="preview-features"
          />
        </div>
      </Card>

      <Card title={t("newTask.preview.strategy")} testId="preview-strategy" headingLevel={3}>
        {!a.executable ? (
          <p className="m-0 text-sm text-warn" role="status" data-testid="preview-not-executable">
            {t("newTask.preview.notExecutable")}
          </p>
        ) : sel ? (
          <>
            <Fields
              rows={[
                {
                  label: t("dashboard.f.method"),
                  value: (
                    <span className="font-mono" data-testid="preview-method">
                      {sel.method}
                    </span>
                  ),
                },
                {
                  label: t("dashboard.f.step"),
                  value: sel.h === null ? t("common.none") : fmt.sig(sel.h, 4),
                },
                {
                  label: t("dashboard.f.tau"),
                  value: sel.tau === null ? t("common.none") : fmt.sci(sel.tau, 2),
                },
                { label: t("dashboard.f.level"), value: levelName(t, sel.level) },
                { label: t("dashboard.f.subtasks"), value: fmt.int(sel.subtasks) },
                {
                  label: t("dashboard.f.resources"),
                  value: resourcesLabel(
                    t,
                    sel.resources.filter((r) => r.available),
                  ),
                },
                {
                  label: t("dashboard.f.source"),
                  value: <Badge tone="neutral">{sel.source}</Badge>,
                },
                { label: t("newTask.cand.score"), value: fmt.fixed(sel.Q, 4) },
                { label: t("newTask.cand.forecastError"), value: fmt.sci(sel.forecast.error, 2) },
                {
                  label: t("newTask.cand.forecastTime"),
                  value: fmt.ms(sel.forecast.timeMs, { ms: t("unit.ms"), s: t("unit.s") }),
                },
              ]}
            />
            {d?.relaxed && (
              <p className="mt-3 mb-0 text-xs text-warn">{t("newTask.preview.relaxed")}</p>
            )}
            {d?.decision?.rationale && d.decision.rationale.length > 0 && (
              <Disclosure summary={t("newTask.preview.rationale")} className="mt-2">
                <ul className="m-0 list-disc space-y-1 pl-5 text-sm text-muted">
                  {d.decision.rationale.map((r) => (
                    <li key={r}>{r}</li>
                  ))}
                </ul>
              </Disclosure>
            )}
          </>
        ) : (
          <Skeleton className="h-48" />
        )}
        {a.decomposition && (
          <p className="mb-0 mt-3 text-xs text-muted" data-testid="preview-decomposition">
            {t("newTask.preview.decomposition", {
              level: a.decomposition.level,
              n: a.decomposition.subtasks,
              grid: a.decomposition.split.join("×"),
            })}
          </p>
        )}
      </Card>

      {d && d.candidates.length > 0 && (
        <Card
          title={t("newTask.preview.candidates")}
          subtitle={t("newTask.preview.candidates.sub", {
            total: d.candidatesTotal,
            ok: d.counts.admissible,
          })}
          testId="preview-candidates"
          headingLevel={3}
        >
          <Disclosure summary={t("newTask.preview.showCandidates")} testId="candidates-disclosure">
            <DataTable
              caption={t("newTask.preview.candidates")}
              columns={candCols}
              rows={d.candidates}
              getKey={(c) => c.id}
              rowTestId="candidate-row"
              testId="candidates-table"
              dense
              rowClassName={(c) => (c.selected ? "bg-accent-soft/60" : undefined)}
            />
          </Disclosure>
        </Card>
      )}

      <Card title={t("newTask.preview.resources")} testId="preview-resources" headingLevel={3}>
        <ul className="m-0 flex list-none flex-wrap gap-2 p-0">
          {a.resources.map((r) => (
            <li key={r.id}>
              <Badge tone={r.available ? "ok" : "neutral"} title={r.note}>
                {resourceName(t, r.id)} ×{r.capacity}
                {!r.available && ` — ${t("common.na")}`}
              </Badge>
            </li>
          ))}
          {a.resources.some((r) => r.simulated) && (
            <li>
              <SimulatedBadge />
            </li>
          )}
        </ul>
        <p className="mb-0 mt-3 text-xs text-muted">
          {t("newTask.preview.neighbours", { n: a.neighbours.length })}
        </p>
      </Card>
    </div>
  );
}
