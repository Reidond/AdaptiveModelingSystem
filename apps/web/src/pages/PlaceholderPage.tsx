import { Card, PageHeading, PlaceholderBadge } from "../components/ui.tsx";
import type { DictKey } from "../i18n/dict.ts";
import { useI18n } from "../i18n/index.tsx";
import { useTitle } from "./useTitle.ts";

interface Props {
  title: DictKey;
  lead: DictKey;
  items: DictKey[];
  milestone: DictKey;
}

/** Shared shell for pages whose content lands in a later milestone. */
export function PlaceholderPage({ title, lead, items, milestone }: Props) {
  const { t } = useI18n();
  useTitle(t(title));
  return (
    <>
      <PageHeading title={t(title)} lead={t(lead)} />
      <PlaceholderBadge milestone={t(milestone)} />
      <Card title={t("placeholder.contents")}>
        <ul className="m-0 list-disc space-y-1.5 pl-5 text-[15px] text-fg">
          {items.map((k) => (
            <li key={k}>{t(k)}</li>
          ))}
        </ul>
      </Card>
    </>
  );
}

export const ExperimentsPage = () => (
  <PlaceholderPage
    title="experiments.title"
    lead="experiments.lead"
    items={["experiments.i1", "experiments.i2", "experiments.i3"]}
    milestone="experiments.milestone"
  />
);

export const KnowledgeBasePage = () => (
  <PlaceholderPage
    title="kb.title"
    lead="kb.lead"
    items={["kb.i1", "kb.i2", "kb.i3"]}
    milestone="kb.milestone"
  />
);

export const MlRlPage = () => (
  <PlaceholderPage
    title="mlrl.title"
    lead="mlrl.lead"
    items={["mlrl.i1", "mlrl.i2", "mlrl.i3"]}
    milestone="mlrl.milestone"
  />
);
