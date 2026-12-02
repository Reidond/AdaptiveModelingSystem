import {
  Toast,
  ToastClose,
  ToastDescription,
  ToastRegion,
  ToastTitle,
  toast,
} from "@ui-sdk/react/toast";
import { useI18n } from "../i18n/index.tsx";

/** Mount once near the app root. Toasts are fired with `notify(...)` from anywhere. */
export function Toaster() {
  const { t } = useI18n();
  return (
    <ToastRegion
      className="ams-toast-region"
      pendingAnnouncement={t("common.loading")}
      aria-label={t("a11y.notifications")}
    >
      {() => (
        <Toast className="ams-toast">
          <div className="ams-toast-body">
            <ToastTitle className="ams-toast-title" />
            <ToastDescription className="ams-toast-desc" />
          </div>
          <ToastClose aria-label={t("a11y.dismiss")} className="ams-toast-close">
            <svg
              aria-hidden="true"
              viewBox="0 0 24 24"
              width="16"
              height="16"
              fill="none"
              stroke="currentColor"
              strokeWidth="2"
              strokeLinecap="round"
            >
              <path d="M6 6l12 12M18 6L6 18" />
            </svg>
          </ToastClose>
        </Toast>
      )}
    </ToastRegion>
  );
}

export type NotifyKind = "success" | "info" | "warning" | "error";

/** Fires a toast (run events, errors). */
export function notify(kind: NotifyKind, title: string, description?: string): string {
  const options = description ? { description } : {};
  return toast[kind](title, options);
}
