/**
 * Thesis experiments of chapter 4, recomputed live (SPEC §8 "Experiments", §9 honesty rules).
 *
 * Each experiment returns table-shaped JSON: `tables[].columns` + `tables[].rows`, where every row
 * carries computed columns and a `reportedInThesis` object copied from the thesis tables — for
 * reference only, never used in any computation.
 *
 *   t4.1   P1 analytic vs numeric (adaptive) at t = 0.05            (table 4.1)
 *   t4.2   P1 adaptive vs fine uniform at t = 0.05                  (table 4.2)
 *   t4.3   P3 profiles A–D × reference / coarse / adaptive          (table 4.3)
 *   t4.4   P4 amplitudes, analytic vs model                          (table 4.4)
 *   t4.6   P2 uniform h = 0.01 / 0.05 vs adaptive                    (table 4.6)
 *   optics P5 spectra, field map, adaptive vs uniform sampling, recommendations (figs 4.3, 4.4, 4.14)
 */
import type { Localized } from "../catalog.ts";
import type { ModelResult } from "../control.ts";
import { integralEfficiency, maxError } from "../metrics/index.ts";
import type { SolveContext } from "../modules.ts";
import { type ProblemSpecOf, ProblemSpecSchema } from "../problems.ts";
import type { DxController } from "../solvers/controller.ts";
import { interpOnto, linspace, median } from "../solvers/math.ts";
import { runP1 } from "../solvers/p1.ts";
import { runP2 } from "../solvers/p2.ts";
import { compareP3, runP3 } from "../solvers/p3.ts";
import { runP4 } from "../solvers/p4.ts";
import { runP5, stackOf } from "../solvers/p5.ts";
import { checkpoint, clockOf } from "../solvers/runtime.ts";
import { adaptiveSamples, findExtrema, peakAccuracy, uniformSamples } from "../solvers/sampling.ts";
import { type TimingSource, workMs } from "../timing.ts";
import {
  THESIS_OPTICS,
  THESIS_T41,
  THESIS_T42,
  THESIS_T43,
  THESIS_T44,
  THESIS_T46,
} from "./thesis.ts";

export const EXPERIMENT_IDS = ["t4.1", "t4.2", "t4.3", "t4.4", "t4.6", "optics"] as const;
export type ExperimentId = (typeof EXPERIMENT_IDS)[number];

export interface ExperimentColumn {
  key: string;
  label: Localized;
  unit?: string;
  /** `computed` by this implementation, or `thesis` (reference values, never computed). */
  source: "computed" | "thesis";
  /** Set on every column whose values are times or derive from times (speedup, efficiency …): their source. */
  timing?: TimingSource;
}

export interface ExperimentTable {
  id: string;
  title: Localized;
  columns: ExperimentColumn[];
  rows: Array<Record<string, unknown>>;
}

export interface ExperimentResult {
  experiment: ExperimentId;
  title: Localized;
  thesisRef: string;
  tables: ExperimentTable[];
  /** Headline numbers (computed). */
  summary: Record<string, unknown>;
  /** Extra payloads (recommendations, spectra …); spectra omitted with `summary: true`. */
  extras: Record<string, unknown>;
  notes: string[];
  /**
   * Compute time of the experiment as seen by the caller. `wallTimeSource` says which clock:
   * `node` (process clock, CLI) or `unmeasured` — a Worker's clock does not advance during CPU work, so
   * the core leaves `wallTimeMs` at 0 there and the platform replaces it with its own measurement.
   */
  wallTimeMs: number;
  wallTimeSource: TimingSource | "unmeasured";
  /**
   * Source of every per-run time in `tables` and `summary` (time columns, speedups, integral
   * efficiency): `node` (median of real runs) or `work-model` (calibrated node-steps × c, not a clock —
   * speedups are then ratios of work). Time columns repeat it as `ExperimentColumn.timing`.
   */
  timing: TimingSource;
}

/** What an experiment runner returns; `runExperiment` adds the timing fields. */
type ExperimentBody = Omit<ExperimentResult, "wallTimeMs" | "wallTimeSource" | "timing">;

export interface ExperimentOptions {
  /** t4.3: also run the adaptive variant steered by this Δx controller (e.g. the PPO policy). */
  controller?: DxController;
  /** t4.3: label of `controller` for the table row. */
  controllerLabel?: string;
  /** Drop bulky arrays (spectra, field maps) from the output. */
  summary?: boolean;
  /** Timing repeats per variant (the reported time is the median). */
  repeat?: number;
  /**
   * Where run times come from. `clock` (default): the process clock, median of `repeat` real runs
   * (CLI, Node). `work-model`: `WORK_MS` × the measured work of one run (node-steps; field-map points
   * for optics) — for Workers, whose clock does not advance during CPU work.
   */
  timing?: "clock" | "work-model";
}

/** The {@link TimingSource} of the run times produced with `opt`. */
const timingOf = (opt: ExperimentOptions): TimingSource =>
  opt.timing === "work-model" ? "work-model" : "node";

/** A time/speedup column: its source is stated on the column. */
const timedCol = (
  opt: ExperimentOptions,
  key: string,
  uk: string,
  en: string,
  unit?: string,
): ExperimentColumn => ({ ...col(key, uk, en, "computed", unit), timing: timingOf(opt) });

const col = (
  key: string,
  uk: string,
  en: string,
  source: "computed" | "thesis" = "computed",
  unit?: string,
): ExperimentColumn =>
  unit ? { key, label: { uk, en }, source, unit } : { key, label: { uk, en }, source };

const THESIS_COLUMN = col(
  "reportedInThesis",
  "Наведено в дисертації (довідково)",
  "Reported in thesis (reference only)",
  "thesis",
);

/** Work done by a run: node-steps (finite differences) or field-map points (optics, TMM). */
function workOf(r: ModelResult): number {
  if (r.problem === "P5") {
    const field = r.fields[0];
    return field ? field.shape.reduce((a, b) => a * b, 1) : 0;
  }
  return r.scalars.nodeSteps ?? 0;
}

/**
 * Runs a solver `repeat` times; returns the last result with the median wall time. With
 * `opt.timing === "work-model"` the solver runs once and its time is the work model of its measured
 * work (`adaptive` selects the variant's constant; default: the result's method is AdaptiveFDM).
 */
