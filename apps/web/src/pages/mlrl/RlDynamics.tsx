import { useMemo, useState } from "react";
import { ChartCard } from "../../charts/ChartCard.tsx";
import { canLog, type DynLine, dynamicsOption } from "../../charts/mlrl-dynamics.ts";
import { useChartTheme } from "../../charts/theme.ts";
import type { DictKey } from "../../i18n/dict.ts";
import { useI18n } from "../../i18n/index.tsx";
import { Badge } from "../../ui/Badge.tsx";
import { Button } from "../../ui/Button.tsx";
import { type Column, DataTable } from "../../ui/DataTable.tsx";
import { Segmented } from "../../ui/Inputs.tsx";
import { Card } from "../../ui/Page.tsx";
import { EmptyState, ErrorState, Skeleton } from "../../ui/States.tsx";
import type { ControllerRun, Curve, MeshProfile, P3ProfileId } from "./dynamics-types.ts";
import { useMeshDynamics } from "./useMeshDynamics.ts";

const PROFILE_KEYS: Record<P3ProfileId, DictKey> = {
  A: "mlrl.dyn.profile.A",
  B: "mlrl.dyn.profile.B",
  C: "mlrl.dyn.profile.C",
  D: "mlrl.dyn.profile.D",
};

const linspace = (a: number, b: number, n: number): number[] =>
  Array.from({ length: n }, (_, i) => a + ((b - a) * i) / (n - 1));

/** Value of a piecewise-constant series (re-mesh history) at `x`: the last point not after it. */
function stepAt(c: Curve, x: number): number {
  let v = c.y[0] as number;
  for (let i = 0; i < c.x.length; i++) {
    if ((c.x[i] as number) <= x) v = c.y[i] as number;
    else break;
  }
  return v;
}

/** Value of the series at the sample nearest to `x` (cell size of the cell containing it). */
function nearestAt(c: Curve, x: number): number {
  let best = 0;
  let d = Number.POSITIVE_INFINITY;
  for (let i = 0; i < c.x.length; i++) {
    const di = Math.abs((c.x[i] as number) - x);
    if (di < d) {
      d = di;
      best = i;
    }
  }
  return c.y[best] as number;
}

/** Linear interpolation of a series with increasing x. */
function linearAt(c: Curve, x: number): number {
  const n = c.x.length;
  if (x <= (c.x[0] as number)) return c.y[0] as number;
  if (x >= (c.x[n - 1] as number)) return c.y[n - 1] as number;
  let lo = 0;
  let hi = n - 1;
  while (hi - lo > 1) {
    const mid = (lo + hi) >> 1;
    if ((c.x[mid] as number) <= x) lo = mid;
    else hi = mid;
  }
  const x0 = c.x[lo] as number;
  const x1 = c.x[hi] as number;
  const w = x1 > x0 ? (x - x0) / (x1 - x0) : 0;
  return (c.y[lo] as number) * (1 - w) + (c.y[hi] as number) * w;
}

interface SampleRow {
  x: number;
  values: number[];
}

const TABLE_POINTS = 65;

function Controls({
  profile,
  onProfile,
}: {
  profile: P3ProfileId;
  onProfile: (p: P3ProfileId) => void;
}) {
  const { t } = useI18n();
  return (
    <div>
      <Segmented<P3ProfileId>
        label={t("mlrl.dyn.profile")}
        testId="dyn-profile"
        value={profile}
        onValueChange={onProfile}
        options={(["A", "B", "C", "D"] as const).map((id) => ({
          value: id,
          label: id,
          hint: t(PROFILE_KEYS[id]),
        }))}
      />
      <p className="mt-1.5 mb-0 text-xs text-muted">{t(PROFILE_KEYS[profile])}</p>
    </div>
  );
}

