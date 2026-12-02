import type { DictKey } from "../i18n/dict.ts";
import { useI18n } from "../i18n/index.tsx";
import { type Column, DataTable } from "../ui/DataTable.tsx";
import { Card, PageHeading } from "../ui/Page.tsx";
import { Architecture, LAYER_MODULES } from "./about/Architecture.tsx";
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

const REPO = "https://github.com/Reidond/AdaptiveModelingSystem";

/** Source links (open in a new tab): the repository and the documents that define the product. */
const LINKS: { id: string; href: string; key: DictKey }[] = [
  { id: "repo", href: REPO, key: "about.src.repo" },
  { id: "spec", href: `${REPO}/blob/main/docs/SPEC.md`, key: "about.src.spec" },
  { id: "plan", href: `${REPO}/blob/main/docs/PLAN.md`, key: "about.src.plan" },
  { id: "platform", href: `${REPO}/blob/main/docs/PLATFORM.md`, key: "about.src.platform" },
  { id: "ml", href: `${REPO}/blob/main/docs/ML.md`, key: "about.src.ml" },
  { id: "deviations", href: `${REPO}/blob/main/docs/DEVIATIONS.md`, key: "about.src.deviations" },
];

/** Thesis component → implementation (SPEC §7). */
const MAPPING: { id: string; thesis: DictKey; impl: DictKey }[] = [
  { id: "ui", thesis: "about.map.ui.thesis", impl: "about.map.ui.impl" },
  { id: "core", thesis: "about.map.core.thesis", impl: "about.map.core.impl" },
  { id: "cpu", thesis: "about.map.cpu.thesis", impl: "about.map.cpu.impl" },
  { id: "cluster", thesis: "about.map.cluster.thesis", impl: "about.map.cluster.impl" },
  { id: "gpu", thesis: "about.map.gpu.thesis", impl: "about.map.gpu.impl" },
  { id: "storage", thesis: "about.map.storage.thesis", impl: "about.map.storage.impl" },
  { id: "lifecycle", thesis: "about.map.lifecycle.thesis", impl: "about.map.lifecycle.impl" },
  { id: "ml", thesis: "about.map.ml.thesis", impl: "about.map.ml.impl" },
];

const IDEAS: DictKey[] = [
  "about.idea.complexity",
  "about.idea.decomposition",
  "about.idea.hybrid",
  "about.idea.parallel",
  "about.idea.loop",
];

const LAYERS = [
  ["ui", "UI", "about.arch.layer.ui"],
  ["core", "Core", "about.arch.layer.core"],
  ["ai", "AI", "about.arch.layer.ai"],
  ["compute", "Compute", "about.arch.layer.compute"],
  ["storage", "Storage", "about.arch.layer.storage"],
] as const;

function ExternalIcon() {
  return (
    <svg
      aria-hidden="true"
      viewBox="0 0 24 24"
      className="size-3.5 shrink-0"
      fill="none"
      stroke="currentColor"
      strokeWidth="2.2"
      strokeLinecap="round"
      strokeLinejoin="round"
    >
      <path d="M14 4h6v6M20 4l-9 9M18 14v5a1 1 0 0 1-1 1H5a1 1 0 0 1-1-1V7a1 1 0 0 1 1-1h5" />
    </svg>
  );
}