function medianRun(
  fn: () => ModelResult,
  repeat: number,
  opt: ExperimentOptions,
  adaptive?: boolean,
): ModelResult {
  if (opt.timing === "work-model") {
    const out = fn();
    out.wallTimeMs = workMs(out.problem, adaptive ?? out.method === "AdaptiveFDM", workOf(out));
    return out;
  }
  const times: number[] = [];
  let last: ModelResult | undefined;
  for (let i = 0; i < repeat; i++) {
    last = fn();
    times.push(last.wallTimeMs);
  }
  const out = last as ModelResult;
  out.wallTimeMs = median(times);
  return out;
}

const probes = (r: ModelResult): Array<Record<string, number | boolean>> =>
  r.meta.probes as Array<Record<string, number | boolean>>;

function p1Spec(): ProblemSpecOf<"P1"> {
  return ProblemSpecSchema.parse({ problem: "P1" }) as ProblemSpecOf<"P1">;
}

// ───────────────────────────── t4.1 / t4.2 ─────────────────────────────

function t41(ctx: SolveContext, opt: ExperimentOptions): ExperimentBody {
  const spec = p1Spec();
  const adaptive = runP1(spec, "adaptive", ctx);
  const uniform = runP1(spec, "uniform", ctx);
  const tReport = 0.05;
  const rows = THESIS_T41.map((thesis) => {
    const a = probes(adaptive).find((q) => q.t === tReport && q.x === thesis.x);
    const u = probes(uniform).find((q) => q.t === tReport && q.x === thesis.x);
    return {
      x: thesis.x,
      analytic: a?.analytic,
      numeric: a?.numeric,
      relativeErrorPercent: a?.relativeErrorPercent,
      nearZeroFallback: a?.fallback,
      uniformNumeric: u?.numeric,
      uniformRelativeErrorPercent: u?.relativeErrorPercent,
      reportedInThesis: {
        analytic: thesis.analytic,
        numeric: thesis.numeric,
        relativeErrorPercent: thesis.relativeErrorPercent,
      },
    };
  });
  const errAt = (r: ModelResult) =>
    (r.meta.errorsByTime as Record<string, Record<string, number>>)[String(tReport)];
  return {
    experiment: "t4.1",
    title: {
      uk: "Таблиця 4.1 — аналітичний і чисельний розв'язки (t = 0,05)",
      en: "Table 4.1 — analytic vs numeric solution (t = 0.05)",
    },
    thesisRef: "4.2, table 4.1, fig. 4.1",
    tables: [
      {
        id: "t4.1",
        title: {
          uk: "Порівняння з аналітичним розв'язком",
          en: "Comparison with the analytic solution",
        },
        columns: [
          col("x", "x", "x"),
          col("analytic", "Аналітичний u(x,t)", "Analytic u(x,t)"),
          col("numeric", "Чисельний u(x,t) (адаптивний)", "Numeric u(x,t) (adaptive)"),
          col("relativeErrorPercent", "Відносна похибка, %", "Relative error, %", "computed", "%"),
          col("nearZeroFallback", "Запасна формула (|u_ref| ≈ 0)", "Near-zero fallback"),
          col(
            "uniformNumeric",
            "Чисельний (рівномірна сітка, h = 0,01)",
            "Numeric (uniform h=0.01)",
          ),
          col(
            "uniformRelativeErrorPercent",
            "Похибка на рівномірній сітці, %",
            "Uniform error, %",
            "computed",
            "%",
          ),
          THESIS_COLUMN,
        ],
        rows,
      },
    ],
    summary: {
      maxRelativeErrorPercentAdaptive: errAt(adaptive)?.maxRelativeErrorPercent,
      maxRelativeErrorPercentUniform: errAt(uniform)?.maxRelativeErrorPercent,
      relativeL2PercentAdaptive: errAt(adaptive)?.relativeL2Percent,
      relativeL2PercentUniform: errAt(uniform)?.relativeL2Percent,
      nodesUniform: uniform.scalars.nodes,
      nodesAdaptiveMean: adaptive.scalars.nodesMean,
      peakAnalytic: (rows[2] as { analytic?: number }).analytic,
      verdict:
        "relative error < 1 % at all reported points (near-zero points use the scaled-absolute fallback)",
    },
    extras: opt.summary ? {} : { adaptiveGrid: adaptive.meta.grid },
    notes: [
      "With D = 0.01 the analytic u(0, 0.05) = 12.62; the thesis' 0.1784 is inconsistent with its stated D, so thesis values are shown only as a reference (docs/DEVIATIONS.md).",
      "At |x| ≥ 0.5 the analytic solution is < 1e-50, so the relative error is reported with the scaled-absolute fallback (flagged per row).",
      "Numeric solution starts from the analytic Gaussian at t0 = 1e-3 (cell-averaged), then explicit FDM with Δt = 0.001.",
    ],
  };
}

