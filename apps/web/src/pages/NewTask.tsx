import { keepPreviousData, useMutation, useQuery } from "@tanstack/react-query";
import { useEffect, useId, useMemo, useState } from "react";
import { useNavigate, useSearchParams } from "react-router";
import type { ExecutionMode, SolverMode } from "../../shared/api.ts";
import { Preview, PreviewProblems } from "../features/newtask/Preview.tsx";
import { type FieldErrors, type JsonSchema, SchemaForm } from "../features/newtask/SchemaForm.tsx";
import { useI18n } from "../i18n/index.tsx";
import { ApiError, api } from "../lib/api.ts";
import { defaultPoolSize } from "../runtime/pool.ts";
import { Badge } from "../ui/Badge.tsx";
import { Button } from "../ui/Button.tsx";
import { NumberField, Segmented, SliderField } from "../ui/Inputs.tsx";
import { Card, PageHeading } from "../ui/Page.tsx";
import { ErrorState, Skeleton } from "../ui/States.tsx";
import { notify } from "../ui/toast.tsx";
import { useTitle } from "./useTitle.ts";

type Json = Record<string, unknown>;

interface Draft {
  params: Json;
  /** log₁₀ of the tolerance ε. */
  epsLog: number;
  budgetS: number;
  weights: { alpha: number; beta: number; gamma: number };
}

const clamp = (x: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, x));

function useDebounced<T>(value: T, ms: number): T {
  const [v, setV] = useState(value);
  useEffect(() => {
    const id = setTimeout(() => setV(value), ms);
    return () => clearTimeout(id);
  }, [value, ms]);
  return v;
}

