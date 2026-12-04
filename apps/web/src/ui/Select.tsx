import {
  Select,
  SelectContent,
  SelectItem,
  SelectItemIndicator,
  SelectLabel,
  SelectTrigger,
  SelectValue,
} from "@ui-sdk/react/select";
import { type ReactNode, useId } from "react";
import { cn } from "./cn.ts";
import { CONTROL, CONTROL_H, DESC, FIELD, FOCUS, LABEL } from "./Inputs.tsx";

export interface SelectOption<T extends string = string> {
  value: T;
  label: string;
}

/**
 * A labelled single-select with the same anatomy as the other fields (label · control · hint). Options are
 * data; the SDK renders the listbox with typeahead and keyboard support.
 */
export function SelectField<T extends string>({
  label,
  description,
  value,
  onValueChange,
  options,
  placeholder,
  className,
  testId,
  hideLabel,
  disabled,
}: {
  label: string;
  /** Hint under the control. */
  description?: ReactNode;
  value: T | null;
  onValueChange: (v: T) => void;
  options: readonly SelectOption<T>[];
  placeholder?: string;
  className?: string;
  testId?: string;
  hideLabel?: boolean;
  disabled?: boolean;
}) {
  const messageId = `${useId()}-message`;
  return (
    <Select
      items={options as SelectOption<T>[]}
      value={value}
      onValueChange={(v) => v && onValueChange(v as T)}
      {...(placeholder ? { placeholder } : {})}
      {...(disabled ? { disabled } : {})}
    >
      <div data-field="" className={cn(FIELD, className)}>
        <SelectLabel className={cn(LABEL, hideLabel && "sr-only")}>{label}</SelectLabel>
        <SelectTrigger
          data-testid={testId}
          data-control=""
          {...(description ? { "aria-describedby": messageId } : {})}
          className={cn(
            CONTROL,
            CONTROL_H,
            FOCUS,
            "flex w-full min-w-0 cursor-pointer items-center justify-between gap-2 px-3 text-left data-disabled:cursor-not-allowed data-placeholder:text-muted",
          )}
        >
          <SelectValue className="min-w-0 truncate" />
          {/* Rotates on the trigger's own state: `in-data-open` also matched an open dialog around it. */}
          <svg
            aria-hidden="true"
            viewBox="0 0 24 24"
            className="size-4 shrink-0 text-muted transition-transform duration-150 [[aria-expanded=true]>&]:rotate-180"
            fill="none"
            stroke="currentColor"
            strokeWidth="2"
            strokeLinecap="round"
            strokeLinejoin="round"
          >
            <path d="m6 9 6 6 6-6" />
          </svg>
        </SelectTrigger>
        {description && (
          <div id={messageId} className="mt-1.5">
            <p className={DESC}>{description}</p>
          </div>
        )}
      </div>
      <SelectContent
        sideOffset={6}
        className="z-50 box-border max-h-(--available-height) min-w-(--anchor-width) origin-(--transform-origin) overflow-y-auto rounded-xl border border-line bg-raised p-1 text-sm text-fg shadow-pop transition-[opacity,scale] duration-150 ease-out-strong data-ending-style:scale-95 data-ending-style:opacity-0 data-starting-style:scale-95 data-starting-style:opacity-0 motion-reduce:transition-none"
      >
        {options.map((o) => (
          <SelectItem
            key={o.value}
            value={o.value}
            className="flex min-h-9 cursor-pointer items-center justify-between gap-3 rounded-lg px-2.5 py-1.5 data-highlighted:bg-accent-soft data-highlighted:text-accent data-disabled:opacity-50"
          >
            <span className="min-w-0 truncate">{o.label}</span>
            <SelectItemIndicator className="shrink-0 text-accent">
              <svg
                aria-hidden="true"
                viewBox="0 0 24 24"
                className="size-4"
                fill="none"
                stroke="currentColor"
                strokeWidth="2.5"
                strokeLinecap="round"
                strokeLinejoin="round"
              >
                <path d="m5 12 5 5 9-10" />
              </svg>
            </SelectItemIndicator>
          </SelectItem>
        ))}
      </SelectContent>
    </Select>
  );
}
