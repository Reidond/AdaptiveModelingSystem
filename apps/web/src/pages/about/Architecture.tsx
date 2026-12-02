/**
 * Layered architecture of the system (thesis 3.5, SPEC §6): layers L_UI … L_Storage, the ten modules
 * with their English thesis names and the two feedback arrows E → S′ and E → U′. Inline SVG drawn
 * with the theme's CSS variables (fill/stroke utilities map to them), so it follows light/dark; the
 * same facts are repeated as text under the picture.
 */
import { Fragment, type ReactNode } from "react";
import type { DictKey } from "../../i18n/dict.ts";
import { useI18n } from "../../i18n/index.tsx";

// ───────────────────────────── geometry ─────────────────────────────

const W = 640;
const BOX_W = 100;
const BOX_H = 46;
const COL = [16, 134, 252, 370, 488] as const; // five columns, 18 units between boxes

type Layer = "ui" | "core" | "ai" | "compute" | "storage";

const BAND: Record<Layer, { y: number; h: number }> = {
  ui: { y: 8, h: 34 },
  core: { y: 52, h: 88 },
  ai: { y: 166, h: 110 },
  compute: { y: 302, h: 88 },
  storage: { y: 406, h: 74 },
};
const HEIGHT = 488;
const LABEL_ROW = 22;

interface Box {
  x: number;
  y: number;
  w: number;
  h: number;
  cx: number;
  cy: number;
  right: number;
  bottom: number;
}

function box(col: number, layer: Layer, h = BOX_H, span = 1): Box {
  const x = COL[col] as number;
  const w = BOX_W + (span - 1) * 118;
  const y = BAND[layer].y + LABEL_ROW + 6;
  return { x, y, w, h, cx: x + w / 2, cy: y + h / 2, right: x + w, bottom: y + h };
}

const PA = box(0, "ai");
const CE = box(1, "ai");
const ML = box(2, "ai");
const DE = box(3, "ai", 74);
const SM = box(4, "core");
const LIFE = box(0, "core", BOX_H, 3);
const SCH = box(3, "compute");
const EE = box(2, "compute");
const RA = box(1, "compute");
const RM = box(4, "compute");
const KB = box(0, "storage", 34, 5);

/** Inner "RL Controller" rectangle of the Decision Engine box. */
const RL = { x: DE.x + 5, y: DE.y + 44, w: DE.w - 10, h: 24 };

const BAND_LABEL: Record<Layer, { sub: string; key: DictKey }> = {
  ui: { sub: "UI", key: "about.arch.layer.ui" },
  core: { sub: "Core", key: "about.arch.layer.core" },
  ai: { sub: "AI", key: "about.arch.layer.ai" },
  compute: { sub: "Compute", key: "about.arch.layer.compute" },
  storage: { sub: "Storage", key: "about.arch.layer.storage" },
};

const LAYER_ORDER: Layer[] = ["ui", "core", "ai", "compute", "storage"];

/** Modules per layer, with the thesis' English names (kept as in SPEC §6). */
export const LAYER_MODULES: Record<Layer, { name: string; role: DictKey }[]> = {
  ui: [],
  core: [{ name: "System Monitor", role: "about.mod.monitor" }],
  ai: [
    { name: "Problem Analyzer", role: "about.mod.analyzer" },
    { name: "Complexity Estimator", role: "about.mod.estimator" },
    { name: "ML Predictor", role: "about.mod.predictor" },
    { name: "Decision Engine", role: "about.mod.decision" },
    { name: "RL Controller", role: "about.mod.rl" },
  ],
  compute: [
    { name: "Scheduler", role: "about.mod.scheduler" },
    { name: "Execution Engine", role: "about.mod.engine" },
    { name: "Resource Manager", role: "about.mod.resources" },
    { name: "Result Aggregator", role: "about.mod.aggregator" },
  ],
  storage: [{ name: "Knowledge Base", role: "about.mod.kb" }],
};

// ───────────────────────────── drawing helpers ─────────────────────────────