/** The diagram's facts as text: layers with their modules, feedback arrows and the Knowledge Base's role. */
function ArchitectureText() {
  const { t } = useI18n();
  return (
    <div className="mt-4 flex flex-col gap-4 text-sm" data-testid="architecture-text">
      <h3 className="m-0 text-sm font-semibold">{t("about.arch.textTitle")}</h3>
      <ul className="m-0 list-none space-y-3 p-0">
        {LAYERS.map(([layer, sub, key]) => {
          const modules = LAYER_MODULES[layer];
          return (
            <li key={layer}>
              <p className="m-0">
                <span className="font-semibold">
                  L<sub>{sub}</sub>
                </span>
                <span className="text-muted"> — {t(key)}</span>
              </p>
              {modules.length > 0 && (
                <ul className="mt-1 mb-0 list-none space-y-0.5 p-0 pl-4">
                  {modules.map((m) => (
                    <li key={m.name}>
                      <span className="font-medium">{m.name}</span>
                      <span className="text-muted"> — {t(m.role)}</span>
                    </li>
                  ))}
                </ul>
              )}
            </li>
          );
        })}
      </ul>
      <ul className="m-0 list-disc space-y-1.5 pl-5 text-muted">
        <li>{t("about.arch.feedback.s")}</li>
        <li>{t("about.arch.feedback.u")}</li>
        <li>{t("about.arch.kb")}</li>
      </ul>
      <p className="m-0 text-xs text-muted">{t("about.arch.placement")}</p>
    </div>
  );
}

export function About() {
  const { t } = useI18n();
  useTitle(t("nav.about"));

  const mappingColumns: Column<(typeof MAPPING)[number]>[] = [
    {
      key: "thesis",
      header: t("about.map.colThesis"),
      className: "min-w-44 font-medium",
      cell: (r) => t(r.thesis),
    },
    { key: "impl", header: t("about.map.colImpl"), className: "min-w-72", cell: (r) => t(r.impl) },
  ];

  return (
    <>
      <PageHeading title={t("about.title")} />
      <p className="mt-0 max-w-3xl text-base leading-relaxed" data-testid="about-summary">
        {t("about.summary")}
      </p>

      <div className="mt-6 space-y-6">
        <Card title={t("about.name.title")} testId="about-name">
          <ul className="m-0 list-none space-y-1.5 p-0 text-base">
            <li lang="uk" className="font-semibold">
              {t("about.name.uk")}
            </li>
            <li lang="en" className="font-semibold">
              {t("about.name.en")}
            </li>
          </ul>
          <p className="mt-2 mb-0 text-sm text-muted">{t("about.name.short")}</p>
          <h3 className="mt-5 mb-2 text-sm font-semibold">{t("about.ideas.title")}</h3>
          <ul className="m-0 list-disc space-y-1.5 pl-5 text-sm">
            {IDEAS.map((k) => (
              <li key={k}>{t(k)}</li>
            ))}
          </ul>
        </Card>

        <Card title={t("about.pipeline")}>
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

        <Card
          id="architecture"
          title={t("about.arch.title")}
          subtitle={t("about.arch.subtitle")}
          testId="architecture-card"
        >
          <Architecture />
          <p className="mt-2 mb-0 text-xs text-muted md:hidden">{t("about.arch.scrollHint")}</p>
          <ArchitectureText />
        </Card>

        <Card title={t("about.map.title")} subtitle={t("about.map.subtitle")} testId="mapping-card">
          <DataTable
            caption={t("about.map.title")}
            columns={mappingColumns}
            rows={MAPPING}
            getKey={(r) => r.id}
            testId="mapping-table"
            rowTestId="mapping-row"
            hideCaption
          />
        </Card>

        <Card title={t("about.src.title")} testId="source-links">
          <ul className="m-0 grid list-none gap-2 p-0 sm:grid-cols-2">
            {LINKS.map((l) => (
              <li key={l.id}>
                <a
                  href={l.href}
                  target="_blank"
                  rel="noreferrer"
                  data-testid={`src-${l.id}`}
                  className="inline-flex min-h-9 items-center gap-1.5 rounded-lg text-sm font-medium text-accent underline-offset-2 hover:underline"
                >
                  {t(l.key)}
                  <ExternalIcon />
                  <span className="sr-only">({t("about.src.newTab")})</span>
                </a>
              </li>
            ))}
          </ul>
        </Card>
      </div>

      <p className="mt-6 max-w-3xl text-sm text-muted">{t("about.honesty")}</p>
    </>
  );
}