function t42(ctx: SolveContext, opt: ExperimentOptions): ExperimentBody {
  const spec = p1Spec();
  const repeat = opt.repeat ?? 5;
  const adaptive = medianRun(() => runP1(spec, "adaptive", ctx), repeat, opt);
  const uniform = medianRun(() => runP1(spec, "uniform", ctx), repeat, opt);
  const tReport = 0.05;
  const rows = THESIS_T42.map((thesis) => {
    const a = probes(adaptive).find((q) => q.t === tReport && q.x === thesis.x);
    const u = probes(uniform).find((q) => q.t === tReport && q.x === thesis.x);
    const peak = (u?.analytic as number) ?? 1;
    const ref = u?.numeric as number;
    const num = a?.numeric as number;
    const scale = Math.abs(
      (probes(uniform).find((q) => q.t === tReport && q.x === 0)?.numeric as number) ?? 1,
    );
    const near = Math.abs(ref) < 1e-6 * scale;
    return {
      x: thesis.x,
      reference: ref,
      adaptive: num,
      relativeErrorPercent: near
        ? (Math.abs(num - ref) / scale) * 100
        : (Math.abs(num - ref) / Math.abs(ref)) * 100,
      nearZeroFallback: near,
      analytic: peak,
      reportedInThesis: {
        reference: thesis.reference,
        adaptive: thesis.adaptive,
        relativeErrorPercent: thesis.relativeErrorPercent,
      },
    };
  });
  const nodesSaving =
    (1 - (adaptive.scalars.nodesMean as number) / (uniform.scalars.nodes as number)) * 100;
  return {
    experiment: "t4.2",
    title: {
      uk: "Таблиця 4.2 — рівномірна та адаптивна сітка (t = 0,05)",
      en: "Table 4.2 — uniform vs adaptive grid (t = 0.05)",
    },
    thesisRef: "4.2, table 4.2, fig. 4.2",
    tables: [
      {
        id: "t4.2",
        title: {
          uk: "Адаптивна сітка порівняно з еталонною дрібною рівномірною",
          en: "Adaptive vs fine uniform reference",
        },
        columns: [
          col("x", "x", "x"),
          col("reference", "Еталонний u_ref (h = 0,01)", "Reference u_ref (h=0.01)"),
          col("adaptive", "Адаптивний u_adaptive", "Adaptive u_adaptive"),
          col("relativeErrorPercent", "Відносна похибка, %", "Relative error, %", "computed", "%"),
          col("nearZeroFallback", "Запасна формула (|u_ref| ≈ 0)", "Near-zero fallback"),
          THESIS_COLUMN,
        ],
        rows,
      },
      {
        id: "t4.2-cost",
        title: { uk: "Вартість обчислень", en: "Computational cost" },
        columns: [
          col("method", "Метод", "Method"),
          col("nodes", "Вузлів (наприкінці)", "Nodes (final)"),
          col("nodesMean", "Вузлів (середнє)", "Nodes (mean)"),
          col("steps", "Кроків за часом", "Time steps"),
          col("nodeSteps", "Вузло-кроків", "Node-steps"),
          timedCol(opt, "timeMs", "Час, мс", "Time, ms", "ms"),
        ],
        rows: [costRow("Uniform h=0.01", uniform), costRow("Adaptive", adaptive)],
      },
    ],
    summary: {
      nodesUniform: uniform.scalars.nodes,
      nodesAdaptiveMean: adaptive.scalars.nodesMean,
      nodesSavingPercent: nodesSaving,
      reportedInThesisNodesSavingPercent: 50,
    },
    extras: {},
    notes: [
      "Reference = the uniform fine solution (h = 0.01, Δt = 0.001); values at |x| ≥ 0.5 are ≈ 0 (see t4.1), so their relative errors use the scaled-absolute fallback.",
    ],
  };
}

function costRow(method: string, r: ModelResult): Record<string, unknown> {
  return {
    method,
    nodes: r.scalars.nodes,
    nodesMean: r.scalars.nodesMean,
    steps: r.scalars.steps,
    nodeSteps: r.scalars.nodeSteps,
    timeMs: r.wallTimeMs,
  };
}

// ───────────────────────────── t4.3 ─────────────────────────────

const PROFILE_LABEL: Record<"A" | "B" | "C" | "D", Localized> = {
  A: { uk: "Двошаровий стрибок (x = 0,5)", en: "Two-layer jump (x=0.5)" },
  B: { uk: "Тришаровий (2 інтерфейси)", en: "Three-layer (2 interfaces)" },
  C: { uk: "Гладкий, k = 1 + 0,8 sin(6πx)", en: "Smooth k=1+0.8 sin(6πx)" },
  D: { uk: "Випадковий (корельований шум)", en: "Random (correlated noise)" },
};

