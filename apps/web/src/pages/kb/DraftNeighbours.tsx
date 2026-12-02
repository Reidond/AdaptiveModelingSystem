import type { TaskFeatures } from "@ams/core";
import { useMutation, useQuery } from "@tanstack/react-query";
import { useState } from "react";
import type { ExecutionMode } from "../../../shared/api.ts";
import { useI18n } from "../../i18n/index.tsx";
import { api } from "../../lib/api.ts";
import { Button } from "../../ui/Button.tsx";
import { Segmented } from "../../ui/Inputs.tsx";
import { Card } from "../../ui/Page.tsx";
import { SelectField } from "../../ui/Select.tsx";
import { ErrorState, Skeleton } from "../../ui/States.tsx";
import { NeighboursError, NeighboursTable } from "./shared.tsx";

type K = "3" | "5" | "10";

/** One line with the raw features X the neighbour search was run for. */
export function FeaturesLine({ x }: { x: TaskFeatures }) {
  const { fmt } = useI18n();
  const parts: [string, string][] = [
    ["N", fmt.int(x.N)],
    ["G", fmt.sig(x.G, 3)],
    ["H", fmt.sig(x.H, 3)],
    ["ν", fmt.sig(x.nu, 3)],
    ["R", fmt.sig(x.R, 3)],
  ];
  if (x.coupling !== undefined) parts.push(["coupling", fmt.sig(x.coupling, 3)]);
  if (x.dimension !== undefined) parts.push(["d", String(x.dimension)]);
  return (
    <p className="tnum m-0 text-xs text-muted" data-testid="draft-features">
      X: {parts.map(([k, v]) => `${k} = ${v}`).join(" · ")}
    </p>
  );
}

/**
 * "Find similar" for a task that has not been run: the chosen problem's default spec is analysed on
 * the server exactly like before a run (`POST /api/kb/neighbours { spec, k, execution }`) and compared
 * with the stored records.
 */
export function DraftNeighbours() {
  const { t, loc } = useI18n();
  const [problem, setProblem] = useState("P1");
  const [execution, setExecution] = useState<ExecutionMode>("edge");
  const [k, setK] = useState<K>("5");

  const problems = useQuery({
    queryKey: ["meta", "problems"],
    queryFn: () => api.problems(),
    staleTime: Number.POSITIVE_INFINITY,
  });

  const search = useMutation({
    mutationFn: () => {
      const entry = problems.data?.find((p) => p.id === problem);
      if (!entry) throw new Error("problem catalog not loaded");
      return api.kbNeighbours({ spec: entry.defaultSpec, k: Number(k), execution });
    },
  });

  const result = search.data;
  return (
    <Card
      title={t("kb.similar.title")}
      subtitle={t("kb.similar.lead")}
      testId="draft-neighbours-card"
    >
      {problems.isError ? (
        <ErrorState error={problems.error} onRetry={() => void problems.refetch()} compact />
      ) : problems.isPending ? (
        <Skeleton className="h-[4.25rem] w-full" />
      ) : (
        <div className="flex flex-wrap items-end gap-x-4 gap-y-3">
          <SelectField
            className="w-full sm:w-72"
            label={t("kb.similar.problem")}
            testId="draft-problem"
            value={problem}
            onValueChange={(v) => {
              setProblem(v);
              search.reset();
            }}
            options={problems.data.map((p) => ({ value: p.id, label: `${p.id} — ${loc(p.name)}` }))}
          />
          <Segmented<ExecutionMode>
            className="min-w-0 max-w-full"
            label={t("kb.similar.execution")}
            testId="draft-execution"
            value={execution}
            onValueChange={(v) => {
              setExecution(v);
              search.reset();
            }}
            options={[
              { value: "edge", label: t("exec.edge") },
              { value: "browser", label: t("exec.browser") },
            ]}
          />
          <Segmented<K>
            label={t("kb.similar.k")}
            testId="draft-k"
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
            data-testid="draft-search"
            disabled={search.isPending}
            onClick={() => search.mutate()}
          >
            {t("kb.similar.run")}
          </Button>
        </div>
      )}

      <div className="mt-4 min-h-12" aria-live="polite">
        {search.isPending && <Skeleton className="h-24 w-full" />}
        {search.isError && <NeighboursError error={search.error} />}
        {result && (
          <div className="flex flex-col gap-3" data-testid="draft-result">
            <p className="m-0 text-sm font-medium">
              {t("kb.similar.count", { count: result.count })}
            </p>
            <FeaturesLine x={result.query.features} />
            {result.count === 0 ? (
              <p className="m-0 text-sm text-muted" data-testid="draft-none">
                {t("kb.similar.none")}
              </p>
            ) : (
              <NeighboursTable neighbours={result.neighbours} testId="draft-neighbours" />
            )}
            <p className="m-0 text-xs text-muted" data-testid="draft-metric">
              <span className="font-medium">{t("kb.similar.metric")}:</span> {result.metric}
            </p>
          </div>
        )}
      </div>
    </Card>
  );
}
