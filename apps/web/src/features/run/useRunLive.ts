import type { IterationRow } from "@ams/core";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect, useRef, useState } from "react";
import type { IterationsResponse, RunDetail, RunEvent } from "../../../shared/api.ts";
import { useI18n } from "../../i18n/index.tsx";
import { api } from "../../lib/api.ts";
import { notify } from "../../ui/toast.tsx";
import { isLive, upsertRow } from "./derive.ts";

const MAX_EVENTS = 1500;

/** Events that change what the cards/charts show: refetch the run detail. */
const REFRESH_ON = new Set([
  "run.started",
  "iteration.end",
  "strategy.change",
  "run.done",
  "run.failed",
  "run.cancelled",
]);

export interface RunLive {
  run: ReturnType<typeof useQuery<RunDetail>>;
  rows: IterationRow[];
  events: RunEvent[];
  /** WebSocket attached (live runs only). */
  connected: boolean;
  /** Warnings from the browser pool (a result could not be delivered …). */
  warnings: string[];
}

/**
 * One run, live: run detail + iteration rows from HTTP, kept current by the run's WebSocket event
 * stream. For `execute` (the tab that created a browser-mode run) it also drives the Web Worker pool.
 * Terminal runs never open a socket.
 */
export function useRunLive(id: string | undefined, opts: { execute?: boolean } = {}): RunLive {
  const { t } = useI18n();
  const tRef = useRef(t);
  tRef.current = t;
  const qc = useQueryClient();
  const mountedAt = useRef(Date.now());
  const [wsEvents, setWsEvents] = useState<RunEvent[]>([]);
  const [connected, setConnected] = useState(false);
  const [warnings, setWarnings] = useState<string[]>([]);

  const run = useQuery({
    queryKey: ["run", id],
    queryFn: () => api.run(id as string),
    enabled: !!id,
    // Fallback to the socket (dropped connections, proxies): a slow poll while the run is live.
    refetchInterval: (q) => (isLive(q.state.data?.status) ? 4000 : false),
    staleTime: 0,
  });
  const iterations = useQuery({
    queryKey: ["run", id, "iterations"],
    queryFn: () => api.iterations(id as string),
    enabled: !!id,
    refetchInterval: () => (isLive(qc.getQueryData<RunDetail>(["run", id])?.status) ? 6000 : false),
    staleTime: 0,
  });
  const terminal = !!run.data && !isLive(run.data.status);
  const httpEvents = useQuery({
    queryKey: ["run", id, "events"],
    queryFn: () => api.runEvents(id as string),
    enabled: !!id && terminal,
    staleTime: Infinity,
  });

  const status = run.data?.status;
  const live = isLive(status);
  const execute = opts.execute === true;
  const spec = run.data?.task.spec ?? null;
  const solver = run.data?.solver ?? "real";
  const workers = run.data?.options?.browserWorkers;

  // The socket is (re)opened per run / liveness only (see the dependency note below).
  useEffect(() => {
    if (!id || !live) return;
    let disposed = false;
    let client: { dispose(): void } | undefined;
    setWsEvents([]);
    void (async () => {
      const { RunClient } = await import("../../runtime/run-client.ts");
      if (disposed) return;
      const c = new RunClient();
      client = c;
      setConnected(true);
      const onEvent = (e: { type: string }) => {
        if (e.type === "hello") return;
        const ev = e as RunEvent;
        setWsEvents((prev) => {
          const next = [...prev, ev];
          return next.length > MAX_EVENTS ? next.slice(-MAX_EVENTS) : next;
        });
        if (ev.type === "iteration.end") {
          const row = ev.row as IterationRow;
          qc.setQueryData<IterationsResponse>(["run", id, "iterations"], (old) => ({
            runId: id,
            status: old?.status ?? "iterating",
            iterations: upsertRow(old?.iterations ?? [], row),
          }));
        }
        if (REFRESH_ON.has(ev.type))
          void qc.invalidateQueries({ queryKey: ["run", id], exact: true });
        // Toasts only for events that happen while this page is open (the socket replays history first).
        if (ev.ts >= mountedAt.current - 1500) toastFor(ev, tRef.current);
        if (ev.type === "run.done" || ev.type === "run.failed" || ev.type === "run.cancelled") {
          void qc.invalidateQueries({ queryKey: ["run", id] });
          void qc.invalidateQueries({ queryKey: ["runs"] });
        }
      };
      try {
        await c.watch(id, onEvent as never, {
          onWarning: (m) => setWarnings((w) => [...w.slice(-9), m]),
          ...(execute && spec
            ? {
                execute: {
                  spec: spec as never,
                  solver,
                  ...(workers ? { poolSize: workers } : {}),
                },
              }
            : {}),
        });
      } catch {
        /* stream lost: the slow HTTP poll keeps the page current */
      } finally {
        if (!disposed) setConnected(false);
      }
    })();
    return () => {
      disposed = true;
      client?.dispose();
      setConnected(false);
    };
    // `spec` is stable for a run; including it would reopen the socket when the detail refetches.
  }, [id, live, execute, !!spec]);

  return {
    run,
    rows: iterations.data?.iterations ?? [],
    events: httpEvents.data?.events ?? wsEvents,
    connected,
    warnings,
  };
}

function toastFor(ev: RunEvent, t: ReturnType<typeof useI18n>["t"]): void {
  switch (ev.type) {
    case "strategy.change":
      notify(
        "info",
        t("run.toast.strategyChange", { k: ev.iteration + 1 }),
        ev.changes.join("; ") || undefined,
      );
      break;
    case "local.correction":
      notify("info", t("run.toast.localCorrection", { k: ev.iteration + 1 }), ev.message);
      break;
    case "run.resumed":
      notify(
        "warning",
        t("run.toast.resumed"),
        t("run.toast.resumedBody", { k: ev.fromIteration + 1 }),
      );
      break;
    case "run.done":
      notify(
        ev.outcome === "converged" ? "success" : "warning",
        t("run.toast.done"),
        t(`outcome.${ev.outcome === "converged" ? "converged" : "max-iterations"}`),
      );
      break;
    case "run.failed":
      notify("error", t("run.toast.failed"), ev.error);
      break;
    case "run.cancelled":
      notify("warning", t("run.toast.cancelled"));
      break;
    default:
      break;
  }
}
