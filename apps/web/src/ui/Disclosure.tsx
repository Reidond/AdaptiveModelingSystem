import { Collapsible, CollapsiblePanel, CollapsibleTrigger } from "@ui-sdk/react/collapsible";
import type { ReactNode } from "react";
import { cn } from "./cn.ts";

/** A show/hide section (animated height from the SDK's `--collapsible-panel-height`). */
export function Disclosure({
  summary,
  children,
  defaultOpen,
  open,
  onOpenChange,
  testId,
  className,
  keepMounted,
}: {
  summary: ReactNode;
  children: ReactNode;
  defaultOpen?: boolean;
  open?: boolean;
  onOpenChange?: (open: boolean) => void;
  testId?: string;
  className?: string;
  /** Keep the panel in the DOM while closed (e.g. a chart that should not remount). */
  keepMounted?: boolean;
}) {
  return (
    <Collapsible
      data-testid={testId}
      {...(defaultOpen === undefined ? {} : { defaultOpen })}
      {...(open === undefined ? {} : { open })}
      {...(onOpenChange ? { onOpenChange: (o: boolean) => onOpenChange(o) } : {})}
      className={className}
    >
      <CollapsibleTrigger className="group flex min-h-9 cursor-pointer items-center gap-2 rounded-lg px-1 py-1 text-left text-sm font-medium text-accent transition-colors hover:text-fg">
        <svg
          aria-hidden="true"
          viewBox="0 0 24 24"
          className="size-4 shrink-0 transition-transform duration-200 ease-out-strong group-data-open:rotate-90"
          fill="none"
          stroke="currentColor"
          strokeWidth="2.2"
          strokeLinecap="round"
          strokeLinejoin="round"
        >
          <path d="m9 6 6 6-6 6" />
        </svg>
        {summary}
      </CollapsibleTrigger>
      <CollapsiblePanel
        {...(keepMounted ? { keepMounted } : {})}
        className={cn(
          "h-(--collapsible-panel-height) overflow-hidden transition-[height] duration-200 ease-out-strong data-ending-style:h-0 data-starting-style:h-0 motion-reduce:transition-none",
        )}
      >
        <div className="pt-2">{children}</div>
      </CollapsiblePanel>
    </Collapsible>
  );
}
