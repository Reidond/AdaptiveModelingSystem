import { useI18n } from "../i18n/index.tsx";
import { PageHeading } from "../ui/Page.tsx";
import { useTitle } from "./useTitle.ts";

export function RunPage() {
  const { t } = useI18n();
  useTitle(t("run.title"));
  return <PageHeading title={t("run.title")} />;
}
