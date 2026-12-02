import { Field, FieldDescription, FieldError, FieldLabel } from "@ui-sdk/react/field";
import { Input, InputClear, InputGroup } from "@ui-sdk/react/input";
import {
  NumberInput,
  NumberInputControl,
  NumberInputDecrement,
  NumberInputGroup,
  NumberInputIncrement,
} from "@ui-sdk/react/number-input";
import {
  SegmentedControl,
  SegmentedControlIndicator,
  SegmentedControlItem,
} from "@ui-sdk/react/segmented-control";
import {
  Slider,
  SliderControl,
  SliderIndicator,
  SliderThumb,
  SliderTrack,
  SliderValue,
} from "@ui-sdk/react/slider";
import { Switch, SwitchThumb } from "@ui-sdk/react/switch";
import type { ReactNode } from "react";
import { cn } from "./cn.ts";

const LABEL = "mb-1.5 block text-[13px] font-medium text-fg";
const DESC = "mt-1.5 mb-0 text-xs text-muted";
const ERROR = "mt-1.5 mb-0 text-xs font-medium text-bad";

interface BaseProps {
  label: ReactNode;
  description?: ReactNode;
  /** Validation message (e.g. from the API); shows the field as invalid. */
  error?: string | undefined;
  className?: string;
  testId?: string;
  disabled?: boolean;
}

// ───────────────────────────── text ─────────────────────────────

export function TextField({
  label,
  description,
  error,
  className,
  testId,
  value,
  onValueChange,
  placeholder,
  type = "text",
  clearLabel,
  disabled,
}: BaseProps & {
  value: string;
  onValueChange: (v: string) => void;
  placeholder?: string;
  type?: "text" | "search" | "password";
  /** Accessible name of the clear button (search fields). */
  clearLabel?: string;
}) {
  return (
    <Field invalid={error ? true : undefined} disabled={disabled} className={className}>
      <FieldLabel className={LABEL}>{label}</FieldLabel>
      <InputGroup className="relative flex">
        <Input
          type={type}
          data-testid={testId}
          value={value}
          placeholder={placeholder}
          onChange={(e) => onValueChange(e.currentTarget.value)}
          className="h-9 w-full min-w-0 rounded-lg border border-line-strong bg-surface px-3 text-sm text-fg shadow-sm transition-[border-color,box-shadow] duration-150 placeholder:text-muted/70 hover:border-muted focus-visible:border-accent focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent/30 data-invalid:border-bad data-disabled:opacity-50"
        />
        {clearLabel && value && (
          <InputClear
            aria-label={clearLabel}
            className="absolute inset-y-0 right-1 my-auto grid size-7 cursor-pointer place-items-center rounded-md text-muted hover:bg-sunken hover:text-fg"
          >
            <svg
              aria-hidden="true"
              viewBox="0 0 24 24"
              className="size-4"
              fill="none"
              stroke="currentColor"
              strokeWidth="2"
              strokeLinecap="round"
            >
              <path d="M6 6l12 12M18 6L6 18" />
            </svg>
          </InputClear>
        )}
      </InputGroup>
      {description && <FieldDescription className={DESC}>{description}</FieldDescription>}
      {error && (
        <FieldError match className={ERROR}>
          {error}
        </FieldError>
      )}
    </Field>
  );
}

// ───────────────────────────── number ─────────────────────────────

const STEP_BTN =
  "grid h-full w-9 shrink-0 cursor-pointer place-items-center text-muted transition-colors hover:bg-sunken hover:text-fg active:bg-line data-disabled:cursor-not-allowed data-disabled:opacity-40 data-disabled:hover:bg-transparent";

export function NumberField({
  label,
  description,
  error,
  className,
  testId,
  value,
  onValueChange,
  min,
  max,
  step,
  suffix,
  format,
  disabled,
  decreaseLabel,
  increaseLabel,
}: BaseProps & {
  value: number | null;
  onValueChange: (v: number | null) => void;
  min?: number;
  max?: number;
  step?: number;
  suffix?: string;
  format?: Intl.NumberFormatOptions;
  decreaseLabel: string;
  increaseLabel: string;
}) {
  return (
    <Field invalid={error ? true : undefined} disabled={disabled} className={className}>
      <FieldLabel className={LABEL}>{label}</FieldLabel>
      <NumberInput
        value={value}
        onValueChange={(v) => onValueChange(v)}
        {...(min === undefined ? {} : { min })}
        {...(max === undefined ? {} : { max })}
        {...(step === undefined ? {} : { step })}
        {...(format ? { format } : {})}
      >
        <NumberInputGroup className="flex h-9 items-stretch overflow-hidden rounded-lg border border-line-strong bg-surface shadow-sm transition-[border-color,box-shadow] duration-150 hover:border-muted focus-within:border-accent focus-within:ring-2 focus-within:ring-accent/30 data-disabled:opacity-50">
          <NumberInputDecrement
            aria-label={decreaseLabel}
            className={cn(STEP_BTN, "border-r border-line")}
          >
            <svg
              aria-hidden="true"
              viewBox="0 0 24 24"
              className="size-4"
              fill="none"
              stroke="currentColor"
              strokeWidth="2"
              strokeLinecap="round"
            >
              <path d="M5 12h14" />
            </svg>
          </NumberInputDecrement>
          <NumberInputControl
            data-testid={testId}
            className="tnum min-w-0 flex-1 bg-transparent px-2 text-center text-sm text-fg focus-visible:outline-none"
          />
          {suffix && (
            <span className="grid shrink-0 place-items-center pr-2 text-xs text-muted">
              {suffix}
            </span>
          )}
          <NumberInputIncrement
            aria-label={increaseLabel}
            className={cn(STEP_BTN, "border-l border-line")}
          >
            <svg
              aria-hidden="true"
              viewBox="0 0 24 24"
              className="size-4"
              fill="none"
              stroke="currentColor"
              strokeWidth="2"
              strokeLinecap="round"
            >
              <path d="M12 5v14M5 12h14" />
            </svg>
          </NumberInputIncrement>
        </NumberInputGroup>
      </NumberInput>
      {description && <FieldDescription className={DESC}>{description}</FieldDescription>}
      {error && (
        <FieldError match className={ERROR}>
          {error}
        </FieldError>
      )}
    </Field>
  );
}

