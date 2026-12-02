import type { KnowledgeRecord } from "@ams/core";
import { useMutation, useQuery } from "@tanstack/react-query";
import { useState } from "react";
import { useParams } from "react-router";
import type { KbRecordResponse } from "../../../shared/api.ts";
import { type DictKey, uk as dictUk } from "../../i18n/dict.ts";
import { useI18n } from "../../i18n/index.tsx";
import { ApiError, api } from "../../lib/api.ts";
import { Badge, TierBadge } from "../../ui/Badge.tsx";
import { Button, ButtonLink } from "../../ui/Button.tsx";
import { type Column, DataTable } from "../../ui/DataTable.tsx";
import { Segmented } from "../../ui/Inputs.tsx";
import { ComplexityGauge, UtilBar } from "../../ui/Meter.tsx";
import { Card, Fields, PageHeading, Stat } from "../../ui/Page.tsx";
import { EmptyState, ErrorState, Skeleton } from "../../ui/States.tsx";
import { useTitle } from "../useTitle.ts";
import { FeaturesLine } from "./DraftNeighbours.tsx";
import {
  AdmissibleBadge,
  C1,
  C2,
  ModelsProvenance,
  NeighboursError,
  NeighboursTable,
  Provenance,
  TimeNote,
  tierOf,
  useKbFormat,
} from "./shared.tsx";

const VECTOR_LABELS: DictKey[] = [
  "kb.vec.N",
  "kb.vec.G",
  "kb.vec.H",
  "kb.vec.nu",
  "kb.vec.R",
  "kb.vec.coupling",
  "kb.vec.dimension",
  "kb.vec.multiphysics",
];

/** Label of a resource id (`edge-cpu` …) from the shell dictionary, else the id itself. */
function useResourceLabel(): (id: string) => string {
  const { t } = useI18n();
  return (id) => {
    const key = `res.${id.split("#")[0]}`;
    return key in dictUk ? t(key as DictKey) : id;
  };
}

function XCard({
  record,
  vector,
  className,
}: {
  record: KnowledgeRecord;
  vector: number[];
  className?: string;
}) {
  const { t, fmt } = useI18n();
  const x = record.features;
  const none = t("common.none");
  return (
    <Card title={t("kb.record.x")} testId="record-x" {...(className ? { className } : {})}>
      <Fields
        rows={[
          { label: t("kb.f.N"), value: fmt.int(x.N) },
          { label: t("kb.f.G"), value: fmt.sig(x.G, 3) },
          { label: t("kb.f.H"), value: fmt.sig(x.H, 3) },
          { label: t("kb.f.nu"), value: fmt.sig(x.nu, 3) },
          { label: t("kb.f.R"), value: fmt.sig(x.R, 3) },
          {
            label: t("kb.f.coupling"),
            value: x.coupling === undefined ? none : fmt.sig(x.coupling, 3),
          },
          { label: t("kb.f.dimension"), value: x.dimension ?? none },
          {
            label: t("kb.f.multiphysics"),
            value:
              x.multiphysics === undefined ? none : t(x.multiphysics ? "common.yes" : "common.no"),
          },
          {
            label: t("kb.f.accuracyTarget"),
            value: x.accuracyTarget === undefined ? none : fmt.sci(x.accuracyTarget, 2),
          },
          {
            label: t("kb.f.timeBudget"),
            value:
              x.timeBudgetMs === undefined
                ? none
                : fmt.ms(x.timeBudgetMs, { ms: t("kb.unit.ms"), s: t("kb.unit.s") }),
          },
        ]}
      />
      <h3 className="mt-5 mb-2 text-sm font-semibold">{t("kb.record.vector")}</h3>
      <dl
        data-testid="record-vector"
        className="m-0 grid grid-cols-[minmax(0,1fr)_minmax(0,5rem)_3.25rem] items-center gap-x-3 gap-y-2 text-sm"
      >
        {VECTOR_LABELS.map((key, i) => {
          const v = vector[i];
          return (
            <div key={key} className="contents">
              <dt className="truncate text-muted">{t(key)}</dt>
              <dd aria-hidden="true" className="m-0 h-1.5 overflow-hidden rounded-full bg-sunken">
                <div
                  className="h-full rounded-full bg-accent"
                  style={{ width: `${Math.max(0, Math.min(1, v ?? 0)) * 100}%` }}
                />
              </dd>
              <dd className="tnum m-0 text-right font-medium">{fmt.fixed(v, 3)}</dd>
            </div>
          );
        })}
      </dl>
    </Card>
  );
}

