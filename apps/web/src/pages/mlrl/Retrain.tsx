/**
 * Admin-only actions of the ML/RL page: "Retrain from knowledge base" (`POST /api/models/train`),
 * the live status of the started Workflow and "Activate" of a registry version. The token is asked
 * for in a dialog, kept in `sessionStorage` only (see `admin.ts`) and sent as a bearer token.
 */
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { type FormEvent, useEffect, useRef, useState } from "react";
import type { ModelSummary } from "../../../shared/api.ts";
import type { DictKey } from "../../i18n/dict.ts";
import { useI18n } from "../../i18n/index.tsx";
import { ApiError, api } from "../../lib/api.ts";
import { Badge } from "../../ui/Badge.tsx";
import { Button } from "../../ui/Button.tsx";
import { Segmented, SwitchField, TextField } from "../../ui/Inputs.tsx";
import { Modal } from "../../ui/Overlays.tsx";
import { Card, Fields } from "../../ui/Page.tsx";
import { SelectField } from "../../ui/Select.tsx";
import { ErrorState } from "../../ui/States.tsx";
import { notify } from "../../ui/toast.tsx";
import { adminErrorKind, forgetAdminToken, saveAdminToken } from "./admin.ts";
import { CurvesView } from "./ModelPanel.tsx";

type TrainModel = "predictor" | "ppo" | "cost" | "depth-sweep" | "all";
type Profile = "smoke" | "full";
type Source = "kb" | "both" | "synthetic";

export interface TrainPreset {
  model?: TrainModel;
}

/** The server's refusal (or failure) of an admin call, in words. */
function AdminError({ error, testId }: { error: unknown; testId: string }) {
  const { t } = useI18n();
  const kind = adminErrorKind(error);
  const code = error instanceof ApiError ? (error.code ?? "") : "";
  const message =
    kind === "disabled"
      ? t("mlrl.admin.err.disabled")
      : kind === "unauthorized"
        ? t("mlrl.admin.err.unauthorized")
        : error instanceof Error
          ? error.message
          : t("mlrl.admin.err.other");
  return (
    <div
      role="alert"
      data-testid={testId}
      data-code={code}
      className="rounded-lg border border-bad/30 bg-bad-soft px-3 py-2 text-sm text-bad"
    >
      {message}
    </div>
  );
}

function TokenField({
  value,
  onChange,
  error,
}: {
  value: string;
  onChange: (v: string) => void;
  error: string | undefined;
}) {
  const { t } = useI18n();
  return (
    <TextField
      type="password"
      label={t("mlrl.admin.token")}
      testId="admin-token"
      value={value}
      onValueChange={onChange}
      error={error}
      description={t("mlrl.admin.token.hint")}
    />
  );
}

/**
 * The retrain dialog. Its state (token draft, options, last error) is initialised when it mounts: the
 * page gives it a new `key` for every opening, so each opening starts clean.
 */
