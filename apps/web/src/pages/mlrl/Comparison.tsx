import type { Localized } from "@ams/core";
import { useQuery } from "@tanstack/react-query";
import type { ModelSummary } from "../../../shared/api.ts";
import type { DictKey } from "../../i18n/dict.ts";
import { useI18n } from "../../i18n/index.tsx";
import { api } from "../../lib/api.ts";
import { Badge } from "../../ui/Badge.tsx";
import { type Column, DataTable } from "../../ui/DataTable.tsx";
import { Disclosure } from "../../ui/Disclosure.tsx";
import { Card } from "../../ui/Page.tsx";
import { EmptyState, ErrorState, Skeleton } from "../../ui/States.tsx";

type Row = Record<string, unknown>;

const num = (v: unknown): number | null => (typeof v === "number" && Number.isFinite(v) ? v : null);

const VARIANTS: Record<string, DictKey> = {
  reference: "mlrl.cmp.variant.reference",
  coarse: "mlrl.cmp.variant.coarse",
  adaptive: "mlrl.cmp.variant.adaptive",
  "adaptive-rl": "mlrl.cmp.variant.adaptiveRl",
  "uniform-equal-nodes": "mlrl.cmp.variant.equalNodes",
};

interface PolicyRow {
  key: string;
  who: string;
  model: string;
  reward: number | null;
  l2: number | null;
  cost: number | null;
  nx: number | null;
}

/** Controller rows (policy / heuristic / coarse) of the evaluation every trained PPO model carries in its metrics. */
function policyRows(
  models: readonly ModelSummary[],
  who: (k: "policy" | "heuristic" | "coarse") => string,
) {
  return models
    .filter((m) => m.kind === "rl-policy" && num(m.metrics.policyMeanReward) !== null)
    .flatMap((m): PolicyRow[] =>
      (["policy", "heuristic", "coarse"] as const).map((c) => ({
        key: `${m.id}:${c}`,
        who: who(c),
        model: c === "policy" ? `${m.name} (${m.source === "bundled" ? m.version : m.id})` : "",
        reward: num(m.metrics[`${c}MeanReward`]),
        l2: num(m.metrics[`${c}L2Percent`]),
        cost: num(m.metrics[`${c}CostRatio`]),
        nx: num(m.metrics[`${c}Nx`]),
      })),
    );
}

function PolicyEvaluation({ models }: { models: readonly ModelSummary[] }) {
  const { t, fmt } = useI18n();
  const rows = policyRows(models, (c) => t(`mlrl.who.${c}`));
  const policies = models.filter(
    (m) => m.kind === "rl-policy" && num(m.metrics.policyMeanReward) !== null,
  );
  const columns: Column<PolicyRow>[] = [
    {
      key: "who",
      header: t("mlrl.cmp.col.controller"),
      cell: (r) => (
        <>
          <span className="block font-medium">{r.who}</span>
          {r.model && (
            <span className="block max-w-[16rem] truncate text-xs text-muted" title={r.model}>
              {r.model}
            </span>
          )}
        </>
      ),
    },
    {
      key: "reward",
      header: t("mlrl.cmp.col.reward"),
      align: "right",
      cell: (r) => fmt.sig(r.reward, 4),
    },
    { key: "l2", header: t("mlrl.cmp.col.l2"), align: "right", cell: (r) => fmt.sig(r.l2, 3) },
    {
      key: "cost",
      header: t("mlrl.cmp.col.cost"),
      align: "right",
      cell: (r) => fmt.sig(r.cost, 3),
    },
    { key: "nx", header: t("mlrl.cmp.col.nx"), align: "right", cell: (r) => fmt.fixed(r.nx, 1) },
  ];
  return (
    <section aria-labelledby="cmp-policy" className="flex flex-col gap-3">
      <h3 id="cmp-policy" className="m-0 text-sm font-semibold">
        {t("mlrl.cmp.policy.title")}
      </h3>
      <p className="m-0 text-sm text-muted">{t("mlrl.cmp.policy.lead")}</p>
      {rows.length === 0 ? (
        <p className="m-0 text-sm text-muted">{t("mlrl.cmp.policy.none")}</p>
      ) : (
        <DataTable
          caption={t("mlrl.cmp.policy.title")}
          columns={columns}
          rows={rows}
          getKey={(r) => r.key}
          testId="policy-eval-table"
          dense
        />
      )}
      {policies.map((m) => {
        const p = num(m.metrics.policyMeanReward);
        const h = num(m.metrics.heuristicMeanReward);
        if (p === null || h === null) return null;
        const delta = p - h;
        return (
          <p key={m.id} className="tnum m-0 text-xs text-muted" data-testid="policy-delta">
            {t("mlrl.cmp.policy.delta", {
              name: m.name,
              delta: `${delta >= 0 ? "+" : "−"}${fmt.sig(Math.abs(delta), 3)}`,
              rel: h === 0 ? t("common.none") : fmt.pct(Math.abs(delta) / Math.abs(h), 2),
            })}
          </p>
        );
      })}
    </section>
  );
}

