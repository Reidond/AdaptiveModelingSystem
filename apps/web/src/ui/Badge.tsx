import type { ReactNode } from "react";
import type { RunState } from "../../shared/api.ts";
import { useI18n } from "../i18n/index.tsx";
import { cn } from "./cn.ts";

export type Tone =
  | "neutral"
  | "accent"
  | "ok"
  | "bad"
  | "warn"
  | "base"
  | "adaptive"
  | "intelligent";

const TONE: Record<Tone, string> = {
  neutral: "bg-sunken text-muted",
  accent: "bg-accent-soft text-accent",
  ok: "bg-ok-soft text-ok",
  bad: "bg-bad-soft text-bad",
  warn: "bg-warn-soft text-warn",
  base: "bg-tier-base-soft text-tier-base",
  adaptive: "bg-tier-adaptive-soft text-tier-adaptive",
  intelligent: "bg-tier-intelligent-soft text-tier-intelligent",
};

export function Badge({
  tone = "neutral",
  children,
  className,
  dot,
  testId,
  title,
  state,
  wrap = false,
}: {
  tone?: Tone;
  children: ReactNode;
  className?: string;
  dot?: boolean;
  testId?: string;
  title?: string;
  /** Machine-readable state of the badge (`data-state`). */
  state?: string;
  /** Let a long label wrap onto a second line instead of overflowing a narrow card (default: one line). */
  wrap?: boolean;
}) {
  return (
    <span
      data-testid={testId}
      data-state={state}
      title={title}
      className={cn(
        "inline-flex max-w-full items-center gap-1.5 rounded-xl px-2.5 py-0.5 text-xs font-semibold leading-5",
        wrap ? "whitespace-normal text-left" : "whitespace-nowrap",
        TONE[tone],
        className,
      )}
    >
      {dot && <span aria-hidden="true" className="size-1.5 shrink-0 rounded-full bg-current" />}
      {children}
    </span>
  );
}

/** Strategy tier of table 2.1: base / adaptive / intelligent. */
export function TierBadge({
  tier,
}: {
  tier: "base" | "adaptive" | "intelligent" | null | undefined;
}) {
  const { t } = useI18n();
  if (!tier) return <span className="text-muted">{t("common.none")}</span>;
  return (
    <Badge tone={tier} testId="tier-badge" title={t(`tier.${tier}.desc`)}>
      {t(`tier.${tier}`)}
    </Badge>
  );
}

const STATUS_TONE: Record<RunState, Tone> = {
  queued: "neutral",
  running: "accent",
  iterating: "accent",
  succeeded: "ok",
  failed: "bad",
  cancelled: "warn",
};

/** True for a run that finished without meeting its criteria (e.g. the iteration limit was reached). */
export const isUnmet = (status: RunState, outcome?: string | null): boolean =>
  status === "succeeded" && !!outcome && outcome !== "converged";

/** i18n key of the label every status view uses: the badge, the dashboard run picker, … */
export const runStatusKey = (
  status: RunState,
  outcome?: string | null,
): "status.unmet" | `status.${RunState}` =>
  isUnmet(status, outcome) ? "status.unmet" : `status.${status}`;

/**
 * Lifecycle status of a run. A run that finished without meeting its criteria (`outcome` ≠ "converged", e.g. the
 * iteration limit was reached) is not a success: it reads "Finished · ε not reached" in the warning tone. The
 * lifecycle status itself stays what the API says (`data-state` is `succeeded` or `unmet`).
 */
export function StatusBadge({ status, outcome }: { status: RunState; outcome?: string | null }) {
  const { t } = useI18n();
  if (isUnmet(status, outcome)) {
    return (
      <Badge
        tone="warn"
        dot
        testId="status-badge"
        state="unmet"
        wrap
        title={outcome === "max-iterations" ? t("outcome.max-iterations") : undefined}
      >
        {t("status.unmet")}
      </Badge>
    );
  }
  return (
    <Badge tone={STATUS_TONE[status]} dot testId="status-badge" state={status}>
      {t(runStatusKey(status, outcome))}
    </Badge>
  );
}

/** Marks numbers that come from the demo solver / the virtual cluster (SPEC §9). */
export function SimulatedBadge() {
  const { t } = useI18n();
  return (
    <Badge tone="warn" testId="simulated-badge">
      {t("common.simulated")}
    </Badge>
  );
}