/** `/new` — problem + generated parameter form + priorities + live preview from /api/analyze and /api/decide. */
export function NewTask() {
  const { t, fmt, loc } = useI18n();
  useTitle(t("nav.newTask"));
  const radioGroup = useId();
  const navigate = useNavigate();
  const [search] = useSearchParams();
  const problems = useQuery({
    queryKey: ["problems"],
    queryFn: api.problems,
    staleTime: 3_600_000,
  });
  const fromId = search.get("from");
  const from = useQuery({
    queryKey: ["run", fromId],
    queryFn: () => api.run(fromId as string),
    enabled: !!fromId,
    staleTime: Infinity,
  });

  const [problemId, setProblemId] = useState(search.get("problem") ?? "P1");
  const [draft, setDraft] = useState<Draft | null>(null);
  /** The problem the current draft belongs to (a draft is only ever shown with its own problem). */
  const [draftFor, setDraftFor] = useState<string | null>(null);
  const [execution, setExecution] = useState<ExecutionMode>("edge");
  const [solver, setSolver] = useState<SolverMode>("real");
  const [maxIterations, setMaxIterations] = useState<number | null>(6);
  const entry = problems.data?.find((p) => p.id === problemId);
  const schema = entry?.paramSchema as JsonSchema | undefined;

  const defaults = (): Draft | null =>
    entry
      ? {
          params: structuredClone(entry.defaultSpec.params) as Json,
          epsLog: clamp(Math.log10(entry.defaultSpec.tolerance), -6, -1),
          budgetS: entry.defaultSpec.timeBudgetMs / 1000,
          weights: { ...entry.defaultSpec.objectives },
        }
      : null;

  // "Run again" (`?from=<run>`): copy the source run's spec and options and select *its* problem in the same step,
  // whatever order the run and the catalog arrive in. Default drafts wait for this (below), so they never win.
  const [appliedFrom, setAppliedFrom] = useState<string | null>(null);
  const src = from.data;
  useEffect(() => {
    if (!fromId || !src?.task.spec || appliedFrom === src.id) return;
    const s = src.task.spec;
    setAppliedFrom(src.id);
    setProblemId(src.problem);
    setDraftFor(src.problem);
    setDraft({
      params: structuredClone(s.params) as Json,
      epsLog: clamp(Math.log10(s.tolerance), -6, -1),
      budgetS: s.timeBudgetMs / 1000,
      weights: { ...s.objectives },
    });
    if (src.options) {
      setExecution(src.options.execution);
      setSolver(src.options.solver);
      setMaxIterations(src.options.maxIterations);
    }
  }, [fromId, src, appliedFrom]);

  // Default draft of the selected problem (initially, and whenever another problem is picked). While the source run
  // of a "Run again" is loading or about to be applied, defaults would be wrong, so they wait for it.
  const waitingForSource =
    !!fromId && (from.isPending || (!!src?.task.spec && appliedFrom !== src.id));
  useEffect(() => {
    if (!entry || waitingForSource || draftFor === entry.id) return;
    setDraft(defaults());
    setDraftFor(entry.id);
  }, [entry?.id, waitingForSource, draftFor]);

  const isP6 = problemId === "P6";
  const effectiveSolver: SolverMode = isP6 ? "demo" : solver;

  const spec = useMemo(
    () =>
      draft
        ? {
            problem: problemId,
            params: draft.params,
            tolerance: 10 ** draft.epsLog,
            timeBudgetMs: Math.round(draft.budgetS * 1000),
            objectives: draft.weights,
          }
        : null,
    [draft, problemId],
  );
  const workers = execution === "browser" ? defaultPoolSize() : undefined;
  const key = useDebounced(
    JSON.stringify({ spec, execution, solver: effectiveSolver, workers }),
    450,
  );
  const settled = useMemo(
    () =>
      JSON.parse(key) as {
        spec: Json | null;
        execution: ExecutionMode;
        solver: SolverMode;
        workers?: number;
      },
    [key],
  );
  const opts = {
    execution: settled.execution,
    solver: settled.solver,
    ...(settled.workers ? { workers: settled.workers } : {}),
  };
  const analyze = useQuery({
    queryKey: ["analyze", key],
    queryFn: () => api.analyze(settled.spec, opts),
    enabled: !!settled.spec,
    retry: false,
    placeholderData: keepPreviousData,
    staleTime: 60_000,
  });
  const decide = useQuery({
    queryKey: ["decide", key],
    queryFn: () => api.decide(settled.spec, { ...opts, top: 12 }),
    enabled: !!settled.spec && analyze.isSuccess,
    retry: false,
    placeholderData: keepPreviousData,
    staleTime: 60_000,
  });

  // Server validation messages next to their fields.
  const issues = useMemo(() => {
    const out: Record<string, string> = {};
    const e = analyze.error;
    if (e instanceof ApiError) for (const i of e.issues) out[i.path] = i.message;
    return out;
  }, [analyze.error]);
  const paramErrors = useMemo<FieldErrors>(() => {
    const out: FieldErrors = {};
    for (const [p, m] of Object.entries(issues)) if (p.startsWith("params.")) out[p.slice(7)] = m;
    return out;
  }, [issues]);

  /** A parameter field holds text that is not a valid value: what the form shows differs from `draft.params`. */
  const [formInvalid, setFormInvalid] = useState(false);
  const [startError, setStartError] = useState<unknown>(null);
  const start = useMutation({
    mutationFn: () =>
      api.createRun({
        spec,
        options: {
          execution,
          solver: effectiveSolver,
          maxIterations: maxIterations ?? 6,
          ...(draft ? { weights: draft.weights } : {}),
          ...(execution === "browser" ? { browserWorkers: defaultPoolSize() } : {}),
        },
      }),
    onMutate: () => setStartError(null),
    onSuccess: (created) =>
      navigate(`/runs/${created.id}`, { state: { execute: execution === "browser" } }),
    onError: (e) => {
      setStartError(e);
      notify(
        "error",
        t("newTask.start.failed"),
        e instanceof ApiError && e.code === "too_many_runs"
          ? t("newTask.start.tooMany")
          : undefined,
      );
    },
  });

  const blocked = !spec || formInvalid || analyze.isError || !analyze.data;
  const startButton = (
    <Button
      variant="primary"
      onClick={() => start.mutate()}
      disabled={blocked || start.isPending}
      data-testid="start-run"
    >
      {start.isPending ? t("newTask.starting") : t("newTask.start")}
    </Button>
  );

  const setWeight = (k: "alpha" | "beta" | "gamma", v: number) =>
    setDraft((d) => (d ? { ...d, weights: { ...d.weights, [k]: v } } : d));

  return (
    <>
      <PageHeading title={t("newTask.title")} lead={t("newTask.lead")} />

      {problems.isPending && (
        <div role="status" aria-label={t("common.loading")} className="grid gap-4 lg:grid-cols-2">
          <Skeleton className="h-96" />
          <Skeleton className="h-96" />
        </div>
      )}
      {problems.isError && (
        <ErrorState error={problems.error} onRetry={() => void problems.refetch()} />
      )}

      {problems.data && (
        <div className="grid items-start gap-4 lg:grid-cols-[minmax(0,1fr)_minmax(0,1fr)]">
          <div className="grid min-w-0 gap-4">
            <Card title={t("newTask.problem")} testId="problem-picker">
              <fieldset className="m-0 grid gap-2 border-0 p-0 sm:grid-cols-2">
                <legend className="sr-only">{t("newTask.problem")}</legend>
                {problems.data.map((p) => (
                  <label
                    key={p.id}
                    htmlFor={`${radioGroup}-${p.id}`}
                    className={`flex cursor-pointer items-start gap-3 rounded-lg border p-3 transition-[background-color,border-color] duration-150 has-[:focus-visible]:outline-2 has-[:focus-visible]:outline-offset-2 has-[:focus-visible]:outline-accent ${
                      p.id === problemId
                        ? "border-accent bg-accent-soft"
                        : "border-line hover:bg-sunken"
                    }`}
                  >
                    <input
                      id={`${radioGroup}-${p.id}`}
                      type="radio"
                      name={radioGroup}
                      value={p.id}
                      checked={p.id === problemId}
                      onChange={() => {
                        setProblemId(p.id);
                        setDraft(null);
                        setStartError(null);
                      }}
                      className="mt-1 accent-[var(--accent)]"
                    />
                    <span className="min-w-0">
                      <span className="font-mono text-sm font-semibold text-accent">{p.id}</span>{" "}
                      <span className="text-[15px] font-medium">{loc(p.name)}</span>
                    </span>
                  </label>
                ))}
              </fieldset>
              {entry && (
                <div className="mt-4 text-sm" data-testid="problem-info">
                  <p className="m-0 leading-relaxed text-muted">{loc(entry.description)}</p>
                  <p className="mb-0 mt-2 flex flex-wrap items-center gap-2 text-xs text-muted">
                    <Badge>{t("newTask.dimension", { d: entry.dimension })}</Badge>
                    <Badge>{t("newTask.thesisRef", { ref: entry.thesisRef })}</Badge>
                    <Badge>{entry.methods.join(", ")}</Badge>
                  </p>
                </div>
              )}
            </Card>

            <Card
              title={t("newTask.params")}
              subtitle={t("newTask.params.sub")}
              testId="params-form"
            >
              {schema && draft ? (
                <SchemaForm
                  key={problemId}
                  schema={schema}
                  value={draft.params}
                  onChange={(v) => setDraft((d) => (d ? { ...d, params: v } : d))}
                  errors={paramErrors}
                  onInvalidChange={setFormInvalid}
                />
              ) : (
                <Skeleton className="h-48" />
              )}
            </Card>

            <Card title={t("newTask.requirements")} testId="requirements">
              {draft ? (
                <div className="grid gap-x-6 gap-y-5 sm:grid-cols-2">
                  <SliderField
                    label={t("newTask.alpha")}
                    description={t("newTask.alpha.hint")}
                    value={draft.weights.alpha}
                    min={0}
                    max={2}
                    step={0.05}
                    display={fmt.fixed(draft.weights.alpha, 2)}
                    onValueChange={(v) => setWeight("alpha", v)}
                    testId="weight-alpha"
                    error={issues["objectives.alpha"]}
                  />
                  <SliderField
                    label={t("newTask.beta")}
                    description={t("newTask.beta.hint")}
                    value={draft.weights.beta}
                    min={0}
                    max={2}
                    step={0.05}
                    display={fmt.fixed(draft.weights.beta, 2)}
                    onValueChange={(v) => setWeight("beta", v)}
                    testId="weight-beta"
                  />
                  <SliderField
                    label={t("newTask.gamma")}
                    description={t("newTask.gamma.hint")}
                    value={draft.weights.gamma}
                    min={0}
                    max={2}
                    step={0.05}
                    display={fmt.fixed(draft.weights.gamma, 2)}
                    onValueChange={(v) => setWeight("gamma", v)}
                    testId="weight-gamma"
                  />
                  <SliderField
                    label={t("newTask.epsilon")}
                    description={t("newTask.epsilon.hint")}
                    value={draft.epsLog}
                    min={-6}
                    max={-1}
                    step={0.05}
                    display={`ε = ${fmt.sci(10 ** draft.epsLog, 1)}`}
                    onValueChange={(v) => setDraft((d) => (d ? { ...d, epsLog: v } : d))}
                    testId="tolerance"
                    error={issues.tolerance}
                  />
                  <NumberField
                    label={t("newTask.budget")}
                    description={t("newTask.budget.hint")}
                    value={draft.budgetS}
                    min={0.1}
                    max={3600}
                    step={1}
                    suffix={t("unit.s")}
                    onValueChange={(v) =>
                      v !== null && setDraft((d) => (d ? { ...d, budgetS: v } : d))
                    }
                    testId="time-budget"
                    error={issues.timeBudgetMs}
                    decreaseLabel={t("newTask.decrease")}
                    increaseLabel={t("newTask.increase")}
                  />
                  <NumberField
                    label={t("newTask.maxIterations")}
                    description={t("newTask.maxIterations.hint")}
                    value={maxIterations}
                    min={1}
                    max={12}
                    step={1}
                    onValueChange={setMaxIterations}
                    testId="max-iterations"
                    decreaseLabel={t("newTask.decrease")}
                    increaseLabel={t("newTask.increase")}
                  />
                  <div className="sm:col-span-2">
                    <Segmented
                      label={t("newTask.execution")}
                      value={execution}
                      onValueChange={setExecution}
                      testId="execution-mode"
                      options={[
                        { value: "edge", label: t("newTask.exec.edge"), hint: t("exec.edge") },
                        {
                          value: "browser",
                          label: t("newTask.exec.browser"),
                          hint: t("exec.browser"),
                        },
                      ]}
                    />
                    <p className="mb-0 mt-2 text-xs text-muted">
                      {execution === "browser"
                        ? t("newTask.exec.browser.hint", { n: defaultPoolSize() })
                        : t("newTask.exec.edge.hint")}
                    </p>
                  </div>
                  <div className="sm:col-span-2">
                    <Segmented
                      label={t("newTask.solver")}
                      value={effectiveSolver}
                      onValueChange={setSolver}
                      testId="solver-mode"
                      options={[
                        {
                          value: "real",
                          label: t("solver.real"),
                          hint: t("newTask.solver.real.hint"),
                        },
                        {
                          value: "demo",
                          label: t("solver.demo"),
                          hint: t("newTask.solver.demo.hint"),
                        },
                      ]}
                    />
                    <p className="mb-0 mt-2 text-xs text-muted">
                      {isP6
                        ? t("newTask.solver.p6")
                        : effectiveSolver === "demo"
                          ? t("newTask.solver.demo.hint")
                          : t("newTask.solver.real.hint")}
                    </p>
                  </div>
                </div>
              ) : (
                <Skeleton className="h-48" />
              )}
            </Card>

            <div className="flex flex-wrap items-center gap-3">
              {startButton}
              <span className="text-xs text-muted" role="status" data-testid="start-hint">
                {formInvalid
                  ? t("newTask.start.invalidField")
                  : blocked && analyze.isError
                    ? t("newTask.start.blocked")
                    : t("newTask.start.hint")}
              </span>
            </div>
            {startError != null && <PreviewProblems error={startError} />}
          </div>

          <div className="min-w-0">
            <Preview analyze={analyze} decide={decide} />
          </div>
        </div>
      )}
    </>
  );
}