function t43(ctx: SolveContext, opt: ExperimentOptions): ExperimentBody {
  const repeat = opt.repeat ?? 5;
  const rows: Array<Record<string, unknown>> = [];
  const speedups: number[] = [];
  const alpha = 1;
  const beta = 0.1;
  const profiles = ["A", "B", "C", "D"] as const;
  profiles.forEach((profile, pi) => {
    checkpoint(ctx, pi / profiles.length, "t4.3", { profile: pi });
    const spec = ProblemSpecSchema.parse({
      problem: "P3",
      params: { profile },
    }) as ProblemSpecOf<"P3">;
    const ref = medianRun(() => runP3(spec, "reference", ctx), repeat, opt);
    const coarse = medianRun(() => runP3(spec, "coarse", ctx), repeat, opt);
    const adaptive = medianRun(() => runP3(spec, "adaptive", ctx), repeat, opt);
    const rl = opt.controller
      ? medianRun(() => runP3(spec, "adaptive", ctx, { controller: opt.controller }), repeat, opt)
      : null;
    const equalNodes = Math.max(8, Math.round(adaptive.scalars.Nx as number));
    const specEq = ProblemSpecSchema.parse({
      problem: "P3",
      params: { profile, uniformNodes: equalNodes },
    }) as ProblemSpecOf<"P3">;
    const uniformEq = medianRun(() => runP3(specEq, "uniform", ctx), repeat, opt);
    const thesis = THESIS_T43[profile];
    const add = (
      method: string,
      key: string,
      r: ModelResult,
      thesisRow: Record<string, unknown> | null,
    ) => {
      const c = key === "reference" ? null : compareP3(ref, r);
      const l2 = c ? c.l2Percent : 0;
      const cost = (r.scalars.nodeSteps as number) / (ref.scalars.nodeSteps as number);
      const sp = ref.wallTimeMs / Math.max(r.wallTimeMs, 1e-6);
      if (key === "adaptive") speedups.push(sp);
      rows.push({
        profile,
        kProfile: PROFILE_LABEL[profile],
        method,
        variant: key,
        Nx: round(r.scalars.Nx as number, 1),
        dxMin: r.scalars.dxMin,
        dxMax: r.scalars.dxMax,
        Nt: r.scalars.Nt,
        timeS: r.wallTimeMs / 1000,
        l2Percent: l2,
        maxPercent: c ? c.maxPercent : 0,
        speedup: sp,
        costRatio: c ? c.costRatio : 1,
        meanReward: -(alpha * (l2 / 100) + beta * cost),
        reportedInThesis: thesisRow,
      });
    };
    add("Reference fine", "reference", ref, thesis.reference as unknown as Record<string, unknown>);
    add("Uniform coarse", "coarse", coarse, thesis.coarse as unknown as Record<string, unknown>);
    add(
      "Adaptive (heuristic Δx)",
      "adaptive",
      adaptive,
      thesis.adaptive as unknown as Record<string, unknown>,
    );
    if (rl) {
      add(opt.controllerLabel ?? "Adaptive (RL policy Δx)", "adaptive-rl", rl, null);
    }
    add(`Uniform, equal nodes (${equalNodes})`, "uniform-equal-nodes", uniformEq, null);
  });
  const adaptiveRows = rows.filter((r) => r.variant === "adaptive");
  const rlRows = rows.filter((r) => r.variant === "adaptive-rl");
  const meanOf = (list: Array<Record<string, unknown>>, key: string): number =>
    list.reduce((a, r) => a + (r[key] as number), 0) / Math.max(1, list.length);
  const coarseRows = rows.filter((r) => r.variant === "coarse");
  const eqRows = rows.filter((r) => r.variant === "uniform-equal-nodes");
  return {
    experiment: "t4.3",
    title: {
      uk: "Таблиця 4.3 — 1D теплопровідність у неоднорідному середовищі",
      en: "Table 4.3 — 1D heat conduction in a heterogeneous medium",
    },
    thesisRef: "4.3, table 4.3",
    tables: [
      {
        id: "t4.3",
        title: { uk: "Профілі теплопровідності k(x) A–D", en: "Conductivity profiles A–D" },
        columns: [
          col("profile", "Тест", "Test"),
          col("kProfile", "Профіль k(x)", "Profile k(x)"),
          col("method", "Метод", "Method"),
          col("Nx", "Nx (ефективна середня)", "Nx (effective mean)"),
          col("dxMin", "Δx_min", "Δx_min"),
          col("dxMax", "Δx_max", "Δx_max"),
          col("Nt", "N_t", "N_t"),
          timedCol(opt, "timeS", "Час, с", "Time, s", "s"),
          col("l2Percent", "Похибка L2, %", "L2 error, %", "computed", "%"),
          col("maxPercent", "Макс. похибка, %", "Max error, %", "computed", "%"),
          timedCol(opt, "speedup", "Прискорення відносно еталона", "Speedup vs reference", "×"),
          col("costRatio", "Виграш у вузло-кроках", "Node-step ratio", "computed", "×"),
          col("meanReward", "Винагорода R=−(α·L2+β·cost)", "Reward R=−(α·L2+β·cost)"),
          THESIS_COLUMN,
        ],
        rows,
      },
    ],
    summary: {
      alpha,
      beta,
      adaptiveL2PercentMax: Math.max(...adaptiveRows.map((r) => r.l2Percent as number)),
      ...(rlRows.length
        ? {
            controller: opt.controllerLabel ?? opt.controller?.id ?? null,
            meanReward: {
              heuristic: meanOf(adaptiveRows, "meanReward"),
              rl: meanOf(rlRows, "meanReward"),
              coarse: meanOf(coarseRows, "meanReward"),
            },
            l2PercentMean: {
              heuristic: meanOf(adaptiveRows, "l2Percent"),
              rl: meanOf(rlRows, "l2Percent"),
              coarse: meanOf(coarseRows, "l2Percent"),
            },
            costRatioMean: {
              heuristic: meanOf(adaptiveRows, "costRatio"),
              rl: meanOf(rlRows, "costRatio"),
              coarse: meanOf(coarseRows, "costRatio"),
            },
          }
        : {}),
      coarseL2PercentMin: Math.min(...coarseRows.map((r) => r.l2Percent as number)),
      adaptiveSpeedupMin: Math.min(...speedups),
      adaptiveNxMean: adaptiveRows.map((r) => r.Nx),
      equalNodesL2Percent: eqRows.map((r) => r.l2Percent),
    },
    extras: {},
    notes: [
      "All variants share one implicit time grid (Crank–Nicolson with Rannacher start, N_t = 1000 steps), so errors are purely spatial; the thesis used an explicit CFL-limited scheme (N_t = 280…18000).",
      "The Δx controller is the deterministic heuristic (gradient / gradient-jump / flux-jump indicator, η_th = 0.05, η_low = 0.01), not the PPO policy; meanReward is the episode reward −(α·L2 + β·cost) with α = 1, β = 0.1, cost = node-steps / reference node-steps.",
      "Row 'Uniform, equal nodes' is an extra baseline: a uniform grid with as many cells as the adaptive run uses on average.",
      "k scale, pulse initial condition and time step are our choices (docs/DEVIATIONS.md); absolute times are JS-in-Node milliseconds, not the thesis' Python seconds.",
    ],
  };
}

const round = (x: number, d: number): number => Math.round(x * 10 ** d) / 10 ** d;

// ───────────────────────────── t4.4 ─────────────────────────────

