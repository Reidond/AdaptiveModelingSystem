/** Pieces shared by the knowledge-base list and the record page. */
import type { KnowledgeRecord, StrategyTier } from "@ams/core";
import { Link } from "react-router";
import type { KbNeighboursResponse } from "../../../shared/api.ts";
import { CLOCK_FLOOR_MS } from "../../features/run/clock.ts";
import { useI18n } from "../../i18n/index.tsx";
import { ApiError } from "../../lib/api.ts";
import { Badge, SimulatedBadge, TierBadge } from "../../ui/Badge.tsx";
import { type Column, DataTable } from "../../ui/DataTable.tsx";
import { ErrorState } from "../../ui/States.tsx";

/** Default thresholds C₁ / C₂ of table 2.1 (SPEC §3.4); a KB record does not store the ones it was classified with. */
export const C1 = 0.35;
export const C2 = 0.65;

export function tierOf(r: KnowledgeRecord): StrategyTier {
  return (
    r.strategy.tier ?? (r.complexity < C1 ? "base" : r.complexity < C2 ? "adaptive" : "intelligent")
  );
}

export const recordHref = (id: string): string => `/knowledge-base/${encodeURIComponent(id)}`;

/** Locale-aware formatting used by every KB table. */
export function useKbFormat() {
  const { t, fmt } = useI18n();
  return {
    // A reading under the clock resolution is what a Worker's frozen clock reports (≈ 0): not a duration.
    time: (x: number | null | undefined) =>
      x !== null && x !== undefined && x < CLOCK_FLOOR_MS
        ? t("kb.time.untimed")
        : fmt.ms(x, { ms: t("kb.unit.ms"), s: t("kb.unit.s") }),
    error: (x: number | null | undefined) => fmt.sig(x, 3),
    complexity: (x: number | null | undefined) => fmt.fixed(x, 3),
  };
}

/** Why a time can read "n/a": edge timings are not measurable in a Worker. */
export function TimeNote({ className = "mt-2" }: { className?: string }) {
  const { t } = useI18n();
  return (
    <p className={`${className} m-0 text-xs text-muted`} data-testid="kb-time-note">
      {t("kb.timeNote")}
    </p>
  );
}

/** Link to a record: the id is long, so it is truncated visually and kept whole in the DOM. */
export function RecordLink({ id, className }: { id: string; className?: string }) {
  return (
    <Link
      to={recordHref(id)}
      title={id}
      className={`inline-block max-w-[10.5rem] truncate align-bottom font-mono text-xs font-medium text-accent underline-offset-2 hover:underline ${className ?? ""}`}
    >
      {id}
    </Link>
  );
}

/** A record id with the `simulated` badge underneath when any of its numbers is simulated (SPEC §9). */
export function RecordCell({ record }: { record: KnowledgeRecord }) {
  return (
    <div className="flex min-w-0 flex-col items-start gap-1">
      <RecordLink id={record.id} />
      {record.result.simulated && <SimulatedBadge />}
    </div>
  );
}

const ROLES = [
  ["predictor", "kb.models.predictor"],
  ["costModel", "kb.models.costModel"],
  ["controller", "kb.models.controller"],
] as const;

/** Which learned models (or heuristics) steered the run that produced a record (`result.models`). */
export function ModelsProvenance({ models }: { models: Record<string, string> | undefined }) {
  const { t } = useI18n();
  if (!models) return <span className="text-muted">{t("common.none")}</span>;
  return (
    // `kind@version` of a trained model can be one very long unbreakable word: let it wrap anywhere.
    <ul className="m-0 max-w-[18rem] list-none space-y-0.5 p-0 text-xs">
      {ROLES.map(([role, key]) => {
        const value = models[role];
        if (!value) return null;
        return (
          <li key={role} className="[overflow-wrap:anywhere]">
            <span className="text-muted">{t(key)}: </span>
            <span className="font-mono">
              {value === "heuristic" ? t("kb.models.heuristic") : value}
            </span>
          </li>
        );
      })}
    </ul>
  );
}

