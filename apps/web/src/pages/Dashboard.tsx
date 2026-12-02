import { useI18n } from "../i18n/index.tsx";
import { PageHeading } from "../ui/Page.tsx";
import { useTitle } from "./useTitle.ts";

export function Dashboard() {
  const { t } = useI18n();
  useTitle(t("nav.dashboard"));
  return <PageHeading title={t("dashboard.title")} />;
}
