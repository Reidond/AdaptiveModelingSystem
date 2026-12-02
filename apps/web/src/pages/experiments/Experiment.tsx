import { useParams } from "react-router";
import { useI18n } from "../../i18n/index.tsx";
import { PageHeading } from "../../ui/Page.tsx";
import { useTitle } from "../useTitle.ts";

/** `/experiments/:id` — one thesis experiment (stub: replaced in the experiments work package). */
export function ExperimentPage() {
  const { t } = useI18n();
  const { id } = useParams();
  useTitle(`${t("nav.experiments")} ${id ?? ""}`);
  return <PageHeading title={`${t("experiments.title")}: ${id ?? ""}`} />;
}