function ComplexityCard({ record }: { record: KnowledgeRecord }) {
  const { t, fmt } = useI18n();
  const tier = tierOf(record);
  return (
    <Card title={t("kb.record.c")} testId="record-c">
      <div className="mb-4 flex flex-wrap items-baseline gap-x-3 gap-y-1">
        <span className="tnum text-3xl font-semibold leading-none" data-testid="record-complexity">
          {fmt.fixed(record.complexity, 3)}
        </span>
        <TierBadge tier={tier} />
      </div>
      <ComplexityGauge value={record.complexity} c1={C1} c2={C2} testId="record-gauge" />
      <p className="mt-4 mb-0 text-sm text-muted">{t(`tier.${tier}.desc`)}</p>
      <p className="mt-2 mb-0 text-xs text-muted">
        {t("kb.record.thresholds", { c1: fmt.fixed(C1, 2), c2: fmt.fixed(C2, 2) })}
      </p>
    </Card>
  );
}

function StrategyCard({ record }: { record: KnowledgeRecord }) {
  const { t, fmt } = useI18n();
  const resLabel = useResourceLabel();
  const s = record.strategy;
  const p = s.params;
  const opt = (v: number | undefined, digits = 3) =>
    v === undefined ? undefined : fmt.sig(v, digits);
  const rows: { label: string; value?: string | number }[] = [
    { label: t("kb.col.method"), value: s.method },
    { label: t("kb.record.level"), value: t(`level.${s.level}`) },
    { label: t("kb.record.source"), value: t(`kb.source.${s.source}`) },
    { label: "h", value: opt(p.h) },
    { label: "τ", value: opt(p.tau) },
    { label: "ε", value: opt(p.epsilon) },
    { label: "r", value: opt(p.r) },
    ...(p.hMin === undefined ? [] : [{ label: "h_min", value: opt(p.hMin) }]),
    ...(p.hMax === undefined ? [] : [{ label: "h_max", value: opt(p.hMax) }]),
    ...(p.scheme === undefined ? [] : [{ label: t("kb.record.scheme"), value: p.scheme }]),
    ...(p.harmonics === undefined ? [] : [{ label: t("kb.record.harmonics"), value: p.harmonics }]),
  ];
  return (
    <Card title={t("kb.record.s")} testId="record-s">
      <Fields rows={rows} />
      <h3 className="mt-5 mb-2 text-sm font-semibold">{t("kb.record.resources")}</h3>
      <ul className="m-0 flex list-none flex-wrap gap-2 p-0" data-testid="record-resources">
        {s.resources.map((r) => (
          <li
            key={r.id}
            className="flex items-center gap-1.5 rounded-lg bg-sunken px-2.5 py-1 text-sm"
          >
            <span>{resLabel(r.id)}</span>
            <span className="tnum text-muted">× {r.capacity}</span>
            {r.simulated && <Badge tone="warn">{t("common.simulated")}</Badge>}
            {!r.available && <Badge>{t("common.na")}</Badge>}
          </li>
        ))}
      </ul>
    </Card>
  );
}

