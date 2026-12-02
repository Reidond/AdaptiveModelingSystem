import { useQuery } from "@tanstack/react-query";
import { useEffect, useState } from "react";
import { useLocation, useSearchParams } from "react-router";
import type { ModelSummary } from "../../../shared/api.ts";
import type { DictKey } from "../../i18n/dict.ts";
import { useI18n } from "../../i18n/index.tsx";
import { api } from "../../lib/api.ts";
import { Button } from "../../ui/Button.tsx";
import { Card, PageHeading } from "../../ui/Page.tsx";
import { EmptyState, ErrorState, Skeleton } from "../../ui/States.tsx";
import { useTitle } from "../useTitle.ts";
import { forgetAdminToken, readAdminToken } from "./admin.ts";
import { Comparison } from "./Comparison.tsx";
import { DepthSweep } from "./DepthSweep.tsx";
import { ModelPanel } from "./ModelPanel.tsx";
import { Registry } from "./Registry.tsx";
import { ActivateModal, RetrainModal, TrainingRun, type TrainPreset } from "./Retrain.tsx";
import { RlDynamics } from "./RlDynamics.tsx";

const SECTIONS: { id: string; key: DictKey }[] = [
  { id: "registry", key: "mlrl.nav.registry" },
  { id: "depth-sweep", key: "mlrl.nav.depth" },
  { id: "rl-dynamics", key: "mlrl.nav.rl" },
  { id: "rl-comparison", key: "mlrl.nav.compare" },
  { id: "retrain", key: "mlrl.nav.admin" },
];

/** `/ml-rl` — model registry, model cards and training curves, depth sweep (fig 4.5), RL dynamics (fig 4.6), heuristic vs RL, admin retraining. */
export function MlRlPage() {
  const { t } = useI18n();
  useTitle(t("nav.mlRl"));
  const { hash } = useLocation();
  const [params, setParams] = useSearchParams();

  const [token, setToken] = useState(readAdminToken);
  const [retrain, setRetrain] = useState<{ open: boolean; n: number; preset: TrainPreset }>({
    open: false,
    n: 0,
    preset: {},
  });
  const [activating, setActivating] = useState<ModelSummary | null>(null);
  const [runId, setRunId] = useState<string | null>(null);

  const registry = useQuery({ queryKey: ["models"], queryFn: () => api.models() });
  const models = registry.data?.models ?? [];

  const requested = params.get("model");
  const selected =
    models.find((m) => m.id === requested) ??
    models.find((m) => m.kind === "mlp-predictor" && m.active) ??
    models.find((m) => m.kind === "mlp-predictor") ??
    models[0] ??
    null;
  const select = (id: string) =>
    setParams(
      (prev) => {
        const next = new URLSearchParams(prev);
        next.set("model", id);
        return next;
      },
      { replace: true },
    );

  // Deep links such as /ml-rl#depth-sweep: the sections exist once the registry has loaded.
  const ready = registry.isSuccess;
  useEffect(() => {
    if (!ready || !hash) return;
    document.getElementById(hash.slice(1))?.scrollIntoView({ block: "start" });
  }, [ready, hash]);

  const openRetrain = (preset: TrainPreset = {}) =>
    setRetrain((s) => ({ open: true, n: s.n + 1, preset }));
  const forget = () => {
    forgetAdminToken();
    setToken("");
  };

  return (
    <>
      <PageHeading title={t("mlrl.title")} lead={t("mlrl.lead")} />

      <nav aria-label={t("mlrl.nav.label")} className="mb-6 -mt-2">
        <ul className="m-0 flex list-none flex-wrap gap-2 p-0">
          {SECTIONS.map((s) => (
            <li key={s.id}>
              <a
                href={`#${s.id}`}
                className="inline-flex min-h-8 items-center rounded-full border border-line bg-surface px-3 text-sm text-muted no-underline transition-colors hover:bg-sunken hover:text-fg"
              >
                {t(s.key)}
              </a>
            </li>
          ))}
        </ul>
      </nav>

      <div className="space-y-8">
        <Card
          id="registry"
          title={t("mlrl.registry.title")}
          subtitle={t("mlrl.registry.subtitle")}
          testId="registry-card"
          className="scroll-mt-28"
        >
          {registry.isPending ? (
            <div role="status" aria-label={t("common.loading")}>
              <Skeleton className="h-48 w-full" />
            </div>
          ) : registry.isError ? (
            <ErrorState error={registry.error} onRetry={() => void registry.refetch()} />
          ) : models.length === 0 ? (
            <EmptyState title={t("mlrl.registry.empty")} />
          ) : (
            <>
              <Registry
                models={models}
                selectedId={selected?.id ?? null}
                onSelect={select}
                onActivate={setActivating}
              />
              <div className="mt-3 space-y-1.5 text-xs text-muted">
                <p className="m-0">{t("mlrl.registry.note.bundled")}</p>
                <p className="m-0">{t("mlrl.registry.note.policy")}</p>
              </div>
            </>
          )}
        </Card>

        {registry.isSuccess && selected && <ModelPanel key={selected.id} summary={selected} />}

        {registry.isSuccess ? (
          <>
            <DepthSweep models={models} onTrain={() => openRetrain({ model: "depth-sweep" })} />
            <RlDynamics />
            <Comparison models={models} />
          </>
        ) : (
          registry.isPending && <Skeleton className="h-96 w-full" />
        )}

        <Card
          id="retrain"
          title={t("mlrl.admin.title")}
          subtitle={t("mlrl.admin.lead")}
          testId="admin-card"
          className="scroll-mt-28"
        >
          <div className="flex flex-wrap items-center gap-x-4 gap-y-3">
            <Button data-testid="retrain-open" onClick={() => openRetrain()}>
              {t("mlrl.admin.open")}
            </Button>
            {token ? (
              <>
                <span className="text-sm text-muted" data-testid="token-state">
                  {t("mlrl.admin.tokenStored")}
                </span>
                <Button variant="ghost" size="sm" data-testid="forget-token" onClick={forget}>
                  {t("mlrl.admin.forget")}
                </Button>
              </>
            ) : (
              <span className="text-sm text-muted" data-testid="token-state">
                {t("mlrl.admin.tokenNone")}
              </span>
            )}
          </div>
        </Card>

        {runId && <TrainingRun key={runId} runId={runId} onSelectModel={select} />}
      </div>

      <RetrainModal
        key={retrain.n}
        open={retrain.open}
        onOpenChange={(open) => setRetrain((s) => ({ ...s, open }))}
        token={token}
        onTokenChange={setToken}
        preset={retrain.preset}
        onStarted={setRunId}
      />
      {activating && (
        <ActivateModal
          model={activating}
          onClose={() => setActivating(null)}
          token={token}
          onTokenChange={setToken}
        />
      )}
    </>
  );
}
