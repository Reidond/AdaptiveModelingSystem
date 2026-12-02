import type { IterationRow } from "@ams/core";
import { useQuery } from "@tanstack/react-query";
import type { RunDetail } from "../../../shared/api.ts";
import { useI18n } from "../../i18n/index.tsx";
import { api } from "../../lib/api.ts";
import { Badge, StatusBadge, TierBadge } from "../../ui/Badge.tsx";
import { ComplexityGauge, UtilBar } from "../../ui/Meter.tsx";
import { Card, Fields } from "../../ui/Page.tsx";
import { Skeleton } from "../../ui/States.tsx";
import { TimingBadge } from "../../ui/TimingBadge.tsx";
import { deriveCards } from "./derive.ts";
import { levelName, resourcesLabel } from "./names.ts";

/** Default tier thresholds C₁ / C₂ (SPEC §3.4; configurable on the server, shown here as configured defaults). */
export const THRESHOLDS = { c1: 0.35, c2: 0.65 } as const;

export function RunCardsSkeleton() {
  return (
    <div className="grid gap-4 md:grid-cols-3" aria-hidden="true">
      <Skeleton className="h-[19rem]" />
      <Skeleton className="h-[19rem]" />
      <Skeleton className="h-[19rem]" />
    </div>
  );
}