function ResultCard({ record }: { record: KnowledgeRecord }) {
  const { t, fmt } = useI18n();
  const entries = Object.entries(record.result.scalars).sort(([a], [b]) => a.localeCompare(b));
  const columns: Column<[string, number]>[] = [
    {
      key: "name",
      header: t("kb.record.scalar"),
      cell: ([k]) => <code className="font-mono text-xs">{k}</code>,
    },
    { key: "value", header: t("kb.record.value"), align: "right", cell: ([, v]) => fmt.sig(v, 4) },
  ];
  return (
    <Card title={t("kb.record.z")} testId="record-z">
      <div className="mb-3 flex flex-wrap items-center gap-2 text-sm">
        <span className="text-muted">{t("kb.record.numbers")}:</span>
        <Provenance record={record} />
      </div>
      <DataTable
        caption={t("kb.record.scalars")}
        columns={columns}
        rows={entries}
        getKey={([k]) => k}
        dense
        testId="record-scalars"
        empty={t("kb.record.noScalars")}
      />
      {record.result.blobKey && (
        <p className="mt-3 mb-0 text-xs text-muted">
          {t("kb.record.blob")}:{" "}
          <code className="font-mono [overflow-wrap:anywhere]">{record.result.blobKey}</code>
        </p>
      )}
    </Card>
  );
}

function EfficiencyCard({ record }: { record: KnowledgeRecord }) {
  const { t, fmt } = useI18n();
  const f = useKbFormat();
  const resLabel = useResourceLabel();
  const e = record.efficiency;
  const util = Object.entries(e.utilization);
  const flag = (ok: boolean, label: string) => (
    <Badge tone={ok ? "ok" : "bad"}>
      {label}: {t(ok ? "common.yes" : "common.no")}
    </Badge>
  );
  return (
    <Card title={t("kb.record.e")} testId="record-e">
      <div className="grid gap-3 sm:grid-cols-3">
        <Stat label={t("kb.col.time")} value={f.time(e.timeMs)} />
        <Stat
          label={t("kb.record.memory")}
          value={`${fmt.sig(e.memoryMB, 3)} ${t("kb.unit.mb")}`}
        />
        <Stat
          label={t("kb.col.error")}
          value={f.error(e.error)}
          tone={e.criteria.error ? "ok" : "bad"}
        />
      </div>
      <TimeNote className="mt-3" />
      <div className="mt-4 flex flex-wrap gap-2" data-testid="record-criteria">
        {flag(e.converged, t("kb.record.converged"))}
        {flag(e.criteria.error, t("kb.record.criteria.error"))}
        {flag(e.criteria.time, t("kb.record.criteria.time"))}
        {flag(e.criteria.memory, t("kb.record.criteria.memory"))}
        <span className="inline-flex items-center gap-1.5 text-sm text-muted">
          {t("kb.col.admissible")}: <AdmissibleBadge ok={e.admissible} />
        </span>
      </div>
      <h3 className="mt-5 mb-2 text-sm font-semibold">{t("kb.record.utilization")}</h3>
      {util.length === 0 ? (
        <p className="m-0 text-sm text-muted">{t("common.none")}</p>
      ) : (
        <div className="grid gap-3 sm:grid-cols-2" data-testid="record-utilization">
          {util.map(([id, v]) => (
            <UtilBar key={id} label={resLabel(id)} value={v * 100} />
          ))}
        </div>
      )}
    </Card>
  );
}

function ModelsCard({ record }: { record: KnowledgeRecord }) {
  const { t } = useI18n();
  return (
    <Card title={t("kb.record.models")} testId="record-models">
      <ModelsProvenance models={record.result.models} />
      <p className="mt-3 mb-0 text-xs text-muted">{t("kb.record.modelsNote")}</p>
    </Card>
  );
}

