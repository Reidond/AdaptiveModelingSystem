import { Collapsible, CollapsiblePanel, CollapsibleTrigger } from "@ui-sdk/react/collapsible";
import type { ReactNode } from "react";
import { cn } from "./cn.ts";
import { GROUP_HEADING } from "./Inputs.tsx";

const TRIGGER = {
  /** "Show more" toggle inside content: an accent-coloured link. */
  link: "px-1 text-sm font-medium text-accent hover:text-fg",
  /** A collapsible group of a form: a section heading over a divider, like every other form group. */
  section: cn(GROUP_HEADING, "w-full px-0 hover:text-accent"),
} as const;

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
  variant = "link",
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
  /** `link` for "show more" toggles, `section` for a group of form fields. */
  variant?: keyof typeof TRIGGER;
}) {
  return (
    <Collapsible
      data-testid={testId}
      {...(defaultOpen === undefined ? {} : { defaultOpen })}
      {...(open === undefined ? {} : { open })}
      {...(onOpenChange ? { onOpenChange: (o: boolean) => onOpenChange(o) } : {})}
      className={cn(variant === "section" && "border-t border-line pt-1", className)}
    >
      <CollapsibleTrigger
        className={cn(
          "group flex min-h-9 cursor-pointer items-center gap-2 rounded-lg py-1 text-left transition-colors duration-150",
          TRIGGER[variant],
        )}
      >
        <svg
          aria-hidden="true"
          viewBox="0 0 24 24"
          className={cn(
            "size-4 shrink-0 transition-transform duration-200 ease-out-strong group-data-open:rotate-90",
            variant === "section" && "text-muted",
          )}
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
      {/* Overflow is hidden for the height animation; the 4 px inset keeps focus rings inside visible. */}
      <CollapsiblePanel
        {...(keepMounted ? { keepMounted } : {})}
        className="-mx-1 h-(--collapsible-panel-height) overflow-hidden px-1 transition-[height] duration-200 ease-out-strong data-ending-style:h-0 data-starting-style:h-0 motion-reduce:transition-none"
      >
        <div className={variant === "section" ? "pt-2 pb-1" : "pt-2"}>{children}</div>
      </CollapsiblePanel>
    </Collapsible>
  );
}