function Stats({ data }: { data: MeshProfile }) {
  const { t, fmt } = useI18n();
  const rows: ControllerRun[] = [data.heuristic, data.policy];
  const columns: Column<ControllerRun>[] = [
    {
      key: "controller",
      header: t("mlrl.cmp.col.controller"),
      cell: (r) => (
        <>
          <span className="block font-medium">{t(`mlrl.who.${r.kind}`)}</span>
          {r.controller && (
            <code
              className="block max-w-[14rem] truncate font-mono text-xs text-muted"
              title={r.controller}
            >
              {r.controller}
            </code>
          )}
        </>
      ),
    },
    {
      key: "nx",
      header: t("mlrl.cmp.col.nx"),
      align: "right",
      cell: (r) => fmt.fixed(r.scalars.Nx, 1),
    },
    {
      key: "nxRange",
      header: t("mlrl.dyn.col.nxRange"),
      align: "right",
      className: "whitespace-nowrap",
      cell: (r) => `${fmt.int(r.scalars.NxMin)} … ${fmt.int(r.scalars.NxMax)}`,
    },
    {
      key: "dx",
      header: t("mlrl.cmp.col.dx"),
      align: "right",
      className: "whitespace-nowrap",
      cell: (r) => `${fmt.sig(r.scalars.dxMin, 2)} … ${fmt.sig(r.scalars.dxMax, 2)}`,
    },
    {
      key: "remeshes",
      header: t("mlrl.dyn.col.remeshes"),
      align: "right",
      cell: (r) => fmt.int(r.scalars.remeshes),
    },
    {
      key: "l2",
      header: t("mlrl.cmp.col.l2"),
      align: "right",
      cell: (r) => fmt.sig(r.scalars.l2ErrorPercent, 3),
    },
    {
      key: "max",
      header: t("mlrl.cmp.col.max"),
      align: "right",
      cell: (r) => fmt.sig(r.scalars.maxErrorPercent, 3),
    },
    {
      key: "cost",
      header: t("mlrl.cmp.col.costRatio"),
      align: "right",
      cell: (r) => fmt.sig(r.scalars.costRatio, 3),
    },
  ];
  return (
    <DataTable
      caption={t("mlrl.dyn.stats")}
      columns={columns}
      rows={rows}
      getKey={(r) => r.kind}
      testId="dyn-stats"
      rowTestId="dyn-stats-row"
      dense
    />
  );
}