function SimilarCard({ record }: { record: KnowledgeRecord }) {
  const { t } = useI18n();
  const [k, setK] = useState<"3" | "5" | "10">("5");
  const search = useMutation({
    mutationFn: () =>
      api.kbNeighbours({ features: record.features, problem: record.problem, k: Number(k) }),
  });
  const result = search.data;
  return (
    <Card
      title={t("kb.record.similar")}
      subtitle={t("kb.record.similarLead", { problem: record.problem })}
      testId="record-similar"
    >
      <div className="flex flex-wrap items-end gap-x-4 gap-y-3">
        <Segmented<"3" | "5" | "10">
          label={t("kb.similar.k")}
          testId="record-k"
          value={k}
          onValueChange={(v) => {
            setK(v);
            search.reset();
          }}
          options={[
            { value: "3", label: "3" },
            { value: "5", label: "5" },
            { value: "10", label: "10" },
          ]}
        />
        <Button
          variant="primary"
          data-testid="record-search"
          disabled={search.isPending}
          onClick={() => search.mutate()}
        >
          {t("kb.record.similarRun")}
        </Button>
      </div>
      <div className="mt-4 min-h-12" aria-live="polite">
        {search.isPending && <Skeleton className="h-24 w-full" />}
        {search.isError && <NeighboursError error={search.error} />}
        {result && (
          <div className="flex flex-col gap-3" data-testid="record-result">
            <p className="m-0 text-sm font-medium">
              {t("kb.similar.count", { count: result.count })}
            </p>
            <FeaturesLine x={result.query.features} />
            <NeighboursTable
              neighbours={result.neighbours}
              highlightId={record.id}
              testId="record-neighbours"
            />
            <p className="m-0 text-xs text-muted" data-testid="record-metric">
              <span className="font-medium">{t("kb.similar.metric")}:</span> {result.metric}
            </p>
          </div>
        )}
      </div>
    </Card>
  );
}

function RecordSkeleton() {
  const { t } = useI18n();
  return (
    <div role="status" aria-label={t("common.loading")} className="space-y-4">
      <div className="grid gap-4 lg:grid-cols-2">
        <Skeleton className="h-96" />
        <Skeleton className="h-96" />
        <Skeleton className="h-80" />
        <Skeleton className="h-80" />
      </div>
    </div>
  );
}

function RecordBody({ data }: { data: KbRecordResponse }) {
  const { record, vector } = data;
  return (
    <div className="space-y-4">
      {/* Reading order X → C(X) → S → Z → E on a phone; two columns (X beside C(X) + S) on a desktop. */}
      <div className="grid gap-4 lg:grid-cols-2">
        <XCard record={record} vector={vector} className="lg:row-span-2" />
        <ComplexityCard record={record} />
        <StrategyCard record={record} />
        <ResultCard record={record} />
        <EfficiencyCard record={record} />
      </div>
      <ModelsCard record={record} />
      <SimilarCard record={record} />
    </div>
  );
}

/** `/knowledge-base/:id` — one record K = (X, S, Z, E) with its provenance and nearest neighbours. */
export function KbRecordPage() {
  const { t, fmt } = useI18n();
  const { id = "" } = useParams();
  useTitle(`${t("nav.knowledgeBase")} ${id}`);

  const q = useQuery({
    queryKey: ["kb", "record", id],
    queryFn: () => api.kbRecord(id),
    // A stored record never changes (`kb-<runId>` is written once, when its run finishes).
    staleTime: Number.POSITIVE_INFINITY,
    retry: (count, error) => !(error instanceof ApiError && error.status === 404) && count < 1,
  });

  const back = (
    <ButtonLink to="/knowledge-base" data-testid="record-back">
      {t("kb.record.back")}
    </ButtonLink>
  );

  if (q.error instanceof ApiError && q.error.status === 404) {
    return (
      <>
        <PageHeading title={t("kb.record.notFound.title")} />
        <EmptyState title={id} action={back}>
          {t("kb.record.notFound.body")}
        </EmptyState>
      </>
    );
  }

  const data = q.data;
  return (
    <>
      <PageHeading
        title={t("kb.record.title")}
        lead={
          <span className="tnum">
            <code className="break-all font-mono text-sm" data-testid="record-id">
              {id}
            </code>
            {data && ` · ${fmt.date(data.record.createdAt)}`}
          </span>
        }
        actions={
          <>
            {data?.runId && (
              <ButtonLink to={`/runs/${data.runId}`} data-testid="record-run">
                {t("kb.record.run")}
              </ButtonLink>
            )}
            {back}
          </>
        }
      />
      {q.isPending ? (
        <RecordSkeleton />
      ) : q.isError ? (
        <ErrorState error={q.error} onRetry={() => void q.refetch()} />
      ) : (
        data && <RecordBody data={data} />
      )}
    </>
  );
}
