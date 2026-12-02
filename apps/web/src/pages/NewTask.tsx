import { useI18n } from "../i18n/index.tsx";
import { PageHeading } from "../ui/Page.tsx";
import { useTitle } from "./useTitle.ts";

export function NewTask() {
  const { t } = useI18n();
  useTitle(t("nav.newTask"));
  return <PageHeading title={t("newTask.title")} />;
}