// ───────────────────────────── slider ─────────────────────────────

export function SliderField({
  label,
  description,
  error,
  className,
  testId,
  value,
  onValueChange,
  min,
  max,
  step,
  display,
  thumbLabel,
}: BaseProps & {
  value: number;
  onValueChange: (v: number) => void;
  min: number;
  max: number;
  step: number;
  /** Text shown for the current value (formatted by the caller). */
  display: ReactNode;
  /** Accessible name of the thumb (defaults to the label when it is a string). */
  thumbLabel?: string;
}) {
  return (
    <Field invalid={error ? true : undefined} className={className}>
      <div className="flex items-baseline justify-between gap-3">
        <FieldLabel className="text-[13px] font-medium text-fg">{label}</FieldLabel>
        <output
          className="tnum text-[13px] font-semibold text-fg"
          data-testid={testId ? `${testId}-value` : undefined}
        >
          {display}
        </output>
      </div>
      <Slider
        value={value}
        min={min}
        max={max}
        step={step}
        onValueChange={(v) => onValueChange(Array.isArray(v) ? (v[0] ?? value) : v)}
      >
        <SliderValue className="sr-only" />
        <SliderControl className="flex h-8 cursor-pointer touch-none items-center">
          <SliderTrack className="relative h-1.5 w-full rounded-full bg-line">
            <SliderIndicator className="rounded-full bg-accent" />
            <SliderThumb
              aria-label={thumbLabel ?? (typeof label === "string" ? label : undefined)}
              data-testid={testId}
              className="size-[18px] rounded-full border-2 border-accent bg-surface shadow-md transition-transform duration-150 has-[:focus-visible]:ring-4 has-[:focus-visible]:ring-accent/30 data-dragging:scale-110"
            />
          </SliderTrack>
        </SliderControl>
      </Slider>
      {description && <FieldDescription className={DESC}>{description}</FieldDescription>}
      {error && (
        <FieldError match className={ERROR}>
          {error}
        </FieldError>
      )}
    </Field>
  );
}

// ───────────────────────────── switch ─────────────────────────────

export function SwitchField({
  label,
  description,
  className,
  checked,
  onCheckedChange,
  testId,
  disabled,
}: BaseProps & { checked: boolean; onCheckedChange: (v: boolean) => void }) {
  return (
    <Field disabled={disabled} className={cn("flex items-start justify-between gap-4", className)}>
      <div className="min-w-0">
        <FieldLabel className="text-[13px] font-medium text-fg">{label}</FieldLabel>
        {description && <FieldDescription className={DESC}>{description}</FieldDescription>}
      </div>
      <Switch
        checked={checked}
        onCheckedChange={(v) => onCheckedChange(v === true)}
        data-testid={testId}
        className="relative mt-0.5 inline-flex h-6 w-10 shrink-0 cursor-pointer items-center rounded-full bg-line-strong p-0.5 transition-colors duration-150 data-checked:bg-accent data-disabled:cursor-not-allowed data-disabled:opacity-50 focus-visible:outline-2 focus-visible:outline-offset-2"
      >
        <SwitchThumb className="size-5 rounded-full bg-white shadow transition-transform duration-150 ease-out-strong data-checked:translate-x-4" />
      </Switch>
    </Field>
  );
}

// ───────────────────────────── segmented control ─────────────────────────────

export function Segmented<T extends string>({
  label,
  value,
  onValueChange,
  options,
  testId,
  className,
  hideLabel,
}: {
  label: string;
  value: T;
  onValueChange: (v: T) => void;
  options: { value: T; label: ReactNode; hint?: string }[];
  testId?: string;
  className?: string;
  /** Use the label only as the accessible name. */
  hideLabel?: boolean;
}) {
  return (
    <div className={className}>
      {!hideLabel && <div className={cn(LABEL, "!mb-1.5")}>{label}</div>}
      <SegmentedControl
        aria-label={label}
        data-testid={testId}
        value={value}
        onValueChange={(v) => v && onValueChange(v as T)}
        className="relative isolate inline-flex max-w-full overflow-x-auto rounded-[10px] bg-sunken p-[3px]"
      >
        <SegmentedControlIndicator className="absolute -z-10 rounded-[7px] bg-surface shadow-sm transition-[left,top,width,height] duration-200 ease-out-strong data-[activation-direction=none]:transition-none [&:not([data-visible])]:hidden top-(--segmented-control-indicator-top) left-(--segmented-control-indicator-left) h-(--segmented-control-indicator-height) w-(--segmented-control-indicator-width)" />
        {options.map((o) => (
          <SegmentedControlItem
            key={o.value}
            value={o.value}
            title={o.hint}
            className="min-h-8 cursor-pointer whitespace-nowrap rounded-[7px] px-3 py-1.5 text-[13px] font-medium text-muted transition-[color,scale] duration-150 hover:text-fg active:scale-[0.96] data-checked:text-fg data-disabled:cursor-not-allowed data-disabled:opacity-50"
          >
            {o.label}
          </SegmentedControlItem>
        ))}
      </SegmentedControl>
    </div>
  );
}