function Module({ b, lines, strong }: { b: Box; lines: string[]; strong?: boolean }) {
  const first = b.cy - ((lines.length - 1) * 15) / 2 + 4.5;
  return (
    <g>
      <rect
        x={b.x}
        y={b.y}
        width={b.w}
        height={b.h}
        rx={8}
        className={`fill-surface ${strong ? "stroke-accent" : "stroke-line-strong"}`}
        strokeWidth={strong ? 1.6 : 1}
      />
      <text
        x={b.cx}
        textAnchor="middle"
        fontSize={13}
        fontWeight={600}
        className="fill-fg"
        y={strong ? b.y + 19 : first}
      >
        {lines.map((l, i) => (
          <tspan key={l} x={b.cx} dy={i === 0 ? 0 : 15}>
            {l}
          </tspan>
        ))}
      </text>
    </g>
  );
}

function Arrow({
  d,
  className,
  dashed,
  marker,
}: {
  d: string;
  className: string;
  dashed?: boolean;
  marker: string;
}) {
  return (
    <path
      d={d}
      fill="none"
      strokeWidth={1.6}
      strokeLinejoin="round"
      strokeLinecap="round"
      {...(dashed ? { strokeDasharray: "5 3" } : {})}
      markerEnd={`url(#${marker})`}
      className={className}
    />
  );
}

function Label({
  x,
  y,
  anchor = "start",
  className,
  children,
}: {
  x: number;
  y: number;
  anchor?: "start" | "middle" | "end";
  className: string;
  children: ReactNode;
}) {
  return (
    <text
      x={x}
      y={y}
      textAnchor={anchor}
      fontSize={11.5}
      fontWeight={600}
      className={className}
      stroke="var(--sunken)"
      strokeWidth={3}
      paintOrder="stroke"
    >
      {children}
    </text>
  );
}

function LayerLabel({ layer, text }: { layer: Layer; text: string }) {
  const { y } = BAND[layer];
  const right = layer === "storage";
  return (
    <text
      x={right ? W - 14 : 14}
      y={y + 16}
      textAnchor={right ? "end" : "start"}
      fontSize={11.5}
      className="fill-muted"
    >
      <tspan fontWeight={700} className="fill-fg">
        L
      </tspan>
      <tspan fontWeight={700} fontSize={9} dy={2.5} className="fill-fg">
        {BAND_LABEL[layer].sub}
      </tspan>
      <tspan dy={-2.5}>{`  ·  ${text}`}</tspan>
    </text>
  );
}

// ───────────────────────────── component ─────────────────────────────

