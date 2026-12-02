import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { type ReactNode, useEffect, useState } from "react";
import { Link, useParams } from "react-router";
import type { DictKey } from "../../i18n/dict.ts";
import { useI18n } from "../../i18n/index.tsx";
import { ApiError, api } from "../../lib/api.ts";
import { Badge, SimulatedBadge } from "../../ui/Badge.tsx";
import { Button, ButtonLink } from "../../ui/Button.tsx";
import { PageHeading } from "../../ui/Page.tsx";
import { SelectField } from "../../ui/Select.tsx";
import { EmptyState, ErrorState, Skeleton, Spinner } from "../../ui/States.tsx";
import { TimingBadge } from "../../ui/TimingBadge.tsx";
import { notify } from "../../ui/toast.tsx";
import { useTitle } from "../useTitle.ts";
import { HonestyCard, type Payload, rowsOf, useFormatters } from "./common.tsx";
import { T41Section, T42Section, T46Section } from "./DiffusionSections.tsx";
import { HeatSection } from "./HeatSection.tsx";
import { type ExperimentId, isExperimentId, META } from "./meta.ts";
import { OpticsSection } from "./OpticsSection.tsx";
import { ScalingSection } from "./ScalingSection.tsx";
import { WaveSection } from "./WaveSection.tsx";

/** `/experiments/:id` — one thesis experiment, computed live (SPEC §8, §9). */
export function ExperimentPage() {
  const { id } = useParams();
  return isExperimentId(id) ? <ExperimentView id={id} /> : <NotFound id={id} />;
}

function NotFound({ id }: { id: string | undefined }) {
  const { t } = useI18n();
  useTitle(t("common.notFound"));
  return (
    <>
      <PageHeading title={t("experiments.notFound.title")} />
      <EmptyState
        title={t("experiments.notFound.heading", { id: id ?? "" })}
        action={<ButtonLink to="/experiments">{t("experiments.notFound.back")}</ButtonLink>}
      >
        {t("experiments.notFound.hint")}
      </EmptyState>
    </>
  );
}

/** The honest-differences bullets of each experiment (docs/DEVIATIONS.md, payload notes). */
const NOTES: Record<ExperimentId, DictKey[]> = {
  "t4.1": [
    "experiments.note.t41.1",
    "experiments.note.t41.2",
    "experiments.note.t41.3",
    "experiments.note.t41.4",
  ],
  "t4.2": [
    "experiments.note.t42.1",
    "experiments.note.t42.2",
    "experiments.note.t42.3",
    "experiments.note.t42.4",
  ],
  "t4.3": [
    "experiments.note.t43.1",
    "experiments.note.t43.2",
    "experiments.note.t43.3",
    "experiments.note.t43.4",
  ],
  "t4.4": [
    "experiments.note.t44.1",
    "experiments.note.t44.2",
    "experiments.note.t44.3",
    "experiments.note.t44.4",
  ],
  "t4.6": [
    "experiments.note.t46.1",
    "experiments.note.t46.2",
    "experiments.note.t46.3",
    "experiments.note.t46.4",
  ],
  optics: [
    "experiments.note.optics.1",
    "experiments.note.optics.2",
    "experiments.note.optics.3",
    "experiments.note.optics.4",
  ],
  scaling: [
    "experiments.note.scaling.1",
    "experiments.note.scaling.2",
    "experiments.note.scaling.3",
    "experiments.note.scaling.4",
  ],
};

const COOLDOWN_MS = 60_000;

