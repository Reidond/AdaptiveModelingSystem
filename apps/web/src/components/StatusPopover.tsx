import { useQuery } from "@tanstack/react-query";
import { Popover, PopoverContent, PopoverTitle, PopoverTrigger } from "@ui-sdk/react/popover";
import { useState } from "react";
import type { BindingStatus } from "../../shared/api.ts";
import type { DictKey } from "../i18n/dict.ts";
import { useI18n } from "../i18n/index.tsx";
import { api } from "../lib/api.ts";

type Shown = "ok" | "error" | "loading";

const BINDINGS: { id: "db" | "blobs" | "runs"; key: DictKey }[] = [
  { id: "db", key: "status.db" },
  { id: "blobs", key: "status.blobs" },
  { id: "runs", key: "status.runs" },
];

const WORD: Record<Shown, DictKey> = {
  ok: "status.ok",
  error: "status.error",
  loading: "status.loading",
};

const DOT: Record<Shown, string> = {
  ok: "bg-ok",
  error: "bg-bad",
  loading: "bg-muted animate-pulse motion-reduce:animate-none",
};

/** A failed request marks every binding as failed; otherwise the binding's own status, or "checking" until the first answer. */
function bindingShown(b: BindingStatus | undefined, pending: boolean, failed: boolean): Shown {
  if (failed) return "error";
  if (b) return b.status;
  return pending ? "loading" : "error";
}

function Row({
  id,
  label,
  status,
  binding,
}: {
  id: string;
  label: string;
  status: Shown;
  binding: BindingStatus | undefined;
}) {
  const { t } = useI18n();
  return (
    <li
      data-testid={`binding-${id}`}
      data-status={status}
      className="grid grid-cols-[auto_1fr_auto] items-center gap-x-2.5 gap-y-1"
    >
      <span aria-hidden="true" className={`size-2 rounded-full ${DOT[status]}`} />
      <span className="font-medium text-fg">{label}</span>
      <span className="text-xs tabular-nums text-muted">
        {t(WORD[status])}
        {binding?.status === "ok" && (
          <span data-testid={`binding-${id}-latency`}>
            {" · "}
            {t("status.latency", { n: Math.round(binding.latencyMs) })}
          </span>
        )}
      </span>
      {binding?.status === "error" && (
        <p
          data-testid={`binding-${id}-error`}
          className="col-span-2 col-start-2 m-0 break-words text-xs text-bad"
        >
          {binding.error}
        </p>
      )}
    </li>
  );
}

/**
 * Header "System status" control: one aggregate health dot that opens a card with the build info
 * (version, commit, mode) and the live D1 / R2 / Durable Object checks from `GET /api/health`
 * (refetched every 30 s and whenever the card opens).
 */
export function StatusPopover() {
  const { t } = useI18n();
  const [open, setOpen] = useState(false);
  const health = useQuery({
    queryKey: ["health"],
    queryFn: api.health,
    refetchInterval: 30_000,
  });
  const data = health.data;
  const failed = health.isError;

  const rows = BINDINGS.map((b) => {
    const binding = failed ? undefined : data?.bindings[b.id];
    return { ...b, binding, status: bindingShown(binding, health.isPending, failed) };
  });
  const aggregate: Shown = rows.some((r) => r.status === "error")
    ? "error"
    : rows.some((r) => r.status === "loading")
      ? "loading"
      : "ok";
  const summary =
    aggregate === "ok"
      ? t("status.summary.ok")
      : aggregate === "loading"
        ? t("status.summary.loading")
        : failed
          ? t("status.unavailable")
          : t("status.summary.degraded");
  const label = t("status.trigger", { state: t(WORD[aggregate]) });
  const none = t("common.none");

  return (
    <Popover
      open={open}
      onOpenChange={(next) => {
        setOpen(next);
        // Fresh numbers whenever the card is opened (the 30 s poll keeps it current while it stays open).
        if (next) void health.refetch();
      }}
    >
      <PopoverTrigger
        data-testid="status-trigger"
        data-status={aggregate}
        aria-label={label}
        title={label}
        className="group relative grid size-9 cursor-pointer place-items-center rounded-[10px] bg-surface text-muted shadow-card transition-[background-color,color,box-shadow,scale] duration-150 hover:bg-sunken hover:text-fg hover:shadow-card-hover aria-expanded:bg-sunken aria-expanded:text-fg active:scale-[0.96]"
      >
        <svg
          aria-hidden="true"
          viewBox="0 0 24 24"
          className="size-[18px]"
          fill="none"
          stroke="currentColor"
          strokeWidth="1.5"
          strokeLinecap="round"
          strokeLinejoin="round"
        >
          <path d="M3 12h4l3-8 4 16 3-8h4" />
        </svg>
        <span
          aria-hidden="true"
          className={`absolute top-[5px] right-[5px] size-2.5 rounded-full ring-2 ring-surface transition-[background-color,box-shadow] duration-150 group-hover:ring-sunken group-aria-expanded:ring-sunken ${DOT[aggregate]}`}
        />
      </PopoverTrigger>
      {/* Failures are announced while the card is closed (the dot is a visual cue only); open, the summary below speaks. */}
      <span role="status" className="sr-only">
        {!open && aggregate === "error" ? summary : ""}
      </span>
      <PopoverContent
        side="bottom"
        align="end"
        sideOffset={8}
        collisionPadding={16}
        data-testid="status-popover"
        className="z-50 w-[min(21rem,calc(100vw-2rem))] origin-(--transform-origin) rounded-xl border border-line bg-raised p-4 text-sm text-fg shadow-pop outline-none transition-[opacity,scale] duration-150 ease-out-strong data-ending-style:scale-95 data-ending-style:opacity-0 data-ending-style:duration-100 data-starting-style:scale-95 data-starting-style:opacity-0 motion-reduce:transition-none"
      >
        <PopoverTitle className="m-0 text-sm font-semibold">{t("status.title")}</PopoverTitle>
        <p
          role="status"
          aria-live="polite"
          data-testid="status-summary"
          data-status={aggregate}
          className="m-0 mt-1 flex items-center gap-2 text-xs text-muted"
        >
          <span aria-hidden="true" className={`size-2 shrink-0 rounded-full ${DOT[aggregate]}`} />
          {summary}
        </p>

        <dl className="m-0 mt-3 grid grid-cols-[auto_1fr] gap-x-4 gap-y-1.5 border-t border-line pt-3 text-xs">
          <dt className="text-muted">{t("status.version")}</dt>
          <dd data-testid="app-version" className="m-0 text-right font-mono text-fg">
            {data?.version ?? none}
          </dd>
          <dt className="text-muted">{t("status.commit")}</dt>
          <dd data-testid="git-sha" className="m-0 text-right font-mono text-fg">
            {data?.gitSha ?? none}
          </dd>
          <dt className="text-muted">{t("status.mode")}</dt>
          <dd data-testid="app-mode" className="m-0 text-right font-mono text-fg">
            {data?.mode ?? none}
          </dd>
        </dl>

        <ul
          aria-label={t("status.services")}
          className="m-0 mt-3 flex list-none flex-col gap-2 border-t border-line p-0 pt-3"
        >
          {rows.map((r) => (
            <Row key={r.id} id={r.id} label={t(r.key)} status={r.status} binding={r.binding} />
          ))}
        </ul>

        <p className="m-0 mt-3 text-pretty text-xs text-muted">{t("status.refreshNote")}</p>
      </PopoverContent>
    </Popover>
  );
}