export function Architecture() {
  const { t } = useI18n();
  const arrow = "stroke-muted";
  const s = "stroke-accent";
  const u = "stroke-warn";
  const sLabel = "fill-accent";
  const uLabel = "fill-warn";

  // Feedback paths. E → S′: the monitor's left edge → above the Decision Engine → down into it.
  const sx = DE.cx + 30;
  const sPath = `M ${SM.x} ${SM.cy} H ${sx} V ${DE.y}`;
  // E → U′: down the free slot of the AI band, along the gap, into the Scheduler's top edge.
  const ux = SM.right - 16;
  const lane = (BAND.ai.y + BAND.ai.h + BAND.compute.y) / 2;
  const ulx = SCH.right - 20;
  const uPath = `M ${ux} ${SM.bottom} V ${lane} H ${ulx} V ${SCH.y}`;
  const dsx = DE.cx - 24;

  return (
    <section
      // biome-ignore lint/a11y/noNoninteractiveTabindex: a horizontally scrollable region must be focusable (WCAG 2.1.1)
      tabIndex={0}
      aria-label={t("about.arch.region")}
      className="max-w-full overflow-x-auto rounded-lg [scrollbar-width:thin]"
    >
      <svg
        role="img"
        aria-labelledby="arch-title arch-desc"
        viewBox={`0 0 ${W} ${HEIGHT}`}
        data-testid="architecture"
        className="block h-auto w-full min-w-[560px] font-sans"
      >
        <title id="arch-title">{t("about.arch.label")}</title>
        <desc id="arch-desc">{t("about.arch.desc")}</desc>
        <defs>
          {[
            ["ah-muted", "fill-muted"],
            ["ah-s", "fill-accent"],
            ["ah-u", "fill-warn"],
          ].map(([id, cls]) => (
            <marker
              key={id}
              id={id}
              viewBox="0 0 10 10"
              refX={9}
              refY={5}
              markerWidth={7}
              markerHeight={7}
              orient="auto-start-reverse"
            >
              <path d="M 0 0 L 10 5 L 0 10 z" className={cls} />
            </marker>
          ))}
        </defs>

        {/* bands */}
        {LAYER_ORDER.map((layer) => (
          <Fragment key={layer}>
            <rect
              x={4}
              y={BAND[layer].y}
              width={W - 8}
              height={BAND[layer].h}
              rx={10}
              className="fill-sunken stroke-line"
              strokeWidth={1}
            />
            <LayerLabel layer={layer} text={t(BAND_LABEL[layer].key)} />
          </Fragment>
        ))}

        {/* L_Core */}
        <rect
          x={LIFE.x}
          y={LIFE.y}
          width={LIFE.w}
          height={LIFE.h}
          rx={8}
          className="fill-surface stroke-line-strong"
          strokeDasharray="4 3"
        />
        <text
          x={LIFE.cx}
          y={LIFE.cy + 4.5}
          textAnchor="middle"
          fontSize={12.5}
          className="fill-muted"
        >
          {t("about.arch.core.box")}
        </text>
        <Module b={SM} lines={["System", "Monitor"]} />

        {/* L_AI */}
        <Module b={PA} lines={["Problem", "Analyzer"]} />
        <Module b={CE} lines={["Complexity", "Estimator"]} />
        <Module b={ML} lines={["ML", "Predictor"]} />
        <Module b={DE} lines={["Decision", "Engine"]} strong />
        <rect
          x={RL.x}
          y={RL.y}
          width={RL.w}
          height={RL.h}
          rx={6}
          className="fill-accent-soft stroke-accent"
          strokeWidth={1}
        />
        <text
          x={DE.cx}
          y={RL.y + 16}
          textAnchor="middle"
          fontSize={11}
          fontWeight={600}
          className="fill-accent"
        >
          RL Controller
        </text>

        {/* L_Compute */}
        <Module b={SCH} lines={["Scheduler"]} />
        <Module b={EE} lines={["Execution", "Engine"]} />
        <Module b={RA} lines={["Result", "Aggregator"]} />
        <Module b={RM} lines={["Resource", "Manager"]} />

        {/* L_Storage */}
        <rect
          x={KB.x}
          y={KB.y}
          width={KB.w}
          height={KB.h}
          rx={8}
          className="fill-surface stroke-line-strong"
        />
        <text
          x={KB.cx}
          y={KB.cy + 4.5}
          textAnchor="middle"
          fontSize={13}
          fontWeight={600}
          className="fill-fg"
        >
          Knowledge Base · K = (X, S, Z, E)
        </text>

        {/* main flow */}
        <Arrow marker="ah-muted" className={arrow} d={`M ${PA.right} ${PA.cy} H ${CE.x}`} />
        <Arrow marker="ah-muted" className={arrow} d={`M ${CE.right} ${CE.cy} H ${ML.x}`} />
        <Arrow marker="ah-muted" className={arrow} d={`M ${ML.right} ${ML.cy} H ${DE.x}`} />
        <Arrow marker="ah-muted" className={arrow} d={`M ${dsx} ${DE.bottom} V ${SCH.y}`} />
        <Arrow marker="ah-muted" className={arrow} d={`M ${RM.x} ${RM.cy} H ${SCH.right}`} />
        <Arrow marker="ah-muted" className={arrow} d={`M ${SCH.x} ${SCH.cy} H ${EE.right}`} />
        <Arrow marker="ah-muted" className={arrow} d={`M ${EE.x} ${EE.cy} H ${RA.right}`} />
        <Arrow marker="ah-muted" className={arrow} d={`M ${RA.cx} ${RA.bottom} V ${KB.y}`} />
        <Label x={dsx - 6} y={(DE.bottom + SCH.y) / 2 + 4} anchor="end" className="fill-muted">
          U
        </Label>
        <Label x={RA.cx + 6} y={(RA.bottom + KB.y) / 2 + 4} className="fill-muted">
          Z, E → K
        </Label>

        {/* feedback */}
        <Arrow marker="ah-s" className={s} d={sPath} dashed />
        <Arrow marker="ah-u" className={u} d={uPath} dashed />
        <Label x={sx - 8} y={SM.cy + 20} anchor="end" className={sLabel}>
          E → S′
        </Label>
        <Label x={ux + 6} y={(SM.bottom + lane) / 2 + 4} className={uLabel}>
          E → U′
        </Label>
      </svg>
    </section>
  );
}
