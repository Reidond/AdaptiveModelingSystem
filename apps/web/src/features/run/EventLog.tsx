import { useMemo, useState } from "react";
import type { RunEvent } from "../../../shared/api.ts";
import { useI18n } from "../../i18n/index.tsx";
import { Segmented } from "../../ui/Inputs.tsx";
import { Card } from "../../ui/Page.tsx";
import { EmptyState } from "../../ui/States.tsx";
import { clockOfTiming } from "./clock.ts";
import { resourceName } from "./names.ts";

type Tone = "info" | "ok" | "bad" | "warn" | "muted";

/** Event → localized one-line text. */
export function eventText(
  e: RunEvent,
  t: ReturnType<typeof useI18n>["t"],
  fmt: ReturnType<typeof useI18n>["fmt"],
): { text: string; tone: Tone } {
  switch (e.type) {
    case "run.queued":
      return {
        text: t("run.event.queued", { mode: t(`exec.${e.execution}`), max: e.maxIterations }),
        tone: "muted",
      };
    case "run.started":
      return {
        text: t("run.event.started", {
          c: e.complexity === null ? t("common.none") : fmt.fixed(e.complexity, 3),
          tier: e.tier
            ? t(`tier.${e.tier as "base" | "adaptive" | "intelligent"}`)
            : t("common.none"),
        }),
        tone: "info",
      };
    case "run.resumed":
      return { text: t("run.event.resumed", { k: e.fromIteration + 1 }), tone: "warn" };
    case "iteration.start":
      return {
        text: t("run.event.iterationStart", {
          k: e.iteration + 1,
          method: e.method,
          level: e.level,
          n: e.subtasks,
          h: fmt.sig(e.h, 3),
        }),
        tone: "info",
      };
    case "subtask.start":
      return {
        text: t("run.event.subtaskStart", {
          k: e.iteration + 1,
          id: e.subtaskId,
          res: resourceName(t, e.resource),
        }),
        tone: "muted",
      };
    case "subtask.end": {
      if (!e.ok) {
        return {
          text: t("run.event.subtaskFail", {
            k: e.iteration + 1,
            id: e.subtaskId,
            err: e.error ?? "",
          }),
          tone: "bad",
        };
      }
      const args = { k: e.iteration + 1, id: e.subtaskId, on: e.executedOn };
      // The event's own `timing` label decides what a duration may be called. Events stored before M3c carry none:
      // only the browser pool had a real clock then — a Worker's reading (≈ 0) is not a duration.
      const source = clockOfTiming(e.timing) ?? (e.executedOn === "browser" ? "browser" : null);
      if (e.wallMs === undefined || source === null || source === "work-model") {
        return { text: t("run.event.subtaskEndUntimed", args), tone: "muted" };
      }
      const ms = fmt.sig(e.wallMs, 3);
      const key =
        source === "edge-roundtrip"
          ? "run.event.subtaskEndRoundtrip"
          : source === "simulated"
            ? "run.event.subtaskEndSimulated"
            : "run.event.subtaskEnd";
      return { text: t(key, { ...args, ms }), tone: "muted" };
    }
    case "iteration.end": {
      const row = e.row as { error: number | null; criteriaMet: boolean };
      return {
        text: t(row.criteriaMet ? "run.event.iterationEndOk" : "run.event.iterationEnd", {
          k: e.iteration + 1,
          err: fmt.sci(row.error, 2),
        }),
        tone: row.criteriaMet ? "ok" : "info",
      };
    }
    case "strategy.change":
      return {
        text: t("run.event.strategyChange", { k: e.iteration + 1, changes: e.changes.join("; ") }),
        tone: "warn",
      };
    case "local.correction":
      return { text: e.message, tone: "warn" };
    case "browser.work":
      return {
        text: t("run.event.browserWork", { k: e.iteration + 1, n: e.tasks.length }),
        tone: "muted",
      };
    case "run.done":
      return {
        text: t("run.event.done", {
          n: e.iterations,
          outcome: t(`outcome.${e.outcome === "converged" ? "converged" : "max-iterations"}`),
        }),
        tone: e.outcome === "converged" ? "ok" : "warn",
      };
    case "run.failed":
      return { text: t("run.event.failed", { err: e.error }), tone: "bad" };
    case "run.cancelled":
      return { text: t("run.event.cancelled"), tone: "warn" };
    default:
      return { text: (e as { type: string }).type, tone: "muted" };
  }
}

const TONE: Record<Tone, string> = {
  info: "text-fg",
  ok: "text-ok",
  bad: "text-bad",
  warn: "text-warn",
  muted: "text-muted",
};

const isSubtask = (e: RunEvent): boolean =>
  e.type === "subtask.start" || e.type === "subtask.end" || e.type === "browser.work";

/** Live event log (newest at the bottom), with a filter that hides the high-volume subtask events. */
export function EventLog({
  events,
  warnings,
}: {
  events: readonly RunEvent[];
  warnings: readonly string[];
}) {
  const { t, fmt } = useI18n();
  const [filter, setFilter] = useState<"main" | "all">("main");
  const shown = useMemo(
    () => (filter === "all" ? events : events.filter((e) => !isSubtask(e))),
    [events, filter],
  );
  return (
    <Card
      title={t("run.events.title")}
      testId="event-log-card"
      actions={
        <Segmented
          label={t("run.events.filter")}
          hideLabel
          value={filter}
          onValueChange={setFilter}
          options={[
            { value: "main", label: t("run.events.main") },
            { value: "all", label: t("run.events.all", { n: events.length }) },
          ]}
          testId="event-filter"
        />
      }
    >
      {warnings.length > 0 && (
        <ul
          role="alert"
          className="mb-3 list-none space-y-1 rounded-lg bg-warn-soft p-3 text-sm text-warn"
        >
          {warnings.map((w) => (
            <li key={w}>{w}</li>
          ))}
        </ul>
      )}
      {shown.length === 0 ? (
        <EmptyState title={t("run.events.empty")} className="py-8" />
      ) : (
        <ol
          // biome-ignore lint/a11y/noNoninteractiveTabindex: a scrollable log must be keyboard-focusable (WCAG 2.1.1)
          tabIndex={0}
          aria-label={t("run.events.title")}
          data-testid="event-log"
          className="m-0 max-h-80 list-none space-y-1 overflow-auto rounded-lg bg-sunken p-3 font-mono text-xs leading-relaxed"
        >
          {shown.map((e) => {
            const { text, tone } = eventText(e, t, fmt);
            return (
              <li key={e.seq} className={`flex gap-3 ${TONE[tone]}`} data-event-type={e.type}>
                <span className="tnum w-20 shrink-0 text-muted">{fmt.time(e.ts)}</span>
                <span className="min-w-0 break-words">{text}</span>
              </li>
            );
          })}
        </ol>
      )}
    </Card>
  );
}
