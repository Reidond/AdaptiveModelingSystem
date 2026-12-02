import { clockOfTiming, type TimingLabel } from "../features/run/clock.ts";
import { useI18n } from "../i18n/index.tsx";
import { Badge, type Tone } from "./Badge.tsx";

const TONE: Record<TimingLabel, Tone> = {
  "edge-roundtrip": "accent",
  browser: "ok",
  node: "ok",
  mixed: "neutral",
  // A modelled number is never dressed up as a measurement: warning tone, like the simulated badge.
  simulated: "warn",
  "work-model": "warn",
};

/**
 * Where a displayed time comes from (the `timing` label of the API): a short badge with the full explanation as its
 * tooltip. Renders nothing for a missing / unknown label (e.g. an experiment payload cached by an older version).
 */
export function TimingBadge({
  source,
  testId = "timing-badge",
  className,
}: {
  source: string | null | undefined;
  testId?: string;
  className?: string;
}) {
  const { t } = useI18n();
  const label = clockOfTiming(source);
  if (!label) return null;
  return (
    <Badge
      tone={TONE[label]}
      testId={testId}
      state={label}
      title={t(`timing.${label}.hint`)}
      {...(className ? { className } : {})}
    >
      {t(`timing.${label}`)}
    </Badge>
  );
}
