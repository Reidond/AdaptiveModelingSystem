import { useI18n } from "../../i18n/index.tsx";
import { PageHeading } from "../../ui/Page.tsx";
import { useTitle } from "../useTitle.ts";

/** `/ml-rl` — model registry, training curves, depth sweep, RL dynamics (stub: replaced in the KB / ML-RL / About work package). */
export function MlRlPage() {
  const { t } = useI18n();
  useTitle(t("nav.mlRl"));
  return <PageHeading title={t("mlrl.title")} lead={t("mlrl.lead")} />;
}