/** The three cards of the thesis dashboard (Д1): task characteristics, current strategy, modeling results. */
export function RunCards({ run, rows }: { run: RunDetail; rows: readonly IterationRow[] }) {
  const { t, fmt, loc } = useI18n();
  const problems = useQuery({
    queryKey: ["problems"],
    queryFn: api.problems,
    staleTime: 3_600_000,
  });
  const cards = deriveCards(run, rows);
  const { task, strategy, results } = cards;
  const none = t("common.none");
  const problem = problems.data?.find((p) => p.id === task.problem);
  const num = (x: number | null, d = 2) => (x === null ? none : fmt.fixed(x, d));

  return (
    <div className="grid items-stretch gap-4 md:grid-cols-3" data-testid="run-cards">
      <Card title={t("dashboard.cardTask")} testId="card-task" className="flex flex-col">
        <Fields
          rows={[
            {
              label: t("dashboard.f.type"),
              value: (
                <span>
                  <span className="font-mono text-accent">{task.problem}</span>
                  {problem && <span className="font-normal text-muted"> {loc(problem.name)}</span>}
                </span>
              ),
            },
            {
              label: t("dashboard.f.dimension"),
              value: task.dimension === null ? none : `${task.dimension}D`,
            },
            {
              label: t("dashboard.f.mesh"),
              value:
                task.meshNodes === null
                  ? none
                  : t("dashboard.nodes", { n: fmt.int(task.meshNodes) }),
            },
            { label: t("dashboard.f.nonlinearity"), value: num(task.nonlinearity) },
            { label: t("dashboard.f.coupling"), value: num(task.coupling) },
            { label: t("dashboard.f.heterogeneity"), value: num(task.heterogeneity) },
            {
              label: t("dashboard.f.complexity"),
              value: (
                <span
                  className="inline-flex items-center justify-end gap-2"
                  data-testid="complexity-value"
                >
                  {task.complexity === null ? none : fmt.fixed(task.complexity, 3)}
                  <TierBadge tier={task.tier} />
                </span>
              ),
            },
          ]}
        />
        <div className="mt-auto pt-4">
          <ComplexityGauge
            value={task.complexity}
            c1={THRESHOLDS.c1}
            c2={THRESHOLDS.c2}
            testId="complexity-gauge"
          />
        </div>
      </Card>

      <Card title={t("dashboard.cardStrategy")} testId="card-strategy">
        {strategy ? (
          <Fields
            rows={[
              {
                label: t("dashboard.f.method"),
                value: <span className="font-mono">{strategy.method}</span>,
              },
              { label: t("dashboard.f.step"), value: fmt.sig(strategy.h, 4) },
              {
                label: t("dashboard.f.tau"),
                value: strategy.tau === null ? none : fmt.sci(strategy.tau, 2),
              },
              {
                label: t("dashboard.f.epsilon"),
                value: strategy.epsilon === null ? none : fmt.sci(strategy.epsilon, 2),
              },
              {
                label: t("dashboard.f.level"),
                value: levelName(t, strategy.level),
                hint: strategy.level,
              },
              { label: t("dashboard.f.subtasks"), value: fmt.int(strategy.subtasks) },
              { label: t("dashboard.f.resources"), value: resourcesLabel(t, strategy.resources) },
              { label: t("dashboard.f.threads"), value: fmt.int(strategy.threads) },
              {
                label: t("dashboard.f.scheduler"),
                value: strategy.schedulerMode ?? none,
              },
              ...(strategy.source
                ? [
                    {
                      label: t("dashboard.f.source"),
                      value: <Badge tone="neutral">{strategy.source}</Badge>,
                    },
                  ]
                : []),
            ]}
          />
        ) : (
          <p className="m-0 text-sm text-muted">{t("dashboard.waitingStrategy")}</p>
        )}
      </Card>

      <Card title={t("dashboard.cardResults")} testId="card-results">
        <Fields
          rows={[
            { label: t("dashboard.f.error"), value: results ? fmt.sci(results.error, 3) : none },
            {
              label: t("dashboard.f.time"),
              value: !results ? (
                none
              ) : results.clock === "untimed" ? (
                <span data-testid="time-untimed">{t("dashboard.timeUntimed")}</span>
              ) : (
                <span className="inline-flex flex-wrap items-center justify-end gap-x-2 gap-y-1">
                  <span data-testid="time-value">
                    {fmt.ms(results.timeMs, { ms: t("unit.ms"), s: t("unit.s") })}
                  </span>
                  <TimingBadge source={results.clock} />
                </span>
              ),
              hint:
                results?.clock === "untimed"
                  ? t("dashboard.timeUntimedHint")
                  : t("dashboard.timeHint"),
            },
            {
              label: t("dashboard.f.work"),
              value: results ? t("dashboard.nodes", { n: fmt.int(results.workNodes) }) : none,
              hint: t("dashboard.workHint"),
            },
            {
              label: t("dashboard.f.convergence"),
              value: results ? (
                <span className="inline-flex items-center justify-end gap-2">
                  {results.errorOverEpsilon === null
                    ? none
                    : `${fmt.sig(results.errorOverEpsilon, 3)}·ε`}
                  <Badge tone={results.converged ? "ok" : "warn"} testId="convergence-badge">
                    {results.converged ? t("dashboard.converged") : t("dashboard.notConverged")}
                  </Badge>
                </span>
              ) : (
                none
              ),
            },
            {
              label: t("dashboard.f.status"),
              value: (
                <span className="inline-flex flex-wrap items-center justify-end gap-2">
                  <StatusBadge status={run.status} outcome={run.outcome} />
                  {run.outcome && (
                    <span className="font-normal text-muted">{outcomeText(t, run.outcome)}</span>
                  )}
                </span>
              ),
            },
          ]}
        />
        <div className="mt-4 grid gap-3" data-testid="util-bars">
          <UtilBar
            label={t("dashboard.f.cpu")}
            value={results?.cpuPercent ?? null}
            testId="util-cpu"
          />
          <UtilBar
            label={t("dashboard.f.gpu")}
            value={results?.gpuPercent ?? null}
            tone="ok"
            testId="util-gpu"
          />
          <UtilBar
            label={
              results?.memoryMB != null
                ? `${t("dashboard.f.memory")} · ${fmt.sig(results.memoryMB, 3)} ${t("unit.mb")}`
                : t("dashboard.f.memory")
            }
            value={results?.memoryPercent ?? null}
            tone="warn"
            testId="util-memory"
          />
        </div>
        {(run.simulated || run.solver === "demo") && (
          <p className="mb-0 mt-3 text-xs text-muted">{t("dashboard.simulatedNote")}</p>
        )}
      </Card>
    </div>
  );
}

function outcomeText(t: ReturnType<typeof useI18n>["t"], outcome: string): string {
  switch (outcome) {
    case "converged":
      return t("outcome.converged");
    case "max-iterations":
      return t("outcome.max-iterations");
    case "failed":
      return t("outcome.failed");
    case "cancelled":
      return t("outcome.cancelled");
    default:
      return outcome;
  }
}
