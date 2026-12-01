import { Card, PageHeading } from "../components/ui.tsx";
import type { DictKey } from "../i18n/dict.ts";
import { useI18n } from "../i18n/index.tsx";
import { useTitle } from "./useTitle.ts";

/** Pipeline X → C(X) → S → U → Z → E → K (thesis 2.40 / 3.33 / 3.37). */
const STEPS: { symbol: string; key: DictKey }[] = [
  { symbol: "X", key: "about.step.X" },
  { symbol: "C(X)", key: "about.step.C" },
  { symbol: "S", key: "about.step.S" },
  { symbol: "U", key: "about.step.U" },
  { symbol: "Z", key: "about.step.Z" },
  { symbol: "E", key: "about.step.E" },
  { symbol: "K", key: "about.step.K" },
];

export function About() {
  const { t } = useI18n();
  useTitle(t("nav.about"));
  return (
    <>
      <PageHeading title={t("about.title")} />
      <p className="mt-0 max-w-3xl text-base leading-relaxed" data-testid="about-summary">
        {t("about.summary")}
      </p>

      <Card title={t("about.pipeline")} className="mt-6">
        <ol
          aria-label={t("about.pipelineLabel")}
          data-testid="pipeline"
          className="m-0 flex list-none flex-wrap items-stretch gap-x-1 gap-y-3 p-0"
        >
          {STEPS.map((s, i) => (
            <li key={s.symbol} className="flex items-center gap-1">
              <div className="flex min-w-24 flex-col items-center rounded-lg border border-line bg-sunken px-3 py-2 text-center">
                <span className="font-[family-name:var(--font-math)] text-xl italic text-accent">
                  {s.symbol}
                </span>
                <span className="mt-0.5 text-xs leading-tight text-muted">{t(s.key)}</span>
              </div>
              {i < STEPS.length - 1 && (
                <span aria-hidden="true" className="px-1 text-lg text-muted">
                  →
                </span>
              )}
            </li>
          ))}
        </ol>
        <p className="mb-0 mt-4 text-sm text-muted">{t("about.feedback")}</p>
      </Card>

      <p className="mt-6 max-w-3xl text-sm text-muted">{t("about.honesty")}</p>
    </>
  );
}
