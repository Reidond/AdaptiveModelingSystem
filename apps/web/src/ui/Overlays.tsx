import {
  Dialog,
  DialogBackdrop,
  DialogClose,
  DialogContent,
  DialogDescription,
  DialogTitle,
} from "@ui-sdk/react/dialog";
import { Tooltip, TooltipContent, TooltipTrigger } from "@ui-sdk/react/tooltip";
import type { ReactNode } from "react";
import { useI18n } from "../i18n/index.tsx";
import { Button } from "./Button.tsx";

/** Modal dialog (focus trap, Escape, return focus handled by the SDK). */
export function Modal({
  open,
  onOpenChange,
  title,
  description,
  children,
  footer,
  testId,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  title: string;
  description?: string;
  children?: ReactNode;
  footer?: ReactNode;
  testId?: string;
}) {
  const { t } = useI18n();
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogBackdrop className="fixed inset-0 z-40 bg-black/40 transition-opacity duration-200 data-ending-style:opacity-0 data-starting-style:opacity-0 motion-reduce:transition-none" />
      <DialogContent
        data-testid={testId}
        className="fixed top-1/2 left-1/2 z-50 m-0 max-h-[calc(100dvh-2rem)] w-[min(28rem,calc(100vw-2rem))] -translate-x-1/2 -translate-y-1/2 overflow-y-auto rounded-2xl border border-line bg-raised p-5 text-fg shadow-pop transition-[opacity,scale] duration-200 ease-out-strong data-ending-style:scale-95 data-ending-style:opacity-0 data-starting-style:scale-95 data-starting-style:opacity-0 motion-reduce:transition-none"
      >
        <DialogTitle className="m-0 text-lg font-semibold">{title}</DialogTitle>
        {description && (
          <DialogDescription className="mt-1.5 mb-0 text-sm text-muted">
            {description}
          </DialogDescription>
        )}
        {children && <div className="mt-4">{children}</div>}
        <div className="mt-5 flex justify-end gap-2">
          {footer ?? <DialogClose render={<Button />}>{t("common.close")}</DialogClose>}
        </div>
      </DialogContent>
    </Dialog>
  );
}

/** A small “?” that explains a term on hover/focus (plain text only). */
export function InfoTip({ text, label }: { text: string; label: string }) {
  return (
    <Tooltip delay={200} type="description">
      <TooltipTrigger
        aria-label={label}
        className="relative inline-grid size-[18px] shrink-0 cursor-help place-items-center rounded-full border border-line-strong text-[11px] font-semibold leading-none text-muted transition-colors before:absolute before:-inset-[9px] before:content-[''] hover:border-accent hover:text-accent"
      >
        ?
      </TooltipTrigger>
      <TooltipContent className="z-50 max-w-72 origin-(--transform-origin) rounded-lg border border-line bg-raised px-3 py-2 text-xs leading-relaxed text-fg shadow-pop transition-[opacity,scale] duration-150 data-ending-style:scale-95 data-ending-style:opacity-0 data-starting-style:scale-95 data-starting-style:opacity-0 data-instant:transition-none motion-reduce:transition-none">
        {text}
      </TooltipContent>
    </Tooltip>
  );
}
