import type { ReactNode } from "react";
import { useI18n } from "../i18n/index.tsx";
import { ApiError } from "../lib/api.ts";
import { Button } from "./Button.tsx";
import { cn } from "./cn.ts";

/** Placeholder block with a shimmer; give it the size of the content it stands for (no layout shift). */
export function Skeleton({ className }: { className?: string }) {
  return <div aria-hidden="true" className={cn("ams-skeleton rounded-md", className)} />;
}

export function Spinner({ className }: { className?: string }) {
  return (
    <svg
      aria-hidden="true"
      viewBox="0 0 24 24"
      className={cn("size-4 animate-spin motion-reduce:animate-none", className)}
      fill="none"
      stroke="currentColor"
      strokeWidth="3"
      strokeLinecap="round"
    >
      <path d="M12 3a9 9 0 1 0 9 9" />
    </svg>
  );
}

export function ErrorState({
  error,
  onRetry,
  title,
  compact,
}: {
  error?: unknown;
  onRetry?: () => void;
  title?: string;
  compact?: boolean;
}) {
  const { t } = useI18n();
  const message = error instanceof ApiError || error instanceof Error ? error.message : undefined;
  return (
    <div
      role="alert"
      className={cn(
        "rounded-xl border border-bad/30 bg-bad-soft text-sm",
        compact ? "px-3 py-2" : "p-4",
      )}
    >
      <p className="m-0 font-medium text-bad">{title ?? t("common.loadError")}</p>
      {message && <p className="mt-1 mb-0 break-words text-muted">{message}</p>}
      {onRetry && (
        <Button size="sm" className="mt-3" onClick={onRetry}>
          {t("common.retry")}
        </Button>
      )}
    </div>
  );
}

export function EmptyState({
  title,
  children,
  action,
  className,
}: {
  title: string;
  children?: ReactNode;
  action?: ReactNode;
  className?: string;
}) {
  return (
    <div
      className={cn(
        "grid place-items-center rounded-xl border border-dashed border-line-strong bg-sunken/60 px-6 py-10 text-center",
        className,
      )}
    >
      <div className="max-w-md">
        <p className="m-0 text-base font-semibold">{title}</p>
        {children && <div className="mt-1.5 text-sm text-muted">{children}</div>}
        {action && <div className="mt-4 flex flex-wrap justify-center gap-2">{action}</div>}
      </div>
    </div>
  );
}