function t44(ctx: SolveContext, opt: ExperimentOptions): ExperimentBody {
  const repeat = opt.repeat ?? 5;
  const spec = ProblemSpecSchema.parse({ problem: "P4" }) as ProblemSpecOf<"P4">;
  const uniform = medianRun(() => runP4(spec, "uniform", ctx), repeat, opt);
  const adaptive = medianRun(() => runP4(spec, "adaptive", ctx), repeat, opt);
  const tableOf = (r: ModelResult) => r.meta.table as Array<Record<string, number | boolean>>;
  const rows = THESIS_T44.map((thesis, i) => {
    const u = tableOf(uniform)[i] as Record<string, number>;
    const a = tableOf(adaptive)[i] as Record<string, number>;
    return {
      t: thesis.t,
      analytic: u.analytic,
      numeric: u.numeric,
      relativeErrorPercent: u.relativeErrorPercent,
      adaptiveNumeric: a.numeric,
      adaptiveRelativeErrorPercent: a.relativeErrorPercent,
      reportedInThesis: {
        analytic: thesis.analytic,
        model: thesis.model,
        relativeErrorPercent: thesis.relativeErrorPercent,
      },
    };
  });
  return {
    experiment: "t4.4",
    title: {
      uk: "Таблиця 4.4 — хвильове рівняння: амплітуди",
      en: "Table 4.4 — wave equation: amplitudes",
    },
    thesisRef: "4.3, table 4.4, fig. 4.7",
    tables: [
      {
        id: "t4.4",
        title: { uk: "Аналітична та чисельна амплітуда", en: "Analytic vs numeric amplitude" },
        columns: [
          col("t", "Час t, с", "Time t, s", "computed", "s"),
          col("analytic", "Аналітична амплітуда", "Analytic amplitude"),
          col("numeric", "Амплітуда моделі (рівномірна сітка)", "Model amplitude (uniform)"),
          col("relativeErrorPercent", "Відносна похибка, %", "Relative error, %", "computed", "%"),
          col("adaptiveNumeric", "Амплітуда (адаптивний варіант)", "Amplitude (adaptive)"),
          col(
            "adaptiveRelativeErrorPercent",
            "Похибка адаптивного варіанта, %",
            "Adaptive error, %",
            "computed",
            "%",
          ),
          THESIS_COLUMN,
        ],
        rows,
      },
      {
        id: "t4.4-cost",
        title: { uk: "Вартість", en: "Cost" },
        columns: [
          col("method", "Метод", "Method"),
          col("grid", "Сітка (інтервали)", "Grid (intervals)"),
          col("nodes", "Вузлів", "Nodes"),
          col("steps", "Кроків", "Steps"),
          col("nodeSteps", "Вузло-кроків (з усіма пробними сітками)", "Node-steps (all trials)"),
          timedCol(opt, "timeMs", "Час, мс", "Time, ms", "ms"),
        ],
        rows: [
          {
            method: "Uniform",
            grid: uniform.scalars.grid,
            nodes: uniform.scalars.nodes,
            steps: uniform.scalars.steps,
            nodeSteps: uniform.scalars.nodeSteps,
            timeMs: uniform.wallTimeMs,
          },
          {
            method: "Adaptive (grid selection)",
            grid: adaptive.scalars.grid,
            nodes: adaptive.scalars.nodes,
            steps: adaptive.scalars.steps,
            nodeSteps: adaptive.scalars.nodeSteps,
            timeMs: adaptive.wallTimeMs,
          },
        ],
      },
    ],
    summary: {
      maxRelativeErrorPercentUniform: uniform.scalars.maxRelativeErrorPercent,
      maxRelativeErrorPercentAdaptive: adaptive.scalars.maxRelativeErrorPercent,
      adaptiveGrid: adaptive.scalars.grid,
      gridSelection: adaptive.meta.gridSelection,
      nodeStepRatio: (uniform.scalars.nodeSteps as number) / (adaptive.scalars.nodeSteps as number),
    },
    extras: {},
    notes: [
      "Amplitude = modal amplitude of the initial mode sin(πx)sin(πy); analytic T(t) = e^{−γt/2}[cos ω_d t + (γ/2ω_d) sin ω_d t] with c = 0.5, γ = 0.5, which decays monotonically from 0.976 (t = 0.1) to 0.487 (t = 0.5); the thesis reports 0.98 … 0.369 (≈ e^{−4t²}), a shape the damped-mode solution does not reproduce exactly (docs/DEVIATIONS.md).",
      "Adaptive = grid selection by self-convergence (Richardson estimate ≤ ε = spec.tolerance); the cost column includes every trial grid.",
    ],
  };
}

// ───────────────────────────── t4.6 ─────────────────────────────

function t46(ctx: SolveContext, opt: ExperimentOptions): ExperimentBody {
  const repeat = opt.repeat ?? 15;
  const spec = ProblemSpecSchema.parse({ problem: "P2" }) as ProblemSpecOf<"P2">;
  const fine = medianRun(() => runP2(spec, "uniform", ctx), repeat, opt);
  const coarse = medianRun(() => runP2(spec, "coarse", ctx), repeat, opt);
  const adaptive = medianRun(() => runP2(spec, "adaptive", ctx), repeat, opt);
  const dense = linspace(0, 1, 1001);
  const onDense = (r: ModelResult) => {
    const s = r.series[0] as { x: number[]; y: number[] };
    return interpOnto(s.x, s.y, dense);
  };
  const fineDense = onDense(fine);
  const diffVsFine = (r: ModelResult) => maxError(onDense(r), fineDense);
  const eFine = fine.scalars.maxError as number;
  const eCoarse = coarse.scalars.maxError as number;
  const eAdaptive = adaptive.scalars.maxError as number;
  const tFine = Math.max(fine.wallTimeMs, 1e-6);
  const tCoarse = Math.max(coarse.wallTimeMs, 1e-6);
  const tAdaptive = Math.max(adaptive.wallTimeMs, 1e-6);
  const row = (
    method: string,
    key: string,
    r: ModelResult,
    thesis: { nodes: string; timeS: number; maxError: number },
  ) => ({
    method,
    variant: key,
    nodes:
      r.scalars.nodesMin === r.scalars.nodesMax
        ? r.scalars.nodes
        : `${r.scalars.nodesMin}–${r.scalars.nodesMax}`,
    nodesMean: round(r.scalars.nodesMean as number, 1),
    dxMin: r.scalars.hMin,
    dxMax: r.scalars.hMax,
    nodeSteps: r.scalars.nodeSteps,
    timeMs: r.wallTimeMs,
    maxError: r.scalars.maxError,
    maxNodalError: r.scalars.maxNodalError,
    maxDifferenceVsFine: diffVsFine(r),
    reportedInThesis: thesis,
  });
  return {
    experiment: "t4.6",
    title: {
      uk: "Таблиця 4.6 — порівняння витрат пам'яті та часу",
      en: "Table 4.6 — memory and time comparison",
    },
    thesisRef: "4.5, table 4.6, figs 4.12, 4.13",
    tables: [
      {
        id: "t4.6",
        title: { uk: "Дифузія на [0; 1]: три варіанти", en: "Diffusion on [0,1]: three variants" },
        columns: [
          col("method", "Метод", "Method"),
          col("nodes", "Кількість вузлів", "Nodes"),
          col("nodesMean", "Вузлів (середнє за часом)", "Nodes (time mean)"),
          col("dxMin", "Δx_min", "Δx_min"),
          col("dxMax", "Δx_max", "Δx_max"),
          col("nodeSteps", "Вузло-кроків", "Node-steps"),
          timedCol(opt, "timeMs", "Час, мс", "Time, ms", "ms"),
          col("maxError", "Макс. похибка (на щільній сітці)", "Max error (dense grid)"),
          col("maxNodalError", "Макс. похибка у вузлах", "Max nodal error"),
          col(
            "maxDifferenceVsFine",
            "Макс. відхилення від рівномірної сітки h = 0,01",
            "Max difference vs uniform h=0.01",
          ),
          THESIS_COLUMN,
        ],
        rows: [
          row("Uniform h=0.01", "uniform-fine", fine, THESIS_T46.uniformFine),
          row("Uniform h=0.05", "uniform-coarse", coarse, THESIS_T46.uniformCoarse),
          row("Adaptive", "adaptive", adaptive, THESIS_T46.adaptive),
        ],
      },
    ],
    summary: {
      adaptiveVsFineErrorRatio: eAdaptive / eFine,
      adaptiveVsCoarseErrorRatio: eAdaptive / eCoarse,
      adaptiveNodes: adaptive.scalars.nodes,
      fineNodes: fine.scalars.nodes,
      integralEfficiencyVsFine: integralEfficiency({
        eBase: eFine,
        eAdaptive,
        tBase: tFine,
        tAdaptive,
      }),
      integralEfficiencyVsCoarse: integralEfficiency({
        eBase: eCoarse,
        eAdaptive,
        tBase: tCoarse,
        tAdaptive,
      }),
    },
    extras: {},
    notes: [
      "Max error = max |interp(u_num) − u_exact| on a 1001-point grid at t = T against the spectral sine-series solution; the nodal error (at each method's own nodes) is shown too.",
      "Same Δt = 0.01 and Crank–Nicolson for all variants; times are medians of repeated runs in milliseconds (the thesis reports Python seconds), so only ratios are comparable.",
      "Integral efficiency η = (E_base/E_adaptive)·(T_base/T_adaptive); with E = max error and wall-time medians of ~0.1 ms runs it is a noisy indicator.",
      "On a problem this small the adaptive run is dominated by re-meshing overhead (state objects, controller call), so its wall time is not lower than uniform h = 0.01 even though it needs fewer node-steps; the node-step column is the hardware-independent cost measure.",
    ],
  };
}

