import { useI18n } from "../../i18n/index.tsx";
import { PageHeading } from "../../ui/Page.tsx";
import { useTitle } from "../useTitle.ts";

/** `/knowledge-base` — searchable records (stub: replaced in the KB / ML-RL / About work package). */
export function KnowledgeBasePage() {
  const { t } = useI18n();
  useTitle(t("nav.knowledgeBase"));
  return <PageHeading title={t("kb.title")} lead={t("kb.lead")} />;
}
