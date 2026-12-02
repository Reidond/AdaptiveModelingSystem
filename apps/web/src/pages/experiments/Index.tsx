import { useI18n } from "../../i18n/index.tsx";
import { PageHeading } from "../../ui/Page.tsx";
import { useTitle } from "../useTitle.ts";

/** `/experiments` — index of the thesis experiments (stub: replaced in the experiments work package). */
export function ExperimentsIndexPage() {
  const { t } = useI18n();
  useTitle(t("nav.experiments"));
  return <PageHeading title={t("experiments.title")} lead={t("experiments.lead")} />;
}