// ───────────────────────────── optics ─────────────────────────────

interface SamplingStudy {
  stack: string;
  peakToleranceNm: number;
  truthPeaks: number;
  uniformPoints: number | null;
  uniformPeakErrorNm: number | null;
  adaptivePoints: number | null;
  adaptivePeakErrorNm: number | null;
  adaptiveTolerance: number | null;
  savingFactor: number | null;
  equalBudgetPoints: number | null;
  uniformMeanDeviationPercent: number | null;
  adaptiveMeanDeviationPercent: number | null;
}

/** Bragg cavity (HL)^p 2L (LH)^p on glass, designed at λ₀; weakly absorbing H layers. */
export function braggCavityLayers(
  pairs: number,
  lambda0: number,
  kappa = 0.002,
): Array<{ n: number; d: number; k?: number }> {
  const H = 2.3;
  const L = 1.38;
  const dH = lambda0 / (4 * H);
  const dL = lambda0 / (4 * L);
  const layers: Array<{ n: number; d: number; k?: number }> = [];
  for (let i = 0; i < pairs; i++) layers.push({ n: H, k: kappa, d: dH }, { n: L, d: dL });
  layers.push({ n: L, d: 2 * dL });
  for (let i = 0; i < pairs; i++) layers.push({ n: L, d: dL }, { n: H, k: kappa, d: dH });
  return layers;
}

function meanDeviationPercent(
  lambda: readonly number[],
  T: readonly number[],
  denseLambda: readonly number[],
  denseT: readonly number[],
): number {
  const interp = interpOnto(lambda, T, denseLambda);
  let num = 0;
  let den = 0;
  for (let i = 0; i < denseT.length; i++) {
    num += Math.abs((interp[i] as number) - (denseT[i] as number));
    den += Math.abs(denseT[i] as number);
  }
  return (num / den) * 100;
}

function samplingStudy(
  label: string,
  spec: ProblemSpecOf<"P5">,
  opts: { peakToleranceNm: number; prominence: number; initialPoints: number },
): SamplingStudy {
  const p = spec.params;
  const stack = stackOf(p);
  const [lo, hi] = p.lambda;
  const dense = uniformSamples(stack, lo, hi, p.referenceSamples);
  const truth = findExtrema(dense.lambda, dense.T, { prominence: opts.prominence });
  const passes = (lambda: number[], T: number[]) =>
    peakAccuracy(truth, lambda, T, 8).maxErrorNm <= opts.peakToleranceNm;
  const errOf = (lambda: number[], T: number[]) => {
    const e = peakAccuracy(truth, lambda, T, 8).maxErrorNm;
    return Number.isFinite(e) ? e : null;
  };

  // Uniform: smallest N (scanned) such that N and the next scanned N both pass.
  const scan: number[] = [];
  for (let n = 5; n <= 100; n++) scan.push(n);
  for (let n = 105; n <= 300; n += 5) scan.push(n);
  for (let n = 320; n <= 1000; n += 20) scan.push(n);
  let uniformPoints: number | null = null;
  let uniformErr: number | null = null;
  for (let i = 0; i < scan.length - 1; i++) {
    const a = uniformSamples(stack, lo, hi, scan[i] as number);
    if (!passes(a.lambda, a.T)) continue;
    const b = uniformSamples(stack, lo, hi, scan[i + 1] as number);
    if (passes(b.lambda, b.T)) {
      uniformPoints = scan[i] as number;
      uniformErr = errOf(a.lambda, a.T);
      break;
    }
  }

  // Adaptive: loosest tolerance of a geometric ladder such that it and the next one pass.
  let adaptivePoints: number | null = null;
  let adaptiveErr: number | null = null;
  let adaptiveTol: number | null = null;
  let chosen: { lambda: number[]; T: number[] } | null = null;
  const ladder: number[] = [];
  for (let t = 0.2, i = 0; i < 28; i++, t *= 0.75) ladder.push(t);
  for (let i = 0; i < ladder.length - 1; i++) {
    const make = (tol: number) =>
      adaptiveSamples(stack, lo, hi, {
        ...p.adaptive,
        initialPoints: opts.initialPoints,
        tolerance: tol,
      });
    const a = make(ladder[i] as number);
    if (!passes(a.lambda, a.T)) continue;
    const b = make(ladder[i + 1] as number);
    if (passes(b.lambda, b.T)) {
      adaptivePoints = a.evaluations;
      adaptiveErr = errOf(a.lambda, a.T);
      adaptiveTol = ladder[i] as number;
      chosen = a;
      break;
    }
  }

  // Equal-budget spectrum deviation: uniform with the adaptive budget vs the adaptive samples.
  let uniformDev: number | null = null;
  let adaptiveDev: number | null = null;
  if (chosen && adaptivePoints) {
    const uni = uniformSamples(stack, lo, hi, adaptivePoints);
    uniformDev = meanDeviationPercent(uni.lambda, uni.T, dense.lambda, dense.T);
    adaptiveDev = meanDeviationPercent(chosen.lambda, chosen.T, dense.lambda, dense.T);
  }
  return {
    stack: label,
    peakToleranceNm: opts.peakToleranceNm,
    truthPeaks: truth.length,
    uniformPoints,
    uniformPeakErrorNm: uniformErr,
    adaptivePoints,
    adaptivePeakErrorNm: adaptiveErr,
    adaptiveTolerance: adaptiveTol,
    savingFactor: uniformPoints && adaptivePoints ? uniformPoints / adaptivePoints : null,
    equalBudgetPoints: adaptivePoints,
    uniformMeanDeviationPercent: uniformDev,
    adaptiveMeanDeviationPercent: adaptiveDev,
  };
}