function LiveTable() {
  const { t, fmt, loc } = useI18n();
  const q = useQuery({
    queryKey: ["experiment", "t4.3"],
    queryFn: () => api.experiment("t4.3"),
  });
  const table = q.data?.tables[0];
  const rows = (table?.rows ?? []) as Row[];

  const variantLabel = (r: Row): string => {
    const key = VARIANTS[String(r.variant)];
    const label = key ? t(key) : String(r.method ?? r.variant);
    return r.variant === "uniform-equal-nodes" ? `${label} (${fmt.int(num(r.Nx))})` : label;
  };
  const ref = (r: Row, key: string): string => {
    const thesis = r.reportedInThesis;
    const v = thesis && typeof thesis === "object" ? (thesis as Row)[key] : undefined;
    if (typeof v === "string") return v;
    const n = num(v);
    return n === null ? t("common.none") : fmt.sig(n, 3);
  };
  const columns: Column<Row>[] = [
    {
      key: "profile",
      header: t("mlrl.cmp.col.profile"),
      cell: (r) => <span title={loc(r.kProfile as Localized)}>{String(r.profile)}</span>,
    },
    {
      key: "method",
      header: t("mlrl.cmp.col.method"),
      className: "min-w-44",
      cell: variantLabel,
    },
    {
      key: "nx",
      header: t("mlrl.cmp.col.nx"),
      align: "right",
      cell: (r) => fmt.fixed(num(r.Nx), 1),
    },
    {
      key: "dx",
      header: t("mlrl.cmp.col.dx"),
      align: "right",
      className: "whitespace-nowrap",
      cell: (r) => `${fmt.sig(num(r.dxMin), 2)} … ${fmt.sig(num(r.dxMax), 2)}`,
    },
    {
      key: "l2",
      header: t("mlrl.cmp.col.l2"),
      align: "right",
      cell: (r) => fmt.sig(num(r.l2Percent), 3),
    },
    {
      key: "max",
      header: t("mlrl.cmp.col.max"),
      align: "right",
      cell: (r) => fmt.sig(num(r.maxPercent), 3),
    },
    {
      key: "cost",
      header: t("mlrl.cmp.col.costRatio"),
      align: "right",
      cell: (r) => fmt.sig(num(r.costRatio), 3),
    },
    {
      key: "reward",
      header: t("mlrl.cmp.col.reward"),
      align: "right",
      cell: (r) => fmt.sig(num(r.meanReward), 4),
    },
    {
      key: "time",
      header: t("mlrl.cmp.col.time"),
      align: "right",
      className: "whitespace-nowrap",
      cell: (r) => {
        const s = num(r.timeS);
        return s === null
          ? t("common.none")
          : fmt.ms(s * 1000, { ms: t("mlrl.unit.ms"), s: t("mlrl.unit.s") });
      },
    },
    {
      key: "speedup",
      header: t("mlrl.cmp.col.speedup"),
      align: "right",
      cell: (r) => fmt.sig(num(r.speedup), 3),
    },
    {
      key: "thesisL2",
      header: t("mlrl.cmp.col.thesisL2"),
      align: "right",
      reference: true,
      cell: (r) => ref(r, "l2Percent"),
    },
    {
      key: "thesisSpeedup",
      header: t("mlrl.cmp.col.thesisSpeedup"),
      align: "right",
      reference: true,
      cell: (r) => ref(r, "speedup"),
    },
  ];

  return (
    <section aria-labelledby="cmp-live" className="flex flex-col gap-3">
      <h3 id="cmp-live" className="m-0 text-sm font-semibold">
        {t("mlrl.cmp.live.title")}
      </h3>
      <p className="m-0 text-sm text-muted">{t("mlrl.cmp.live.lead")}</p>
      {q.isPending ? (
        <div role="status" aria-label={t("common.loading")}>
          <Skeleton className="h-64 w-full" />
        </div>
      ) : q.isError ? (
        <ErrorState error={q.error} onRetry={() => void q.refetch()} />
      ) : rows.length === 0 ? (
        <EmptyState title={t("chart.empty")} className="py-6" />
      ) : (
        <>
          <DataTable
            caption={t("mlrl.cmp.live.title")}
            columns={columns}
            rows={rows}
            getKey={(r) => `${String(r.profile)}:${String(r.variant)}`}
            testId="t43-table"
            rowTestId="t43-row"
            dense
          />
          <p className="m-0 flex flex-wrap items-center gap-2 text-xs text-muted">
            <Badge tone="neutral">{t("common.computed")}</Badge>
            <span>{t("mlrl.cmp.live.footnote")}</span>
            <span className="italic">{t("common.reported")}</span>
          </p>
          {q.data.notes.length > 0 && (
            <Disclosure summary={t("mlrl.cmp.live.notes")} testId="t43-notes">
              <ul className="m-0 list-disc space-y-1 pl-5 text-xs text-muted">
                {q.data.notes.map((n) => (
                  <li key={n}>{n}</li>
                ))}
              </ul>
            </Disclosure>
          )}
        </>
      )}
    </section>
  );
}

/**
 * Heuristic vs RL controller for P3 (thesis table 4.3). Two views: the evaluation stored with each
 * PPO model (policy vs heuristic vs coarse, same tasks) and the live table 4.3 from
 * `/api/experiments/t4.3` (heuristic controller). The note states the documented outcome: parity.
 */
export function Comparison({ models }: { models: readonly ModelSummary[] }) {
  const { t } = useI18n();
  return (
    <div id="rl-comparison" className="scroll-mt-28">
      <Card title={t("mlrl.cmp.title")} subtitle={t("mlrl.cmp.subtitle")} testId="comparison-card">
        <div
          role="note"
          data-testid="parity-note"
          className="mb-5 rounded-lg border border-line bg-sunken px-4 py-3 text-sm leading-relaxed"
        >
          <p className="m-0 font-semibold">{t("mlrl.cmp.parity.title")}</p>
          <p className="mt-1 mb-0 text-muted">{t("mlrl.cmp.parity.body")}</p>
        </div>
        <div className="space-y-6">
          <PolicyEvaluation models={models} />
          <LiveTable />
        </div>
      </Card>
    </div>
  );
}
