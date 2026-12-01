import { useQuery } from "@tanstack/react-query";
import type { BindingStatus } from "../../shared/api.ts";
import type { DictKey } from "../i18n/dict.ts";
import { useI18n } from "../i18n/index.tsx";
import { api } from "../lib/api.ts";

type Shown = "ok" | "error" | "loading";

function Chip({
  id,
  label,
  status,
  title,
}: {
  id: string;
  label: string;
  status: Shown;
  title?: string;
}) {
  const { t } = useI18n();
  const word =
    status === "ok" ? t("footer.ok") : status === "error" ? t("footer.error") : t("footer.loading");
  const color =
    status === "ok" ? "bg-ok" : status === "error" ? "bg-bad" : "bg-muted animate-pulse";
  return (
    <li
      data-testid={`binding-${id}`}
      data-status={status}
      title={title}
      className="inline-flex items-center gap-1.5 rounded-full border border-line bg-surface px-2.5 py-1"
    >
      <span aria-hidden="true" className={`size-2 rounded-full ${color}`} />
      <span className="font-medium text-fg">{label}</span>
      <span className="text-muted">{word}</span>
    </li>
  );
}

const BINDINGS: { id: "db" | "blobs" | "runs"; key: DictKey }[] = [
  { id: "db", key: "footer.db" },
  { id: "blobs", key: "footer.blobs" },
  { id: "runs", key: "footer.runs" },
];

function shown(b: BindingStatus | undefined, loading: boolean, failed: boolean): Shown {
  if (b) return b.status;
  if (failed) return "error";
  return loading ? "loading" : "error";
}

export function Footer() {
  const { t } = useI18n();
  const health = useQuery({
    queryKey: ["health"],
    queryFn: api.health,
    refetchInterval: 30_000,
  });
  const data = health.data;

  return (
    <footer className="mt-auto border-t border-line bg-surface text-xs text-muted">
      <div className="mx-auto flex max-w-6xl flex-wrap items-center justify-between gap-x-6 gap-y-3 px-4 py-4 sm:px-6">
        <dl className="m-0 flex flex-wrap items-center gap-x-5 gap-y-1">
          <div className="flex gap-1.5">
            <dt>{t("footer.version")}</dt>
            <dd data-testid="app-version" className="m-0 font-mono text-fg">
              {data?.version ?? t("common.none")}
            </dd>
          </div>
          <div className="flex gap-1.5">
            <dt>{t("footer.commit")}</dt>
            <dd data-testid="git-sha" className="m-0 font-mono text-fg">
              {data?.gitSha ?? t("common.none")}
            </dd>
          </div>
          <div className="flex gap-1.5">
            <dt>{t("footer.mode")}</dt>
            <dd data-testid="app-mode" className="m-0 font-mono text-fg">
              {data?.mode ?? t("common.none")}
            </dd>
          </div>
        </dl>
        <section aria-label={t("footer.status")} className="flex flex-wrap items-center gap-2">
          <ul className="m-0 flex list-none flex-wrap gap-2 p-0" aria-live="polite">
            {BINDINGS.map((b) => {
              const binding = data?.bindings[b.id];
              return (
                <Chip
                  key={b.id}
                  id={b.id}
                  label={t(b.key)}
                  status={shown(binding, health.isPending, health.isError)}
                  title={binding?.status === "error" ? binding.error : undefined}
                />
              );
            })}
          </ul>
          {health.isError && <span role="status">{t("footer.unavailable")}</span>}
        </section>
      </div>
    </footer>
  );
}