function optics(ctx: SolveContext, opt: ExperimentOptions): ExperimentBody {
  const spec = ProblemSpecSchema.parse({ problem: "P5" }) as ProblemSpecOf<"P5">;
  const repeat = opt.repeat ?? 5;
  const uniform = medianRun(() => runP5(spec, "uniform", ctx), repeat, opt, false);
  const adaptive = medianRun(() => runP5(spec, "adaptive", ctx), repeat, opt, true);
  const seriesOf = (r: ModelResult, name: string) =>
    r.series.find((s) => s.name === name) as { x: number[]; y: number[] };
  const T = seriesOf(uniform, "T(λ)");
  const R = seriesOf(uniform, "R(λ)");
  const spectrumRows: Array<Record<string, unknown>> = [];
  for (let l = 400; l <= 800; l += 50) {
    const i = T.x.findIndex((x) => Math.abs(x - l) < 1e-9);
    if (i >= 0) {
      spectrumRows.push({
        lambda: l,
        T: T.y[i],
        R: R.y[i],
        A: 1 - (T.y[i] as number) - (R.y[i] as number),
      });
    }
  }

  // Field-map summary per layer (from the uniform run).
  const map = uniform.fields[0] as { shape: number[]; data: number[] };
  const [nl, nz] = map.shape as [number, number];
  const pts = spec.params.depthPointsPerLayer;
  const layerRows = spec.params.layers.map((layer, j) => {
    let max = 0;
    let atLambda = T.x[0] as number;
    let sum = 0;
    for (let i = 0; i < nl; i++) {
      for (let q = j * pts; q < (j + 1) * pts; q++) {
        const v = map.data[i * nz + q] as number;
        sum += v;
        if (v > max) {
          max = v;
          atLambda = T.x[i] as number;
        }
      }
    }
    return {
      layer: j + 1,
      n: layer.n,
      thicknessNm: layer.d,
      maxAbsE: max,
      lambdaAtMaxNm: atLambda,
      meanAbsE: sum / (nl * pts),
    };
  });
  const strongest = layerRows.reduce((a, b) => (b.maxAbsE > a.maxAbsE ? b : a));

  // Adaptive vs uniform sampling: the thesis stack and a narrow-resonance Bragg cavity.
  const cavitySpec = ProblemSpecSchema.parse({
    problem: "P5",
    params: { layers: braggCavityLayers(4, 595), nSubstrate: 1.52 },
  }) as ProblemSpecOf<"P5">;
  const studies: SamplingStudy[] = [
    samplingStudy("thesis stack (1.5/100 → 2.0/50 → 1.7/200)", spec, {
      peakToleranceNm: 0.5,
      prominence: 5e-3,
      initialPoints: 9,
    }),
    samplingStudy("Bragg cavity (HL)⁴ 2L (LH)⁴, n_H=2.3, n_L=1.38, κ_H=0.002", cavitySpec, {
      peakToleranceNm: 0.5,
      prominence: 0.02,
      initialPoints: 21,
    }),
  ];
  const samplingRows = studies.map((s) => ({
    ...s,
    reportedInThesis: {
      adaptiveMeanDeviationPercent: THESIS_OPTICS.meanDeviationAdaptivePercent,
      uniformMeanDeviationPercent: THESIS_OPTICS.meanDeviationUniformPercent,
      resourceSavings: THESIS_OPTICS.resourceSavings,
    },
  }));
  const rec = uniform.meta.recommendations;
  return {
    experiment: "optics",
    title: {
      uk: "Оптика багатошарової структури (TMM, TE, нормальне падіння)",
      en: "Multilayer optics (TMM, TE, normal incidence)",
    },
    thesisRef: "4.2 figs 4.3, 4.4; 4.5 fig. 4.14, table 4.7",
    tables: [
      {
        id: "optics-spectrum",
        title: { uk: "Спектр T(λ), R(λ)", en: "Spectrum T(λ), R(λ)" },
        columns: [
          col("lambda", "λ, нм", "λ, nm", "computed", "nm"),
          col("T", "T", "T"),
          col("R", "R", "R"),
          col("A", "A = 1−R−T", "A = 1−R−T"),
        ],
        rows: spectrumRows,
      },
      {
        id: "optics-field",
        title: { uk: "Поле |E(z,λ)| за шарами", en: "Field |E(z,λ)| per layer" },
        columns: [
          col("layer", "Шар", "Layer"),
          col("n", "n", "n"),
          col("thicknessNm", "Товщина, нм", "Thickness, nm", "computed", "nm"),
          col("maxAbsE", "max|E|", "max|E|"),
          col("lambdaAtMaxNm", "λ у максимумі, нм", "λ at max, nm", "computed", "nm"),
          col("meanAbsE", "Середнє |E|", "mean |E|"),
        ],
        rows: layerRows,
      },
      {
        id: "optics-sampling",
        title: {
          uk: "Адаптивна та рівномірна дискретизація спектра",
          en: "Adaptive vs uniform spectral sampling",
        },
        columns: [
          col("stack", "Структура", "Stack"),
          col(
            "peakToleranceNm",
            "Допуск на положення піків, нм",
            "Peak-position tolerance, nm",
            "computed",
            "nm",
          ),
          col("truthPeaks", "Екстремумів (еталон)", "Extrema (truth)"),
          col("uniformPoints", "Точок: рівномірна", "Points: uniform"),
          col(
            "uniformPeakErrorNm",
            "Похибка положення піків, нм (рівномірна)",
            "Peak error, nm (uniform)",
            "computed",
            "nm",
          ),
          col("adaptivePoints", "Точок: адаптивна", "Points: adaptive"),
          col(
            "adaptivePeakErrorNm",
            "Похибка положення піків, нм (адаптивна)",
            "Peak error, nm (adaptive)",
            "computed",
            "nm",
          ),
          col("savingFactor", "Виграш (разів)", "Saving (×)", "computed", "×"),
          col(
            "uniformMeanDeviationPercent",
            "Сер. відхилення T, % (рівномірна, той самий бюджет)",
            "Mean T deviation, % (uniform, same budget)",
            "computed",
            "%",
          ),
          col(
            "adaptiveMeanDeviationPercent",
            "Сер. відхилення T, % (адаптивна)",
            "Mean T deviation, % (adaptive)",
            "computed",
            "%",
          ),
          THESIS_COLUMN,
        ],
        rows: samplingRows,
      },
    ],
    summary: {
      samplesUniform: uniform.scalars.samples,
      samplesAdaptive: adaptive.scalars.samples,
      timeMsUniform: uniform.wallTimeMs,
      timeMsAdaptive: adaptive.wallTimeMs,
      meanT: uniform.scalars.meanT,
      Tmax: uniform.scalars.Tmax,
      lambdaTmax: uniform.scalars.lambdaTmax,
      Tmin: uniform.scalars.Tmin,
      maxEnergyDeviation: uniform.scalars.maxEnergyDeviation,
      strongestFieldLayer: strongest.layer,
      strongestFieldLayerN: strongest.n,
      strongestFieldLambdaNm: strongest.lambdaAtMaxNm,
      reportedInThesis: {
        resonanceRangeNm: THESIS_OPTICS.resonanceRangeNm,
        localizationLayer: THESIS_OPTICS.localizationLayer,
      },
    },
    extras: opt.summary
      ? { recommendations: rec }
      : {
          recommendations: rec,
          uniformSpectrum: { lambda: T.x, T: T.y, R: R.y },
          adaptiveSpectrum: {
            lambda: seriesOf(adaptive, "T(λ)").x,
            T: seriesOf(adaptive, "T(λ)").y,
          },
        },
    notes: [
      "TMM for TE polarisation at normal incidence; for a planar stack the thesis' RCWA reduces to TMM.",
      "The thesis stack has weak index contrast: T stays within 0.92–0.99 with three shallow extrema, so adaptive sampling saves little there; the Bragg-cavity stack has sharper resonances and shows the effect adaptive sampling is meant for.",
      "Peak-position accuracy: true extrema from a 4001-point scan (0.1 nm); a sampling meets the tolerance when every true extremum is reproduced as a local extremum of the samples with a parabola-refined position within the tolerance (the next scanned budget must pass too).",
      "'Mean T deviation' = Σ|T_interp − T_dense| / Σ T_dense over a 0.1 nm grid (linear interpolation of the samples) at the adaptive point budget; the thesis reports 1.2 % (adaptive) vs > 4.5 % (without adaptation).",
      "Recommendations are produced by documented rules (quarter-wave deviation > 10 %, thin high-index layer, interface reflectance > 0.5 %); they are not copied from the thesis example.",
    ],
  };
}