function Charts({ data }: { data: MeshProfile }) {
  const { t, fmt } = useI18n();
  const theme = useChartTheme();
  const { heuristic, policy, reference } = data;
  const nameH = t("mlrl.who.heuristic");
  const nameP = t("mlrl.who.policy");

  // ── nodes(t)
  const nodesLines: DynLine[] = useMemo(
    () => [
      { name: nameH, role: "heuristic", x: heuristic.nodes.x, y: heuristic.nodes.y, step: true },
      { name: nameP, role: "policy", x: policy.nodes.x, y: policy.nodes.y, step: true },
    ],
    [heuristic, policy, nameH, nameP],
  );
  const nodesOption = useMemo(
    () =>
      dynamicsOption(theme, {
        lines: nodesLines,
        xName: t("mlrl.dyn.axis.t"),
        yName: t("mlrl.dyn.axis.nodes"),
        log: false,
        formatX: (v) => fmt.sig(v, 2),
        formatY: (v) => fmt.int(v),
      }),
    [theme, nodesLines, t, fmt],
  );
  const tEnd = Math.max(
    heuristic.nodes.x[heuristic.nodes.x.length - 1] ?? 0,
    policy.nodes.x[policy.nodes.x.length - 1] ?? 0,
  );
  const nodesRows: SampleRow[] = useMemo(
    () =>
      linspace(0, tEnd, 41).map((x) => ({
        x,
        values: [stepAt(heuristic.nodes, x), stepAt(policy.nodes, x)],
      })),
    [heuristic, policy, tEnd],
  );

  // ── Δx(x) at T
  const dxLines: DynLine[] = useMemo(
    () => [
      { name: nameH, role: "heuristic", x: heuristic.dx.x, y: heuristic.dx.y, step: true },
      { name: nameP, role: "policy", x: policy.dx.x, y: policy.dx.y, step: true },
    ],
    [heuristic, policy, nameH, nameP],
  );
  const dxLog = canLog(dxLines);
  const dxOption = useMemo(
    () =>
      dynamicsOption(theme, {
        lines: dxLines,
        xName: t("mlrl.dyn.axis.x"),
        yName: `${t("mlrl.dyn.axis.dx")}${dxLog ? `, ${t("chart.logScale")}` : ""}`,
        log: dxLog,
        formatX: (v) => fmt.sig(v, 2),
        formatY: (v) => fmt.sig(v, 2),
      }),
    [theme, dxLines, dxLog, t, fmt],
  );
  const xs = useMemo(() => {
    const first = heuristic.dx.x[0] ?? 0;
    const last = heuristic.dx.x[heuristic.dx.x.length - 1] ?? 1;
    return linspace(first, last, TABLE_POINTS);
  }, [heuristic]);
  const dxRows: SampleRow[] = useMemo(
    () =>
      xs.map((x) => ({
        x,
        values: [nearestAt(heuristic.dx, x), nearestAt(policy.dx, x)],
      })),
    [xs, heuristic, policy],
  );

  // ── u(x, T)
  const nameR = t("mlrl.dyn.s.reference");
  const uLines: DynLine[] = useMemo(
    () => [
      { name: nameR, role: "reference", x: reference.x, y: reference.y },
      { name: nameH, role: "heuristic", x: heuristic.u.x, y: heuristic.u.y },
      { name: nameP, role: "policy", x: policy.u.x, y: policy.u.y },
    ],
    [reference, heuristic, policy, nameR, nameH, nameP],
  );
  const uOption = useMemo(
    () =>
      dynamicsOption(theme, {
        lines: uLines,
        xName: t("mlrl.dyn.axis.x"),
        yName: t("mlrl.dyn.axis.u"),
        log: false,
        formatX: (v) => fmt.sig(v, 2),
        formatY: (v) => fmt.sig(v, 3),
      }),
    [theme, uLines, t, fmt],
  );
  const uRows: SampleRow[] = useMemo(
    () =>
      xs.map((x) => ({
        x,
        values: [linearAt(reference, x), linearAt(heuristic.u, x), linearAt(policy.u, x)],
      })),
    [xs, reference, heuristic, policy],
  );

  const sampled = t("mlrl.dyn.sampled", { n: TABLE_POINTS });
  const valueColumns = (
    names: string[],
    format: (v: number) => string,
    xHeader: string,
    formatX: (v: number) => string,
  ): Column<SampleRow>[] => [
    { key: "x", header: xHeader, align: "right", cell: (r) => formatX(r.x) },
    ...names.map((name, i) => ({
      key: `v${i}`,
      header: name,
      align: "right" as const,
      cell: (r: SampleRow) => format(r.values[i] as number),
    })),
  ];

  return (
    <div className="grid gap-4">
      <ChartCard
        headingLevel={3}
        title={t("mlrl.dyn.nodes.title")}
        subtitle={t("mlrl.dyn.nodes.subtitle")}
        option={nodesOption}
        height={260}
        testId="dyn-nodes"
        footer={sampled}
        table={{
          columns: valueColumns(
            [nameH, nameP],
            (v) => fmt.int(v),
            t("mlrl.dyn.axis.t"),
            (v) => fmt.sig(v, 3),
          ),
          rows: nodesRows,
          getKey: (r) => r.x,
        }}
      />
      <ChartCard
        headingLevel={3}
        title={t("mlrl.dyn.dx.title")}
        subtitle={dxLog ? t("mlrl.logNote") : undefined}
        option={dxOption}
        height={260}
        testId="dyn-dx"
        footer={sampled}
        table={{
          columns: valueColumns(
            [nameH, nameP],
            (v) => fmt.sig(v, 3),
            t("mlrl.dyn.axis.x"),
            (v) => fmt.sig(v, 3),
          ),
          rows: dxRows,
          getKey: (r) => r.x,
        }}
      />
      <ChartCard
        headingLevel={3}
        title={t("mlrl.dyn.u.title")}
        subtitle={t("mlrl.dyn.u.subtitle")}
        option={uOption}
        height={260}
        testId="dyn-u"
        footer={sampled}
        table={{
          columns: valueColumns(
            [nameR, nameH, nameP],
            (v) => fmt.sig(v, 4),
            t("mlrl.dyn.axis.x"),
            (v) => fmt.sig(v, 3),
          ),
          rows: uRows,
          getKey: (r) => r.x,
        }}
      />
    </div>
  );
}

