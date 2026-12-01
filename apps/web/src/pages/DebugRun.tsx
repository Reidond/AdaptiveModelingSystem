import type { IterationRow } from "@ams/core";
import { useEffect, useMemo, useRef, useState } from "react";
import type { RunEvent } from "../../shared/api.ts";
import { Card, PageHeading } from "../components/ui.tsx";
import { useI18n } from "../i18n/index.tsx";
import { defaultPoolSize } from "../runtime/pool.ts";
import { RunClient } from "../runtime/run-client.ts";
import { useTitle } from "./useTitle.ts";

const DEFAULT_SPEC = JSON.stringify({ problem: "P1", tolerance: 0.02 }, null, 2);

/** Developer page: start a run in either execution mode and watch its events (`/debug/run`). */
export function DebugRun() {
  const { t } = useI18n();
  useTitle(t("debug.title"));
  const [specText, setSpecText] = useState(DEFAULT_SPEC);
  const [execution, setExecution] = useState<"edge" | "browser">("edge");
  const [solver, setSolver] = useState<"real" | "demo">("real");
  const [maxIterations, setMaxIterations] = useState(6);
  const [status, setStatus] = useState<string>("idle");
  const [runId, setRunId] = useState<string | null>(null);
  const [events, setEvents] = useState<string[]>([]);
  const [rows, setRows] = useState<IterationRow[]>([]);
  const [error, setError] = useState<string | null>(null);
  const client = useRef<RunClient | null>(null);
  const poolSize = useMemo(() => defaultPoolSize(), []);

  useEffect(() => () => client.current?.dispose(), []);

  const log = (line: string) => setEvents((prev) => [...prev.slice(-400), line]);

  async function start() {
    setError(null);
    let spec: unknown;
    try {
      spec = JSON.parse(specText);
    } catch {
      setError(t("debug.invalidJson"));
      return;
    }
    client.current?.dispose();
    const c = new RunClient();
    client.current = c;
    setEvents([]);
    setRows([]);
    setStatus("queued");
    try {
      const created = await c.create(spec as never, {
        execution,
        solver,
        maxIterations,
        ...(execution === "browser" ? { browserWorkers: poolSize } : {}),
      });
      setRunId(created.id);
      await c.watch(
        created.id,
        (e) => {
          if (e.type === "hello") return;
          const ev = e as RunEvent;
          log(`#${ev.seq} ${ev.type}${"iteration" in ev ? ` k=${ev.iteration}` : ""}`);
          if (ev.type === "iteration.end") setRows((prev) => [...prev, ev.row as IterationRow]);
          if (ev.type === "run.started") setStatus("running");
          if (ev.type === "iteration.start") setStatus("iterating");
          if (ev.type === "run.done") setStatus("succeeded");
          if (ev.type === "run.failed") setStatus("failed");
          if (ev.type === "run.cancelled") setStatus("cancelled");
        },
        {
          onWarning: (m) => log(`! ${m}`),
          ...(execution === "browser"
            ? { execute: { spec: spec as never, solver, poolSize } }
            : {}),
        },
      );
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
      setStatus("failed");
    }
  }

  const busy = ["queued", "running", "iterating"].includes(status);
  const field =
    "rounded-md border border-line bg-surface px-2 py-1.5 text-sm text-fg focus-visible:outline-2 focus-visible:outline-accent";
  return (
    <>
      <PageHeading title={t("debug.title")} lead={t("debug.lead")} />
      <div className="grid gap-4 lg:grid-cols-2">
        <Card title={t("debug.spec")}>
          <textarea
            aria-label={t("debug.spec")}
            className={`${field} h-48 w-full font-mono`}
            value={specText}
            onChange={(e) => setSpecText(e.target.value)}
          />
          <div className="mt-3 flex flex-wrap items-end gap-4">
            <label className="flex flex-col gap-1 text-sm">
              {t("debug.execution")}
              <select
                className={field}
                value={execution}
                onChange={(e) => setExecution(e.target.value as "edge" | "browser")}
              >
                <option value="edge">{t("debug.edge")}</option>
                <option value="browser">{t("debug.browser")}</option>
              </select>
            </label>
            <label className="flex flex-col gap-1 text-sm">
              {t("debug.solver")}
              <select
                className={field}
                value={solver}
                onChange={(e) => setSolver(e.target.value as "real" | "demo")}
              >
                <option value="real">{t("debug.real")}</option>
                <option value="demo">{t("debug.demo")}</option>
              </select>
            </label>
            <label className="flex flex-col gap-1 text-sm">
              {t("debug.maxIterations")}
              <input
                type="number"
                min={1}
                max={12}
                className={`${field} w-20`}
                value={maxIterations}
                onChange={(e) => setMaxIterations(Number(e.target.value))}
              />
            </label>
            <button
              type="button"
              className="rounded-md bg-accent px-4 py-2 text-sm font-semibold text-accent-fg disabled:opacity-50"
              disabled={busy}
              onClick={() => void start()}
            >
              {t("debug.start")}
            </button>
            <button
              type="button"
              className="rounded-md border border-line px-4 py-2 text-sm"
              disabled={!busy || !runId}
              onClick={() => runId && void client.current?.cancel(runId)}
            >
              {t("debug.cancel")}
            </button>
          </div>
          {error && (
            <p role="alert" className="mt-3 text-sm text-bad">
              {error}
            </p>
          )}
        </Card>
        <Card title={t("debug.status")}>
          <dl className="m-0 grid grid-cols-[auto_minmax(0,1fr)] gap-x-4 gap-y-2 text-sm">
            <dt className="text-muted">{t("debug.status")}</dt>
            <dd className="m-0 font-mono" data-testid="run-status">
              {status === "idle" ? t("debug.idle") : status}
            </dd>
            <dt className="text-muted">{t("debug.runId")}</dt>
            <dd className="m-0 break-all font-mono" data-testid="run-id">
              {runId ?? t("common.none")}
            </dd>
            <dt className="text-muted">{t("debug.pool")}</dt>
            <dd className="m-0 font-mono">{t("debug.poolValue", { n: poolSize })}</dd>
          </dl>
        </Card>
      </div>
      <Card title={t("debug.iterations")} className="mt-4">
        <div className="overflow-x-auto">
          <table className="w-full text-left text-sm" data-testid="iteration-rows">
            <thead className="text-muted">
              <tr>
                {(
                  [
                    "debug.colIteration",
                    "debug.colMethod",
                    "debug.colLevel",
                    "debug.colSubtasks",
                    "debug.colError",
                    "debug.colTime",
                    "debug.colWall",
                    "debug.colRatio",
                    "debug.colCorrection",
                    "debug.colMet",
                  ] as const
                ).map((k) => (
                  <th key={k} className="pr-3 font-medium">
                    {t(k)}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody className="font-mono">
              {rows.map((r) => (
                <tr key={r.iteration} data-testid="iteration-row">
                  <td className="pr-3">{r.iteration}</td>
                  <td className="pr-3">{r.method}</td>
                  <td className="pr-3">{r.level}</td>
                  <td className="pr-3">{r.subtasks}</td>
                  <td className="pr-3">{r.error === null ? "—" : r.error.toExponential(2)}</td>
                  <td className="pr-3">{r.timeMs === null ? "—" : r.timeMs.toFixed(2)}</td>
                  <td className="pr-3">{r.execution ? r.execution.wallMs.toFixed(1) : "—"}</td>
                  <td className="pr-3">{r.ratio.error.toFixed(2)}</td>
                  <td className="pr-3">{r.correction}</td>
                  <td className="pr-3">{r.criteriaMet ? "✓" : "✗"}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </Card>
      <Card title={t("debug.events")} className="mt-4">
        <pre
          className="m-0 max-h-72 overflow-auto text-xs leading-relaxed"
          data-testid="event-log"
          aria-live="off"
        >
          {events.join("\n")}
        </pre>
      </Card>
    </>
  );
}
