import { useEffect } from "react";
import { useI18n } from "../i18n/index.tsx";

/** Sets `document.title` to “<page> — AMS”. */
export function useTitle(page: string) {
  const { t } = useI18n();
  useEffect(() => {
    document.title = `${page} — ${t("app.short")}`;
  }, [page, t]);
}