export function RetrainModal({
  open,
  onOpenChange,
  token,
  onTokenChange,
  preset,
  onStarted,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  token: string;
  onTokenChange: (token: string) => void;
  preset: TrainPreset;
  onStarted: (runId: string) => void;
}) {
  const { t } = useI18n();
  const [draft, setDraft] = useState(token);
  const [missing, setMissing] = useState(false);
  const [model, setModel] = useState<TrainModel>(preset.model ?? "predictor");
  const [profile, setProfile] = useState<Profile>("smoke");
  // "both" (knowledge-base records plus synthetic ones) still trains while the KB is small.
  const [source, setSource] = useState<Source>("both");
  const [activate, setActivate] = useState(false);

  const start = useMutation({
    mutationFn: (bearer: string) =>
      api.train(bearer, { model, profile, source, activate, seed: 1 }),
    onSuccess: (res) => {
      onStarted(res.runId);
      onOpenChange(false);
    },
  });
  const { reset } = start;

  const submit = (e: FormEvent) => {
    e.preventDefault();
    const bearer = draft.trim();
    if (!bearer) {
      setMissing(true);
      return;
    }
    setMissing(false);
    saveAdminToken(bearer);
    onTokenChange(bearer);
    start.mutate(bearer);
  };

  const forget = () => {
    forgetAdminToken();
    onTokenChange("");
    setDraft("");
    reset();
  };

  const modelOptions: { value: TrainModel; label: string }[] = [
    { value: "predictor", label: t("mlrl.admin.model.predictor") },
    { value: "ppo", label: t("mlrl.admin.model.ppo") },
    { value: "cost", label: t("mlrl.admin.model.cost") },
    { value: "depth-sweep", label: t("mlrl.admin.model.depthSweep") },
    { value: "all", label: t("mlrl.admin.model.all") },
  ];
  const sourceOptions: { value: Source; label: string }[] = [
    { value: "kb", label: t("mlrl.admin.source.kb") },
    { value: "both", label: t("mlrl.admin.source.both") },
    { value: "synthetic", label: t("mlrl.admin.source.synthetic") },
  ];

  return (
    <Modal
      open={open}
      onOpenChange={onOpenChange}
      title={t("mlrl.admin.dialog.title")}
      description={t("mlrl.admin.dialog.desc")}
      testId="retrain-dialog"
      footer={
        <>
          {token && (
            <Button variant="ghost" data-testid="forget-token-dialog" onClick={forget}>
              {t("mlrl.admin.forget")}
            </Button>
          )}
          <Button onClick={() => onOpenChange(false)}>{t("common.cancel")}</Button>
          <Button
            variant="primary"
            type="submit"
            form="retrain-form"
            data-testid="retrain-start"
            disabled={start.isPending}
          >
            {start.isPending ? t("mlrl.admin.starting") : t("mlrl.admin.start")}
          </Button>
        </>
      }
    >
      <form id="retrain-form" onSubmit={submit} className="space-y-4" noValidate>
        <TokenField
          value={draft}
          onChange={(v) => {
            setDraft(v);
            setMissing(false);
          }}
          error={missing ? t("mlrl.admin.token.required") : undefined}
        />
        <SelectField
          label={t("mlrl.admin.model")}
          testId="retrain-model"
          value={model}
          onValueChange={setModel}
          options={modelOptions}
        />
        <div>
          <Segmented<Profile>
            label={t("mlrl.admin.profile")}
            testId="retrain-profile"
            value={profile}
            onValueChange={setProfile}
            options={[
              { value: "smoke", label: "smoke" },
              { value: "full", label: "full" },
            ]}
          />
          <p className="mt-1.5 mb-0 text-xs text-muted">{t("mlrl.admin.profile.hint")}</p>
        </div>
        <div>
          <SelectField
            label={t("mlrl.admin.source")}
            testId="retrain-source"
            value={source}
            onValueChange={setSource}
            options={sourceOptions}
          />
          <p className="mt-1.5 mb-0 text-xs text-muted">{t("mlrl.admin.source.hint")}</p>
        </div>
        <SwitchField
          label={t("mlrl.admin.activate")}
          description={t("mlrl.admin.activate.hint")}
          checked={activate}
          onCheckedChange={setActivate}
          testId="retrain-activate"
        />
        {start.isError && <AdminError error={start.error} testId="retrain-error" />}
      </form>
    </Modal>
  );
}

/** Confirms activation of one registry version (needs the admin token as well); mounted while it is open. */
export function ActivateModal({
  model,
  onClose,
  token,
  onTokenChange,
}: {
  model: ModelSummary;
  onClose: () => void;
  token: string;
  onTokenChange: (token: string) => void;
}) {
  const { t } = useI18n();
  const queryClient = useQueryClient();
  const [draft, setDraft] = useState(token);
  const [missing, setMissing] = useState(false);

  const activate = useMutation({
    mutationFn: (bearer: string) => api.activateModel(bearer, model.id),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: ["models"] });
      notify("success", t("mlrl.activate.done"));
      onClose();
    },
  });

  const submit = (e: FormEvent) => {
    e.preventDefault();
    const bearer = draft.trim();
    if (!bearer) {
      setMissing(true);
      return;
    }
    saveAdminToken(bearer);
    onTokenChange(bearer);
    activate.mutate(bearer);
  };

  return (
    <Modal
      open
      onOpenChange={(o) => !o && onClose()}
      title={t("mlrl.activate.title")}
      description={t("mlrl.activate.desc", { name: model.name })}
      testId="activate-dialog"
      footer={
        <>
          <Button onClick={onClose}>{t("common.cancel")}</Button>
          <Button
            variant="primary"
            type="submit"
            form="activate-form"
            data-testid="activate-confirm"
            disabled={activate.isPending}
          >
            {t("mlrl.activate.confirm")}
          </Button>
        </>
      }
    >
      <form id="activate-form" onSubmit={submit} className="space-y-4" noValidate>
        <TokenField
          value={draft}
          onChange={(v) => {
            setDraft(v);
            setMissing(false);
          }}
          error={missing ? t("mlrl.admin.token.required") : undefined}
        />
        {activate.isError && <AdminError error={activate.error} testId="activate-error" />}
      </form>
    </Modal>
  );
}