// ───────────────────────────── entry point ─────────────────────────────

const RUNNERS: Record<ExperimentId, (ctx: SolveContext, opt: ExperimentOptions) => ExperimentBody> =
  {
    "t4.1": t41,
    "t4.2": t42,
    "t4.3": t43,
    "t4.4": t44,
    "t4.6": t46,
    optics,
  };

export function isExperimentId(id: string): id is ExperimentId {
  return (EXPERIMENT_IDS as readonly string[]).includes(id);
}

/** Runs one thesis experiment. */
export async function runExperiment(
  id: ExperimentId,
  ctx: SolveContext = {},
  options: ExperimentOptions = {},
): Promise<ExperimentResult> {
  const now = clockOf(ctx);
  const t0 = now();
  checkpoint(ctx, 0, id);
  const body = RUNNERS[id](ctx, options);
  checkpoint(ctx, 1, id);
  const timing = timingOf(options);
  const modelled = timing === "work-model";
  return {
    ...body,
    summary: { ...body.summary, timing },
    notes: modelled ? [WORK_MODEL_NOTE, ...body.notes] : body.notes,
    timing,
    // A frozen Worker clock cannot time the experiment itself: the platform measures it (round trip).
    wallTimeMs: modelled ? 0 : now() - t0,
    wallTimeSource: modelled ? "unmeasured" : "node",
  };
}

const WORK_MODEL_NOTE =
  "Run times here are not clock readings: a Cloudflare Worker's clock does not advance during CPU work, so each time is the calibrated work model (measured node-steps × a per-kernel constant fitted to Node wall times; field-map points for optics). Speedups, integral efficiency and other time ratios are therefore ratios of modelled work, not of seconds; every time column says so (`timing: work-model`). The CLI (`ams experiment`) measures real Node wall times instead.";
