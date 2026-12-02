import { Meter, MeterIndicator, MeterTrack } from "@ui-sdk/react/meter";
import { Progress, ProgressIndicator, ProgressTrack } from "@ui-sdk/react/progress";
import { useI18n } from "../i18n/index.tsx";
import { cn } from "./cn.ts";

const TONE = {
  accent: "bg-accent",
  ok: "bg-ok",
  warn: "bg-warn",
  bad: "bg-bad",
} as const;

/** A labelled utilisation bar (0..100). `value === null` renders “n/a”, never a fake zero. */
export function UtilBar({
  label,
  value,
  tone = "accent",
  testId,
}: {
  label: string;
  /** Percentage 0..100 or null when the resource is unavailable. */
  value: number | null;
  tone?: keyof typeof TONE;
  testId?: string;
}) {
  const { t, fmt } = useI18n();
  return (
    <div data-testid={testId} className="min-w-0">
      <div className="mb-1 flex items-baseline justify-between gap-2 text-xs">
        <span className="truncate text-muted">{label}</span>
        <span className="tnum font-medium text-fg">
          {value === null ? t("common.na") : `${fmt.fixed(value, 1)}%`}
        </span>
      </div>
      {value === null ? (
        <div aria-hidden="true" className="h-1.5 rounded-full bg-sunken" />
      ) : (
        <Meter value={Math.max(0, Math.min(100, value))} min={0} max={100} aria-label={label}>
          <MeterTrack className="h-1.5 overflow-hidden rounded-full bg-sunken">
            <MeterIndicator
              className={cn(
                "h-full rounded-full transition-[width] duration-300 ease-out-strong",
                TONE[tone],
              )}
            />
          </MeterTrack>
        </Meter>
      )}
    </div>
  );
}

/** Run progress: iterations done / max (indeterminate while queued). */
export function RunProgress({ value, max, label }: { value: number; max: number; label: string }) {
  return (
    <Progress value={value} min={0} max={Math.max(1, max)} aria-label={label}>
      <ProgressTrack className="h-1.5 overflow-hidden rounded-full bg-sunken">
        <ProgressIndicator className="h-full rounded-full bg-accent transition-[width] duration-300 ease-out-strong" />
      </ProgressTrack>
    </Progress>
  );
}

/**
 * C(X) gauge with the C₁ / C₂ thresholds (table 2.1): three zones (base / adaptive / intelligent),
 * a marker at the value. Semantics: `role="meter"`.
 */
export function ComplexityGauge({
  value,
  c1,
  c2,
  testId,
}: {
  value: number | null;
  c1: number;
  c2: number;
  testId?: string;
}) {
  const { t, fmt } = useI18n();
  const v = value === null ? null : Math.max(0, Math.min(1, value));
  const tier = v === null ? null : v < c1 ? "base" : v < c2 ? "adaptive" : "intelligent";
  const pct = (x: number) => `${x * 100}%`;
  return (
    <div data-testid={testId} className="w-full">
      <div
        role="img"
        aria-label={
          v === null
            ? "C(X)"
            : `C(X) = ${fmt.fixed(v, 3)} — ${t(`tier.${tier ?? "base"}`)} (C₁ = ${fmt.fixed(c1, 2)}, C₂ = ${fmt.fixed(c2, 2)})`
        }
        className="relative h-3 overflow-hidden rounded-full"
      >
        <div className="absolute inset-y-0 left-0 bg-tier-base-soft" style={{ width: pct(c1) }} />
        <div
          className="absolute inset-y-0 bg-tier-adaptive-soft"
          style={{ left: pct(c1), width: pct(c2 - c1) }}
        />
        <div
          className="absolute inset-y-0 right-0 bg-tier-intelligent-soft"
          style={{ width: pct(1 - c2) }}
        />
      </div>
      {v !== null && (
        <div className="relative -mt-3 h-3" aria-hidden="true">
          <div
            className="absolute top-[-3px] h-[18px] w-[3px] -translate-x-1/2 rounded-full bg-fg shadow-[0_0_0_2px_var(--surface)] transition-[left] duration-500 ease-out-strong"
            style={{ left: pct(v) }}
          />
        </div>
      )}
      <div className="tnum relative mt-2.5 h-4 text-[11px] text-muted" aria-hidden="true">
        <span className="absolute left-0">0</span>
        <span className="absolute -translate-x-1/2" style={{ left: pct(c1) }}>
          C₁ {fmt.fixed(c1, 2)}
        </span>
        <span className="absolute -translate-x-1/2" style={{ left: pct(c2) }}>
          C₂ {fmt.fixed(c2, 2)}
        </span>
        <span className="absolute right-0">1</span>
      </div>
    </div>
  );
}
