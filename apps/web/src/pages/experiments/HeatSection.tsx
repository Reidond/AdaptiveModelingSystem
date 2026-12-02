import { useMemo, useState } from "react";
import { ChartCard, type ChartTable } from "../../charts/ChartCard.tsx";
import {
  heatConductivityOption,
  heatErrorOption,
  heatFieldOption,
  heatSpacingOption,
} from "../../charts/experiments-heat.ts";
import { useChartTheme } from "../../charts/theme.ts";
import { useI18n } from "../../i18n/index.tsx";
import { Segmented } from "../../ui/Inputs.tsx";
import {
  ChartSlot,
  ExperimentTableCard,
  gridOf,
  interp,
  isNum,
  numAt,
  numColumn,
  type Payload,
  type Row,
  rowsOf,
  StatGrid,
  type StatItem,
  summaryNum,
  TimingNote,
  tableOf,
  thinRows,
  timeReliable,
  useFormatters,
} from "./common.tsx";
import type { P3ProfileId } from "./profiles-types.ts";
import { useProfiles } from "./useProfiles.ts";

const PROFILE_IDS: P3ProfileId[] = ["A", "B", "C", "D"];

export function HeatSection({ data }: { data: Payload }) {
  const { t, fmt, loc } = useI18n();
  const f = useFormatters();
  const theme = useChartTheme();
  const prof = useProfiles("p3");
  const [selected, setSelected] = useState<P3ProfileId>("A");
  const table = tableOf(data, "t4.3");
  const rows = rowsOf(data, "t4.3");

  const { adaptiveRows, coarseRows, eqRows, referenceRows } = useMemo(() => {
    const byVariant = (variant: string) => rows.filter((r) => r.variant === variant);
    return {
      adaptiveRows: byVariant("adaptive"),
      coarseRows: byVariant("coarse"),
      eqRows: byVariant("uniform-equal-nodes"),
      referenceRows: byVariant("reference"),
    };
  }, [rows]);
  const range = (list: Row[], key: string): string => {
    const v = list.map((r) => numAt(r, key)).filter(Number.isFinite);
    if (v.length === 0) return f.dash;
    const lo = Math.min(...v);
    const hi = Math.max(...v);
    return lo === hi ? f.sig(lo, 2) : `${f.sig(lo, 2)}–${f.sig(hi, 2)}`;
  };
  const nxMean = (() => {
    const v = adaptiveRows.map((r) => numAt(r, "Nx")).filter(Number.isFinite);
    return v.length ? v.reduce((a, b) => a + b, 0) / v.length : Number.NaN;
  })();
  const stats: StatItem[] = [
    {
      key: "adaptiveL2",
      label: t("experiments.t43.adaptiveL2"),
      value: `${range(adaptiveRows, "l2Percent")} %`,
      hint: t("experiments.t43.rangeHint"),
    },
    {
      key: "coarseL2",
      label: t("experiments.t43.coarseL2"),
      value: `${range(coarseRows, "l2Percent")} %`,
    },
    {
      key: "eqL2",
      label: t("experiments.t43.equalL2"),
      value: `${range(eqRows, "l2Percent")} %`,
      hint: t("experiments.t43.equalHint"),
    },
    {
      key: "nx",
      label: t("experiments.t43.nxMean"),
      value: f.sig(nxMean, 3),
      hint: t("experiments.t43.nxHint", { n: fmt.int(numAt(referenceRows[0] ?? {}, "Nx")) }),
    },
    {
      key: "cost",
      label: t("experiments.t43.costRatio"),
      value:
        range(adaptiveRows, "costRatio") === f.dash
          ? f.dash
          : `${range(adaptiveRows, "costRatio")}×`,
      hint: t("experiments.t43.costHint"),
    },
    {
      key: "reward",
      label: t("experiments.t43.weights"),
      value: `α = ${f.sig(summaryNum(data, "alpha"), 3)}, β = ${f.sig(summaryNum(data, "beta"), 3)}`,
      hint: t("experiments.t43.weightsHint"),
    },
  ];

  const profile = prof.data?.profiles.find((p) => p.id === selected);

  const fieldOption = useMemo(
    () =>
      profile
        ? heatFieldOption({ theme, fmt }, profile, {
            x: t("experiments.axis.x"),
            u: t("experiments.axis.uT"),
            reference: t("experiments.legend.reference"),
            coarse: t("experiments.legend.coarse"),
            adaptive: t("experiments.legend.adaptiveHeuristic"),
          })
        : null,
    [profile, theme, fmt, t],
  );
  const kOption = useMemo(
    () =>
      profile
        ? heatConductivityOption({ theme, fmt }, profile, {
            x: t("experiments.axis.x"),
            k: t("experiments.axis.k"),
          })
        : null,
    [profile, theme, fmt, t],
  );
  const dxOption = useMemo(
    () =>
      profile
        ? heatSpacingOption({ theme, fmt }, profile, {
            x: t("experiments.axis.x"),
            dx: t("experiments.axis.dx"),
          })
        : null,
    [profile, theme, fmt, t],
  );
  const errorRows = useMemo(
    () =>
      PROFILE_IDS.map((id) => {
        const pick = (list: Row[]) => list.find((r) => r.profile === id);
        return {
          profile: id,
          coarse: numAt(pick(coarseRows) ?? {}, "l2Percent"),
          adaptive: numAt(pick(adaptiveRows) ?? {}, "l2Percent"),
          equalNodes: numAt(pick(eqRows) ?? {}, "l2Percent"),
        };
      }),
    [coarseRows, adaptiveRows, eqRows],
  );
  const errorOption = useMemo(
    () =>
      heatErrorOption({ theme, fmt }, errorRows, {
        y: t("experiments.axis.l2"),
        coarse: t("experiments.legend.coarse"),
        adaptive: t("experiments.legend.adaptiveHeuristic"),
        equalNodes: t("experiments.legend.equalNodes"),
      }),
    [errorRows, theme, fmt, t],
  );

  const fieldTable = useMemo<ChartTable<Row>>(() => {
    const p = profile;
    const out: Row[] = p
      ? gridOf(0, 1, 32).map((g) => ({
          x: g,
          reference: interp(p.reference, g),
          coarse: interp(p.coarse, g),
          adaptive: interp(p.adaptive, g),
        }))
      : [];
    return {
      columns: [
        numColumn("x", "x", f.sig, 3),
        numColumn("reference", t("experiments.legend.reference"), f.sig, 4),
        numColumn("coarse", t("experiments.legend.coarse"), f.sig, 4),
        numColumn("adaptive", t("experiments.legend.adaptiveHeuristic"), f.sig, 4),
      ],
      rows: out,
      getKey: (_, i) => i,
    };
  }, [profile, f, t]);
  const kTable = useMemo<ChartTable<Row>>(() => {
    const out: Row[] = profile
      ? gridOf(0, 1, 32).map((g) => ({ x: g, k: interp(profile.k, g) }))
      : [];
    return {
      columns: [numColumn("x", "x", f.sig, 3), numColumn("k", t("experiments.axis.k"), f.sig, 4)],
      rows: out,
      getKey: (_, i) => i,
    };
  }, [profile, f, t]);
  const dxTable = useMemo<ChartTable<Row>>(() => {
    const all: Row[] = profile ? profile.dx.x.map((x, i) => ({ x, dx: profile.dx.y[i] })) : [];
    return {
      columns: [numColumn("x", "x", f.sig, 4), numColumn("dx", t("experiments.axis.dx"), f.sig, 4)],
      rows: thinRows(all, 120).rows,
      getKey: (_, i) => i,
    };
  }, [profile, f, t]);
  const errorTable = useMemo<ChartTable<Row>>(
    () => ({
      columns: [
        { key: "profile", header: t("experiments.col.profile"), cell: (r) => String(r.profile) },
        numColumn("coarse", t("experiments.legend.coarse"), f.sig, 4),
        numColumn("equalNodes", t("experiments.legend.equalNodes"), f.sig, 4),
        numColumn("adaptive", t("experiments.legend.adaptiveHeuristic"), f.sig, 4),
      ],
      rows: errorRows,
      getKey: (_, i) => i,
    }),
    [errorRows, f, t],
  );

  const refTime = (profileId: unknown): number | undefined => {
    const r = rows.find((q) => q.profile === profileId && q.variant === "reference");
    return isNum(r?.timeS) ? (r?.timeS as number) * 1000 : undefined;
  };
  const methodName = (r: Row): string => {
    switch (r.variant) {
      case "reference":
        return t("experiments.method.reference");
      case "coarse":
        return t("experiments.method.coarse");
      case "adaptive":
        return t("experiments.method.heuristic");
      case "adaptive-rl":
        return t("experiments.method.rl");
      case "uniform-equal-nodes":
        return t("experiments.method.equalNodes", { n: fmt.int(numAt(r, "Nx")) });
      default:
        return String(r.method ?? f.dash);
    }
  };

  return (
    <>
      <StatGrid items={stats} />
      {table && (
        <ExperimentTableCard
          table={table}
          order={[
            "profile",
            "method",
            "Nx",
            "dxMin",
            "Nt",
            "timeS",
            "l2Percent",
            "maxPercent",
            "costRatio",
            "speedup",
            "meanReward",
            "reportedInThesis",
          ]}
          tweaks={{
            profile: {
              className: "min-w-[11rem]",
              header: t("experiments.col.profile"),
              cell: (r) =>
                `${String(r.profile)} · ${r.kProfile ? loc(r.kProfile as { uk: string; en: string }) : ""}`,
            },
            method: { cell: methodName, className: "min-w-[10rem]" },
            Nx: { digits: 4 },
            dxMin: {
              className: "whitespace-nowrap",
              header: t("experiments.col.dxRange"),
              cell: (r) => {
                const lo = f.sig(r.dxMin, 3);
                const hi = f.sig(r.dxMax, 3);
                return lo === hi ? lo : `${lo}…${hi}`;
              },
            },
            Nt: { cell: (r) => fmt.int(numAt(r, "Nt")) },
            timeS: {
              header: t("experiments.col.timeServer"),
              cell: (r) => f.ms(isNum(r.timeS) ? r.timeS * 1000 : undefined),
            },
            l2Percent: { digits: 3 },
            maxPercent: { digits: 3 },
            costRatio: {
              header: t("experiments.col.costRatio"),
              cell: (r) => (isNum(r.costRatio) ? `${f.sig(r.costRatio, 3)}×` : f.dash),
            },
            speedup: {
              header: t("experiments.col.speedupMeasured"),
              cell: (r) => {
                const own = isNum(r.timeS) ? r.timeS * 1000 : undefined;
                if (r.variant === "reference") return "1×";
                if (!timeReliable(own) || !timeReliable(refTime(r.profile))) return f.dash;
                return `${f.sig(r.speedup, 3)}×`;
              },
            },
            meanReward: { digits: 3 },
          }}
          rowClassName={(r) =>
            r.variant === "reference" ? "border-t-2 border-line-strong" : undefined
          }
          footer={
            <>
              <TimingNote timing={data.timing} /> {t("experiments.t43.tableNote")}
            </>
          }
        />
      )}

      <div className="flex flex-wrap items-center gap-x-4 gap-y-2" data-testid="exp-profile-select">
        <span className="text-[13px] font-medium text-fg">{t("experiments.t43.selectLabel")}</span>
        <Segmented<P3ProfileId>
          label={t("experiments.t43.selectLabel")}
          hideLabel
          value={selected}
          onValueChange={setSelected}
          options={PROFILE_IDS.map((id) => ({ value: id, label: id }))}
        />
      </div>
      <div className="grid gap-4 lg:grid-cols-2">
        <ChartSlot
          query={prof}
          option={fieldOption}
          table={fieldTable}
          title={t("experiments.t43.field.title", { p: selected })}
          subtitle={t("experiments.t43.field.sub")}
          testId="exp-chart-field"
          height={300}
          footer={`${t("experiments.browserNote")} ${t("experiments.tableDownsampled", { n: 33 })}`}
        />
        <ChartSlot
          query={prof}
          option={kOption}
          table={kTable}
          title={t("experiments.t43.k.title", { p: selected })}
          testId="exp-chart-k"
          height={300}
          footer={`${t("experiments.browserNote")} ${t("experiments.tableDownsampled", { n: 33 })}`}
        />
        <ChartSlot
          query={prof}
          option={dxOption}
          table={dxTable}
          title={t("experiments.t43.dx.title", { p: selected })}
          subtitle={`${t("experiments.t43.dx.sub")} · ${t("chart.logScale")}`}
          testId="exp-chart-dx"
          height={300}
          footer={t("experiments.browserNote")}
        />
        <ChartCard
          title={t("experiments.t43.err.title")}
          subtitle={`${t("experiments.t43.err.sub")} · ${t("chart.logScale")}`}
          option={errorOption}
          table={errorTable}
          testId="exp-chart-err"
          height={300}
        />
      </div>
    </>
  );
}