function ExperimentView({ id }: { id: ExperimentId }) {
  const { t, loc, fmt } = useI18n();
  const f = useFormatters();
  const meta = META[id];
  const queryClient = useQueryClient();
  const queryKey = ["experiment", id, meta.full] as const;
  const [repeat, setRepeat] = useState("1");
  const [limitedUntil, setLimitedUntil] = useState<number | null>(null);
  const [recomputeError, setRecomputeError] = useState<string | null>(null);

  const query = useQuery<Payload, Error>({
    queryKey,
    queryFn: () => api.experiment(id, { full: meta.full }),
    staleTime: 10 * 60_000,
    refetchOnWindowFocus: false,
    retry: (count, error) =>
      count < 1 && !(error instanceof ApiError && [404, 429].includes(error.status)),
  });

  const recompute = useMutation<Payload, Error>({
    mutationFn: () =>
      api.experiment(id, { refresh: true, full: meta.full, repeat: Number(repeat) }),
    onMutate: () => setRecomputeError(null),
    onSuccess: (payload) => {
      queryClient.setQueryData(queryKey, payload);
      setLimitedUntil(null);
      notify("success", t("experiments.recompute.done"));
    },
    onError: (error) => {
      if (error instanceof ApiError && error.status === 429) {
        setLimitedUntil(Date.now() + COOLDOWN_MS);
        notify("warning", t("experiments.rateLimited.title"), t("experiments.rateLimited.toast"));
      } else {
        setRecomputeError(error.message);
        notify("error", t("experiments.recompute.failed"), error.message);
      }
    },
  });

  const seconds = useCooldown(limitedUntil);
  useEffect(() => {
    if (limitedUntil !== null && seconds === 0) setLimitedUntil(null);
  }, [limitedUntil, seconds]);
  const data = query.data;
  const title = data ? loc(data.title) : t("experiments.pageTitle", { id });
  useTitle(title);

  const rateLimitedLoad = query.error instanceof ApiError && query.error.status === 429;

  return (
    <>
      <PageHeading
        title={title}
        eyebrow={
          <>
            <Link
              to="/experiments"
              className="cursor-pointer text-accent underline underline-offset-2 hover:text-fg"
              data-testid="exp-back"
            >
              ← {t("nav.experiments")}
            </Link>{" "}
            · {t(meta.ref)}
          </>
        }
        lead={t(meta.desc)}
        actions={
          <div className="flex flex-wrap items-end gap-2">
            {id !== "scaling" && (
              <SelectField
                label={t("experiments.repeat.label")}
                value={repeat}
                onValueChange={setRepeat}
                testId="exp-repeat"
                className="w-40"
                options={[1, 2, 3, 4, 5].map((n) => ({
                  value: String(n),
                  label: t("experiments.repeat.option", { n }),
                }))}
              />
            )}
            <Button
              variant="primary"
              data-testid="exp-recompute"
              disabled={recompute.isPending || query.isPending || seconds > 0}
              onClick={() => recompute.mutate()}
            >
              {recompute.isPending && <Spinner />}
              {recompute.isPending
                ? t("experiments.recompute.running")
                : t("experiments.recompute")}
            </Button>
          </div>
        }
      />

      <div
        data-testid="exp-status"
        className="-mt-3 mb-5 flex min-h-7 flex-wrap items-center gap-x-3 gap-y-2 text-sm text-muted"
      >
        {data ? (
          <>
            <Badge tone={data.cache.hit ? "neutral" : "ok"} dot testId="exp-cache-badge">
              {data.cache.hit ? t("experiments.status.cached") : t("experiments.status.computed")}
            </Badge>
            {data.cache.hit && data.cache.cachedAt ? (
              <span>
                {t("experiments.status.cachedAt", { date: fmt.date(data.cache.cachedAt) })}
              </span>
            ) : null}
            <span
              data-testid="exp-compute-time"
              className="inline-flex flex-wrap items-center gap-2"
              title={t("experiments.status.computeHint")}
            >
              {t("experiments.status.compute", { time: f.ms(data.wallTimeMs) })}
              <TimingBadge source={data.wallTimeSource} testId="exp-compute-timing" />
            </span>
            {meta.simulated && <SimulatedBadge />}
          </>
        ) : null}
      </div>

      {seconds > 0 && (
        <p
          role="alert"
          data-testid="exp-rate-limited"
          className="mt-0 mb-4 rounded-lg border border-warn/40 bg-warn-soft px-3 py-2 text-sm text-warn"
        >
          {t("experiments.rateLimited.inline", { s: seconds })}
        </p>
      )}
      {recomputeError && (
        <div className="mb-4">
          <ErrorState
            compact
            title={t("experiments.recompute.failed")}
            error={new Error(recomputeError)}
          />
        </div>
      )}

      <div className="flex flex-col gap-5">
        {query.isPending ? (
          <PageLoading />
        ) : query.isError || !data ? (
          <ErrorState
            title={
              rateLimitedLoad ? t("experiments.rateLimited.title") : t("experiments.loadError")
            }
            error={query.error}
            onRetry={() => void query.refetch()}
          />
        ) : (
          <>
            <Body id={id} data={data} />
            <HonestyCard
              items={NOTES[id].map((k) => t(k, noteVars(id, data, f)))}
              serverNotes={data.notes}
            />
          </>
        )}
      </div>
    </>
  );
}

/** Counts down the rate-limit cooldown; returns the seconds left (0 = free). */
function useCooldown(until: number | null): number {
  const [, tick] = useState(0);
  useEffect(() => {
    if (until === null) return;
    const timer = window.setInterval(() => tick((n) => n + 1), 1000);
    return () => window.clearInterval(timer);
  }, [until]);
  return until === null ? 0 : Math.max(0, Math.ceil((until - Date.now()) / 1000));
}

function Body({ id, data }: { id: ExperimentId; data: Payload }): ReactNode {
  switch (id) {
    case "t4.1":
      return <T41Section data={data} />;
    case "t4.2":
      return <T42Section data={data} />;
    case "t4.3":
      return <HeatSection data={data} />;
    case "t4.4":
      return <WaveSection data={data} />;
    case "t4.6":
      return <T46Section data={data} />;
    case "optics":
      return <OpticsSection data={data} />;
    case "scaling":
      return <ScalingSection data={data} />;
  }
}

/** Computed numbers quoted inside the honest-differences bullets. */
function noteVars(
  id: ExperimentId,
  data: Payload,
  f: ReturnType<typeof useFormatters>,
): Record<string, string | number> {
  if (id === "t4.1") return { peak: f.sig(data.summary.peakAnalytic, 4) };
  if (id === "t4.4") {
    const rows = rowsOf(data, "t4.4");
    const first = rows[0];
    const last = rows[rows.length - 1];
    return {
      a0: f.sig(first?.analytic, 3),
      t0: f.sig(first?.t, 2),
      a1: f.sig(last?.analytic, 3),
      t1: f.sig(last?.t, 2),
    };
  }
  return {};
}

/** Placeholder with the page's rhythm (stats, table, charts) so the data load causes no layout shift. */
function PageLoading() {
  const { t } = useI18n();
  return (
    <div role="status" aria-label={t("experiments.loading")} className="flex flex-col gap-5">
      <div className="grid grid-cols-2 gap-3 sm:grid-cols-3 xl:grid-cols-4">
        {[0, 1, 2, 3].map((i) => (
          <Skeleton key={i} className="h-[4.75rem]" />
        ))}
      </div>
      <Skeleton className="h-72 rounded-[14px]" />
      <div className="grid gap-4 lg:grid-cols-2">
        <Skeleton className="h-[26rem] rounded-[14px]" />
        <Skeleton className="h-[26rem] rounded-[14px]" />
      </div>
    </div>
  );
}
