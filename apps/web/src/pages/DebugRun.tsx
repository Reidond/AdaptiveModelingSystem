import type { IterationRow } from "@ams/core";
import { useEffect, useMemo, useRef, useState } from "react";
import type { RunEvent } from "../../shared/api.ts";
import { Card, PageHeading } from "../components/ui.tsx";
import { useI18n } from "../i18n/index.tsx";
import { defaultPoolSize } from "../runtime/pool.ts";
import { RunClient } from "../runtime/run-client.ts";
import { Button } from "../ui/Button.tsx";
import { FieldGrid, NumberField, Segmented, TextAreaField } from "../ui/Inputs.tsx";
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
  return (
    <>
      <PageHeading title={t("debug.title")} lead={t("debug.lead")} />
      <div className="grid gap-4 lg:grid-cols-2">
        <Card title={t("debug.setup")}>
          <FieldGrid columns={2}>
            <TextAreaField
              className="sm:col-span-2"
              label={t("debug.spec")}
              testId="debug-spec"
              mono
              value={specText}
              onValueChange={setSpecText}
            />
            <Segmented<"edge" | "browser">
              className="sm:col-span-2"
              label={t("debug.execution")}
              testId="debug-execution"
              value={execution}
              onValueChange={setExecution}
              options={[
                { value: "edge", label: t("debug.edge") },
                { value: "browser", label: t("debug.browser") },
              ]}
            />
            <Segmented<"real" | "demo">
              className="sm:col-span-2"
              label={t("debug.solver")}
              testId="debug-solver"
              value={solver}
              onValueChange={setSolver}
              options={[
                { value: "real", label: t("debug.real") },
                { value: "demo", label: t("debug.demo") },
              ]}
            />
            <NumberField
              label={t("debug.maxIterations")}
              testId="debug-max-iterations"
              value={maxIterations}
              min={1}
              max={12}
              step={1}
              onValueChange={(v) => v !== null && setMaxIterations(v)}
              decreaseLabel={t("debug.decrease")}
              increaseLabel={t("debug.increase")}
            />
          </FieldGrid>
          <div className="mt-4 flex flex-wrap gap-3">
            <Button variant="primary" disabled={busy} onClick={() => void start()}>
              {t("debug.start")}
            </Button>
            <Button
              disabled={!busy || !runId}
              onClick={() => runId && void client.current?.cancel(runId)}
            >
              {t("debug.cancel")}
            </Button>
          </div>
          {error && (
            <p role="alert" className="mb-0 mt-3 text-sm text-bad">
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