/** Numbers of a record come from the real solvers unless it carries the `simulated` flag (SPEC §9). */
export function Provenance({ record }: { record: KnowledgeRecord }) {
  const { t } = useI18n();
  return record.result.simulated ? (
    <SimulatedBadge />
  ) : (
    <span className="text-muted">{t("common.computed")}</span>
  );
}

export const NOWRAP = "whitespace-nowrap";

export function AdmissibleBadge({ ok }: { ok: boolean }) {
  const { t } = useI18n();
  return <Badge tone={ok ? "ok" : "bad"}>{t(ok ? "common.yes" : "common.no")}</Badge>;
}

/** Friendly title of an API failure of the neighbour search (rate limit, validation, …). */
export function NeighboursError({ error }: { error: unknown }) {
  const { t } = useI18n();
  const code = error instanceof ApiError ? error.code : undefined;
  const title =
    code === "rate_limited"
      ? t("kb.err.rateLimited")
      : code === "limit_exceeded" || code === "validation_error"
        ? t("kb.err.invalid")
        : t("kb.err.search");
  return <ErrorState compact error={error} title={title} />;
}

type Neighbour = KbNeighboursResponse["neighbours"][number];

/** kNN result: distance in the normalized feature space, the record and its strategy / outcome. */
export function NeighboursTable({
  neighbours,
  highlightId,
  testId,
}: {
  neighbours: readonly Neighbour[];
  /** Marks the record the search started from. */
  highlightId?: string;
  testId: string;
}) {
  const { t, fmt } = useI18n();
  const f = useKbFormat();
  const columns: Column<Neighbour>[] = [
    {
      key: "rank",
      header: "#",
      align: "right",
      cell: (_n, i) => i + 1,
    },
    {
      key: "distance",
      header: t("kb.nb.distance"),
      align: "right",
      cell: (n) => fmt.sig(n.distance, 3),
    },
    {
      key: "id",
      header: t("kb.col.id"),
      cell: (n) => (
        <div className="flex min-w-0 flex-col items-start gap-1">
          <RecordLink id={n.record.id} />
          <span className="inline-flex flex-wrap gap-1">
            {n.record.id === highlightId && <Badge tone="accent">{t("kb.nb.self")}</Badge>}
            {n.record.result.simulated && <SimulatedBadge />}
          </span>
        </div>
      ),
    },
    { key: "problem", header: t("kb.col.problem"), cell: (n) => n.record.problem },
    {
      key: "complexity",
      header: t("kb.col.complexity"),
      className: NOWRAP,
      cell: (n) => (
        <span className="inline-flex items-center gap-2">
          {f.complexity(n.record.complexity)}
          <TierBadge tier={tierOf(n.record)} />
        </span>
      ),
    },
    {
      key: "method",
      header: `${t("kb.col.method")} · ${t("kb.col.level")}`,
      cell: (n) => (
        <>
          <span className="block">{n.record.strategy.method}</span>
          <span className="block text-xs text-muted" title={t(`level.${n.record.strategy.level}`)}>
            {n.record.strategy.level}
          </span>
        </>
      ),
    },
    {
      key: "error",
      header: t("kb.col.error"),
      align: "right",
      className: NOWRAP,
      cell: (n) => f.error(n.record.efficiency.error),
    },
    {
      key: "time",
      header: t("kb.col.time"),
      align: "right",
      className: NOWRAP,
      cell: (n) => f.time(n.record.efficiency.timeMs),
    },
    {
      key: "admissible",
      header: t("kb.col.admissible"),
      cell: (n) => <AdmissibleBadge ok={n.record.efficiency.admissible} />,
    },
  ];
  return (
    <>
      <DataTable
        caption={t("kb.nb.caption")}
        columns={columns}
        rows={neighbours}
        getKey={(n) => n.record.id}
        testId={testId}
        rowTestId="neighbour-row"
        dense
        empty={t("kb.nb.empty")}
      />
      <TimeNote />
    </>
  );
}