/**
 * Fig. 4.6 — how the mesh evolves under the two Δx controllers. P3 is solved in a browser Web Worker
 * with the production adaptive solver: once with the heuristic controller and once with the bundled
 * (smoke-trained) PPO policy. Nothing here comes from the thesis; the page says what the numbers show
 * and keeps the documented parity statement.
 */
export function RlDynamics() {
  const { t, fmt } = useI18n();
  const q = useMeshDynamics();
  const [profileId, setProfileId] = useState<P3ProfileId>("A");
  const data = q.data?.profiles.find((p) => p.id === profileId);
  const policy = q.data?.policy;

  return (
    <div id="rl-dynamics" className="scroll-mt-28 flex flex-col gap-4">
      <Card title={t("mlrl.rl.title")} subtitle={t("mlrl.rl.subtitle")} testId="rl-dynamics-card">
        {q.isError ? (
          <div data-testid="dyn-error">
            <ErrorState error={q.error} onRetry={() => void q.refetch()} compact />
            <EmptyState
              title={t("mlrl.dyn.fail.title")}
              className="mt-3 py-8"
              action={
                <Button onClick={() => void q.refetch()} data-testid="dyn-retry">
                  {t("common.retry")}
                </Button>
              }
            >
              <p className="m-0">{t("mlrl.dyn.fail.body")}</p>
              <p className="mt-2 mb-0">
                <code className="font-mono text-xs">ams solve P3 --variant adaptive</code>
              </p>
            </EmptyState>
          </div>
        ) : (
          <div className="flex flex-col gap-4">
            <p
              role="note"
              data-testid="dyn-provenance"
              className="m-0 rounded-lg bg-sunken px-3 py-2 text-sm text-muted"
            >
              {t("mlrl.dyn.provenance", {
                policy: data?.policy.controller ?? "ppo-smoke",
              })}
            </p>
            <Controls profile={profileId} onProfile={setProfileId} />
            {!data ? (
              <div role="status" aria-label={t("mlrl.dyn.loading")} data-testid="dyn-loading">
                <Skeleton className="h-24 w-full" />
                <p className="mt-2 mb-0 text-xs text-muted">{t("mlrl.dyn.loading")}</p>
              </div>
            ) : (
              <>
                <Stats data={data} />
                {policy && !policy.active && (
                  <p role="alert" className="m-0 text-sm text-warn">
                    {t("mlrl.dyn.inactive", { warning: policy.warning ?? "" })}
                  </p>
                )}
                {policy && policy.outOfRangeCalls > 0 && (
                  <p className="m-0 text-xs text-muted">
                    {t("mlrl.dyn.outOfRange", { n: fmt.int(policy.outOfRangeCalls) })}
                  </p>
                )}
                <p className="tnum m-0 text-sm" data-testid="dyn-summary">
                  {t("mlrl.dyn.summary", {
                    profile: data.id,
                    nxH: fmt.fixed(data.heuristic.scalars.Nx, 1),
                    nxP: fmt.fixed(data.policy.scalars.Nx, 1),
                    l2H: fmt.sig(data.heuristic.scalars.l2ErrorPercent, 3),
                    l2P: fmt.sig(data.policy.scalars.l2ErrorPercent, 3),
                  })}
                </p>
                <div
                  role="note"
                  data-testid="dyn-parity"
                  className="rounded-lg border border-line bg-sunken px-4 py-3 text-sm leading-relaxed"
                >
                  <p className="m-0 font-semibold">
                    <Badge tone="neutral">{t("common.computed")}</Badge>{" "}
                    {t("mlrl.dyn.parity.title")}
                  </p>
                  <p className="mt-1 mb-0 text-muted">{t("mlrl.dyn.parity.body")}</p>
                </div>
              </>
            )}
          </div>
        )}
      </Card>
      {data && <Charts data={data} />}
      {!data && !q.isError && (
        <div aria-hidden="true" className="grid gap-4">
          <Skeleton className="h-[24rem] rounded-[14px]" />
          <Skeleton className="h-[24rem] rounded-[14px]" />
          <Skeleton className="h-[24rem] rounded-[14px]" />
        </div>
      )}
    </div>
  );
}
