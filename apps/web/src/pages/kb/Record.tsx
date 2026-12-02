import { useParams } from "react-router";
import { useI18n } from "../../i18n/index.tsx";
import { PageHeading } from "../../ui/Page.tsx";
import { useTitle } from "../useTitle.ts";

/** `/knowledge-base/:id` — one record (stub: replaced in the KB / ML-RL / About work package). */
export function KbRecordPage() {
  const { t } = useI18n();
  const { id } = useParams();
  useTitle(`${t("nav.knowledgeBase")} ${id ?? ""}`);
  return <PageHeading title={`${t("kb.title")}: ${id ?? ""}`} />;
}
