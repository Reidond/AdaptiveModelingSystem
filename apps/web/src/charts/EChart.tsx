import type { ECharts } from "echarts/core";
import { useEffect, useRef, useState } from "react";
import { useI18n } from "../i18n/index.tsx";
import { cn } from "../ui/cn.ts";
import type { Option } from "./options.ts";

const reducedMotion = (): boolean =>
  typeof matchMedia === "function" && matchMedia("(prefers-reduced-motion: reduce)").matches;

/**
 * ECharts in a fixed-height box (no layout shift). The ECharts runtime is a lazy chunk; until it loads
 * a skeleton is shown. `role="img"` + `aria-label` name the chart; every chart is paired with a data
 * table (see `ChartCard`) for screen-reader and keyboard users.
 */
export function EChart({
  option,
  height = 280,
  renderer = "svg",
  label,
  testId,
  className,
}: {
  option: Option;
  height?: number;
  /** `canvas` for dense heatmaps (tens of thousands of cells); `svg` otherwise. */
  renderer?: "svg" | "canvas";
  label: string;
  testId?: string;
  className?: string;
}) {
  const { t } = useI18n();
  const host = useRef<HTMLDivElement>(null);
  const chart = useRef<ECharts | null>(null);
  const latest = useRef(option);
  latest.current = option;
  const [ready, setReady] = useState(false);

  // The instance is created once per renderer; options flow through the effect below.
  useEffect(() => {
    let disposed = false;
    let observer: ResizeObserver | undefined;
    void import("./echarts-setup.ts").then(({ echarts }) => {
      const el = host.current;
      if (disposed || !el) return;
      const instance = echarts.init(el, undefined, { renderer });
      chart.current = instance;
      instance.setOption({ ...latest.current, ...(reducedMotion() ? { animation: false } : {}) });
      observer = new ResizeObserver(() => instance.resize());
      observer.observe(el);
      setReady(true);
    });
    return () => {
      disposed = true;
      observer?.disconnect();
      chart.current?.dispose();
      chart.current = null;
      setReady(false);
    };
  }, [renderer]);

  useEffect(() => {
    chart.current?.setOption(
      { ...option, ...(reducedMotion() ? { animation: false } : {}) },
      { replaceMerge: ["series", "xAxis", "yAxis", "visualMap"] },
    );
  }, [option]);

  return (
    <div className={cn("relative", className)} style={{ height }}>
      <div
        ref={host}
        role="img"
        aria-label={label}
        data-testid={testId}
        data-ready={ready ? "true" : "false"}
        className="size-full"
      />
      {!ready && (
        <div
          aria-hidden="true"
          className="ams-skeleton absolute inset-0 grid place-items-center rounded-lg text-xs text-muted"
        >
          {t("chart.loading")}
        </div>
      )}
    </div>
  );
}