const TERMINAL = new Set(["complete", "errored", "terminated"]);

const RUN_STATUS: Record<string, DictKey> = {
  queued: "mlrl.run.status.queued",
  running: "mlrl.run.status.running",
  paused: "mlrl.run.status.paused",
  errored: "mlrl.run.status.errored",
  terminated: "mlrl.run.status.terminated",
  complete: "mlrl.run.status.complete",
  waiting: "mlrl.run.status.waiting",
  waitingForPause: "mlrl.run.status.waiting",
  unknown: "mlrl.run.status.unknown",
};

/** Live status of a training Workflow run (`GET /api/training/:runId`, polled until it ends). */
export function TrainingRun({
  runId,
  onSelectModel,
}: {
  runId: string;
  onSelectModel: (id: string) => void;
}) {
  const { t, fmt } = useI18n();
  const queryClient = useQueryClient();
  const q = useQuery({
    queryKey: ["training", runId],
    queryFn: () => api.training(runId),
    refetchInterval: (query) => (TERMINAL.has(query.state.data?.status ?? "") ? false : 2500),
    staleTime: 0,
  });
  const status = q.data?.status ?? "unknown";
  const finished = TERMINAL.has(status);
  const refreshed = useRef<string | null>(null);

  // A finished run changed the registry: refresh it once.
  useEffect(() => {
    if (status === "complete" && refreshed.current !== runId) {
      refreshed.current = runId;
      void queryClient.invalidateQueries({ queryKey: ["models"] });
      notify("success", t("mlrl.run.done"));
    }
  }, [status, runId, queryClient, t]);

  // The Workflow reports a failure as `{ name, message }` (the wire type says string): accept both.
  const rawError: unknown = q.data?.error ?? null;
  const failure =
    typeof rawError === "string"
      ? rawError
      : typeof rawError === "object" &&
          rawError !== null &&
          typeof (rawError as { message?: unknown }).message === "string"
        ? (rawError as { message: string }).message
        : null;
  const progress = q.data?.progress ?? null;
  const detail = progress?.detail ? Object.entries(progress.detail) : [];
  const curves = progress?.curves ?? {};
  const produced = progress?.models ?? [];
  return (
    <Card
      title={t("mlrl.run.title")}
      subtitle={<code className="break-all font-mono text-xs">{runId}</code>}
      testId="training-run"
      actions={
        <Badge
          tone={
            status === "complete"
              ? "ok"
              : status === "errored" || status === "terminated"
                ? "bad"
                : "accent"
          }
          dot
          testId="training-status"
        >
          {status in RUN_STATUS ? t(RUN_STATUS[status] as DictKey) : status}
        </Badge>
      }
    >
      {q.isError ? (
        <ErrorState error={q.error} onRetry={() => void q.refetch()} compact />
      ) : (
        <div className="flex flex-col gap-4" aria-live="polite">
          <Fields
            rows={[
              {
                label: t("mlrl.run.stage"),
                value: progress ? (
                  <code className="font-mono text-xs [overflow-wrap:anywhere]">
                    {progress.stage}
                  </code>
                ) : undefined,
              },
              ...detail.map(([k, v]) => ({
                label: k,
                value: (
                  <span className="font-mono text-xs [overflow-wrap:anywhere]">
                    {typeof v === "object" ? JSON.stringify(v) : String(v)}
                  </span>
                ),
              })),
              ...(progress
                ? [{ label: t("mlrl.run.updated"), value: fmt.time(progress.updatedAt) }]
                : []),
            ]}
          />
          {!finished && <p className="m-0 text-xs text-muted">{t("mlrl.run.polling")}</p>}
          {failure && (
            <div data-testid="training-error">
              <ErrorState compact error={new Error(failure)} title={t("mlrl.run.error")} />
            </div>
          )}
          {produced.length > 0 && (
            <div>
              <h3 className="m-0 mb-2 text-sm font-semibold">{t("mlrl.run.models")}</h3>
              <ul className="m-0 flex list-none flex-wrap gap-2 p-0">
                {produced.map((m) => (
                  <li key={m.id}>
                    <Button
                      size="sm"
                      onClick={() => onSelectModel(m.id)}
                      data-testid="training-model"
                    >
                      {m.kind}
                    </Button>
                  </li>
                ))}
              </ul>
            </div>
          )}
          {Object.keys(curves).length > 0 && (
            <CurvesView kind="rl-policy" curves={curves} testId="training-curves" />
          )}
        </div>
      )}
    </Card>
  );
}
