/**
 * Form fields. Every field has the same anatomy — a label row, a control row and a message row (hint and/or
 * error) — and every bordered control the same height, radius, border, text alignment and focus ring.
 * Inside a `FieldGrid` the three rows of each field are subgrid rows of the grid, so the controls of one
 * row of fields line up even when a label wraps or only one field has a hint.
 */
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
import { type ReactNode, useId } from "react";
import { useI18n } from "../i18n/index.tsx";
import { cn } from "./cn.ts";

/**
 * The number locale of the UI language (decimal comma in Ukrainian, as in `lib/numberList.ts`). Number inputs
 * take it explicitly and are keyed by it, so their text is re-formatted when the language changes.
 */
function useNumberLocale(): string {
  return useI18n().lang === "uk" ? "uk-UA" : "en-US";
}

// ───────────────────────────── shared anatomy ─────────────────────────────

/**
 * Root of every field: a one-column grid (label · control · message); a subgrid inside `FieldGrid`. The column
 * is `minmax(0, 1fr)` so an input's intrinsic width can never push the field wider than its grid column.
 */
export const FIELD = "grid min-w-0 grid-cols-[minmax(0,1fr)] content-start";
/** Field label, fieldset legend and group label: one style everywhere. */
export const LABEL = "mb-1.5 block self-end text-[13px] leading-5 font-medium text-fg";
/** Bordered control surface (text, number, range, select trigger, text area). */
export const CONTROL =
  "rounded-lg border border-line-strong bg-surface text-sm text-fg shadow-sm transition-[border-color,box-shadow] duration-150 hover:border-muted data-disabled:opacity-50";
/** Height of every single-line control (bordered controls, segmented controls, switch and slider rows). */
export const CONTROL_H = "h-9";
export const FOCUS =
  "focus-visible:border-accent focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent/30";
export const FOCUS_WITHIN =
  "focus-within:border-accent focus-within:ring-2 focus-within:ring-accent/30";
const MESSAGE = "mt-1.5 grid gap-1";
export const DESC = "m-0 text-xs leading-4 text-muted";
export const ERROR = "m-0 text-xs leading-4 font-medium text-bad";
/** Section heading inside a form (nested parameter groups, lists of items). */
export const GROUP_HEADING = "text-[13px] leading-5 font-semibold text-fg";

const COLUMNS = { 1: "", 2: "sm:grid-cols-2", 3: "sm:grid-cols-3" } as const;

/**
 * Columns of fields. Each field's label, control and message rows are subgrid rows, so controls in one row
 * share their top edge; any other child (a group, a list, a note) spans the full width.
 */
export function FieldGrid({
  children,
  columns = 1,
  className,
  testId,
}: {
  children: ReactNode;
  columns?: 1 | 2 | 3;
  /** Extra classes, e.g. custom `sm:grid-cols-[…]` tracks. */
  className?: string;
  testId?: string;
}) {
  return (
    <div
      data-field-grid=""
      data-testid={testId}
      className={cn(
        "-mb-4 grid gap-x-4 [&>*]:pb-4 [&>:not([data-field])]:col-span-full [&>[data-field]]:row-span-3 [&>[data-field]]:grid-rows-subgrid",
        COLUMNS[columns],
        className,
      )}
    >
      {children}
    </div>
  );
}

/** Hint and error under a control that sits inside the SDK's `Field` (which wires `aria-describedby`). */
function FieldMessage({ description, error }: { description?: ReactNode; error?: string }) {
  if (!description && !error) return null;
  return (
    <div className={MESSAGE}>
      {description && <FieldDescription className={DESC}>{description}</FieldDescription>}
      {error && (
        <FieldError match className={ERROR}>
          {error}
        </FieldError>
      )}
    </div>
  );
}

/** Hint and error for controls outside the SDK's `Field`; the caller points `aria-describedby` at `id`. */
function PlainMessage({
  id,
  description,
  error,
}: {
  id: string;
  description?: ReactNode;
  error?: string | undefined;
}) {
  if (!description && !error) return null;
  return (
    <div id={id} className={MESSAGE}>
      {description && <p className={DESC}>{description}</p>}
      {error && (
        <p className={ERROR} role="alert">
          {error}
        </p>
      )}
    </div>
  );
}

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
  inputMode,
  clearLabel,
  disabled,
}: BaseProps & {
  value: string;
  onValueChange: (v: string) => void;
  placeholder?: string;
  type?: "text" | "search" | "password";
  inputMode?: "text" | "decimal" | "numeric" | "search";
  /** Accessible name of the clear button (search fields). */
  clearLabel?: string;
}) {
  return (
    <Field
      data-field=""
      invalid={error ? true : undefined}
      disabled={disabled}
      className={cn(FIELD, className)}
    >
      <FieldLabel className={LABEL}>{label}</FieldLabel>
      <InputGroup data-control="" className="relative flex">
        <Input
          type={type}
          data-testid={testId}
          value={value}
          placeholder={placeholder}
          {...(inputMode ? { inputMode } : {})}
          onChange={(e) => onValueChange(e.currentTarget.value)}
          className={cn(
            CONTROL,
            CONTROL_H,
            FOCUS,
            "w-full min-w-0 px-3 placeholder:text-muted/70 data-invalid:border-bad",
            clearLabel && "pr-9",
          )}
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
      <FieldMessage description={description} {...(error ? { error } : {})} />
    </Field>
  );
}

/** A multi-line text field (e.g. raw JSON); same label, border, focus ring and message as the other fields. */
export function TextAreaField({
  label,
  description,
  error,
  className,
  testId,
  value,
  onValueChange,
  rows = 8,
  mono,
}: BaseProps & {
  value: string;
  onValueChange: (v: string) => void;
  rows?: number;
  mono?: boolean;
}) {
  const id = useId();
  const messageId = `${id}-message`;
  const described = description || error;
  return (
    <div data-field="" className={cn(FIELD, className)}>
      <label htmlFor={id} className={LABEL}>
        {label}
      </label>
      <textarea
        id={id}
        data-control=""
        data-testid={testId}
        rows={rows}
        value={value}
        spellCheck={false}
        aria-invalid={error ? true : undefined}
        {...(described ? { "aria-describedby": messageId } : {})}
        onChange={(e) => onValueChange(e.currentTarget.value)}
        className={cn(
          CONTROL,
          FOCUS,
          "block w-full min-w-0 resize-y px-3 py-2 leading-relaxed aria-invalid:border-bad",
          mono && "font-mono text-[13px]",
        )}
      />
      <PlainMessage id={messageId} description={description} error={error} />
    </div>
  );
}

// ───────────────────────────── number ─────────────────────────────

const STEP_BTN =
  "grid h-full w-8 shrink-0 cursor-pointer place-items-center border-l border-line text-muted transition-colors duration-150 hover:bg-sunken hover:text-fg active:bg-line data-disabled:cursor-not-allowed data-disabled:opacity-40 data-disabled:hover:bg-transparent";

const MINUS = (
  <svg
    aria-hidden="true"
    viewBox="0 0 24 24"
    className="size-3.5"
    fill="none"
    stroke="currentColor"
    strokeWidth="2"
    strokeLinecap="round"
  >
    <path d="M5 12h14" />
  </svg>
);
const PLUS = (
  <svg
    aria-hidden="true"
    viewBox="0 0 24 24"
    className="size-3.5"
    fill="none"
    stroke="currentColor"
    strokeWidth="2"
    strokeLinecap="round"
  >
    <path d="M12 5v14M5 12h14" />
  </svg>
);

/** A number input. The value is left-aligned like every other control; the − / + steppers sit on the right. */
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
  const locale = useNumberLocale();
  return (
    <Field
      data-field=""
      invalid={error ? true : undefined}
      disabled={disabled}
      className={cn(FIELD, className)}
    >
      <FieldLabel className={LABEL}>{label}</FieldLabel>
      <NumberInput
        key={locale}
        locale={locale}
        value={value}
        onValueChange={(v) => onValueChange(v)}
        {...(min === undefined ? {} : { min })}
        {...(max === undefined ? {} : { max })}
        {...(step === undefined ? {} : { step })}
        {...(format ? { format } : {})}
      >
        <NumberInputGroup
          data-control=""
          className={cn(
            CONTROL,
            CONTROL_H,
            FOCUS_WITHIN,
            "flex items-stretch overflow-hidden data-invalid:border-bad",
          )}
        >
          <NumberInputControl
            data-testid={testId}
            className="tnum min-w-0 flex-1 bg-transparent px-3 text-left text-sm text-fg focus-visible:outline-none"
          />
          {suffix && (
            <span className="grid shrink-0 place-items-center pr-2.5 text-xs text-muted">
              {suffix}
            </span>
          )}
          <NumberInputDecrement aria-label={decreaseLabel} className={STEP_BTN}>
            {MINUS}
          </NumberInputDecrement>
          <NumberInputIncrement aria-label={increaseLabel} className={STEP_BTN}>
            {PLUS}
          </NumberInputIncrement>
        </NumberInputGroup>
      </NumberInput>
      <FieldMessage description={description} {...(error ? { error } : {})} />
    </Field>
  );
}

// ───────────────────────────── range ─────────────────────────────

export interface RangeEnd {
  /** Short inline label inside the control ("from" / "to"). */
  label: string;
  value: number | null;
  onValueChange: (v: number | null) => void;
  min?: number;
  max?: number;
  step?: number;
  error?: string | undefined;
  testId?: string;
}

/**
 * An interval [a, b] as ONE field: one label, one bordered control holding both ends (each with its short
 * inline label), one message row — so it lines up with single-value fields next to it.
 */
export function RangeField({
  label,
  description,
  error,
  className,
  ends,
  format,
}: Omit<BaseProps, "testId" | "disabled"> & {
  ends: [RangeEnd, RangeEnd];
  format?: Intl.NumberFormatOptions;
}) {
  const id = useId();
  const locale = useNumberLocale();
  const labelId = `${id}-label`;
  const messageId = `${id}-message`;
  const errors = [error, ...ends.map((e) => e.error)].filter((e): e is string => !!e);
  const message = errors.length > 0 ? [...new Set(errors)].join(" · ") : undefined;
  const described = description || message;
  return (
    // biome-ignore lint/a11y/useSemanticElements: a fieldset's legend is not a grid item, so it could not take the label row of the field grid; role="group" + aria-labelledby gives the same semantics.
    <div data-field="" role="group" aria-labelledby={labelId} className={cn(FIELD, className)}>
      <span id={labelId} className={LABEL}>
        {label}
      </span>
      <div
        data-control=""
        className={cn(
          CONTROL,
          CONTROL_H,
          FOCUS_WITHIN,
          "flex items-stretch overflow-hidden",
          message && "border-bad",
        )}
      >
        {ends.map((end, i) => (
          <NumberInput
            key={`${locale}-${i}`}
            locale={locale}
            value={end.value}
            onValueChange={(v) => end.onValueChange(v)}
            {...(end.min === undefined ? {} : { min: end.min })}
            {...(end.max === undefined ? {} : { max: end.max })}
            {...(end.step === undefined ? {} : { step: end.step })}
            {...(format ? { format } : {})}
            className={cn("flex min-w-0 flex-1", i > 0 && "border-l border-line")}
          >
            <NumberInputGroup className="flex min-w-0 flex-1 items-center gap-2 pl-3">
              <span aria-hidden="true" className="shrink-0 text-xs text-muted">
                {end.label}
              </span>
              <NumberInputControl
                data-testid={end.testId}
                aria-label={`${typeof label === "string" ? `${label}, ` : ""}${end.label}`}
                aria-invalid={end.error || error ? true : undefined}
                {...(described ? { "aria-describedby": messageId } : {})}
                className="tnum h-full min-w-0 flex-1 bg-transparent pr-3 text-left text-sm text-fg focus-visible:outline-none"
              />
            </NumberInputGroup>
          </NumberInput>
        ))}
      </div>
      <PlainMessage id={messageId} description={description} error={message} />
    </div>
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
    <Field data-field="" invalid={error ? true : undefined} className={cn(FIELD, className)}>
      <div className="mb-1.5 flex items-baseline justify-between gap-3 self-end">
        <FieldLabel className="text-[13px] leading-5 font-medium text-fg">{label}</FieldLabel>
        <output
          className="tnum text-[13px] leading-5 font-semibold text-fg"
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
        <SliderControl
          data-control=""
          className={cn(CONTROL_H, "flex cursor-pointer touch-none items-center")}
        >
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
      <FieldMessage description={description} {...(error ? { error } : {})} />
    </Field>
  );
}

// ───────────────────────────── switch ─────────────────────────────

/** A switch with its label above, like every other field (the switch sits in a control-height row). */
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
    <Field data-field="" disabled={disabled} className={cn(FIELD, className)}>
      <FieldLabel className={LABEL}>{label}</FieldLabel>
      <div data-control="" className={cn(CONTROL_H, "flex items-center")}>
        <Switch
          checked={checked}
          onCheckedChange={(v) => onCheckedChange(v === true)}
          data-testid={testId}
          className="relative inline-flex h-6 w-10 shrink-0 cursor-pointer items-center rounded-full bg-line-strong p-0.5 transition-colors duration-150 data-checked:bg-accent data-disabled:cursor-not-allowed data-disabled:opacity-50 focus-visible:outline-2 focus-visible:outline-offset-2"
        >
          <SwitchThumb className="size-5 rounded-full bg-white shadow transition-transform duration-150 ease-out-strong data-checked:translate-x-4" />
        </Switch>
      </div>
      <FieldMessage description={description} />
    </Field>
  );
}

// ───────────────────────────── segmented control ─────────────────────────────

export function Segmented<T extends string>({
  label,
  description,
  value,
  onValueChange,
  options,
  testId,
  className,
  hideLabel,
}: {
  label: string;
  /** Hint under the control (same place and style as every field's hint). */
  description?: ReactNode;
  value: T;
  onValueChange: (v: T) => void;
  options: { value: T; label: ReactNode; hint?: string }[];
  testId?: string;
  className?: string;
  /** Use the label only as the accessible name. */
  hideLabel?: boolean;
}) {
  const id = useId();
  const messageId = `${id}-message`;
  return (
    <div data-field="" className={cn(FIELD, className)}>
      {!hideLabel && (
        <div aria-hidden="true" className={LABEL}>
          {label}
        </div>
      )}
      <SegmentedControl
        aria-label={label}
        {...(description ? { "aria-describedby": messageId } : {})}
        data-testid={testId}
        data-control=""
        value={value}
        onValueChange={(v) => v && onValueChange(v as T)}
        className={cn(
          CONTROL_H,
          "relative isolate inline-flex max-w-full justify-self-start overflow-x-auto rounded-[10px] bg-sunken p-[3px]",
        )}
      >
        <SegmentedControlIndicator className="absolute -z-10 rounded-[7px] bg-surface shadow-sm transition-[left,top,width,height] duration-200 ease-out-strong data-[activation-direction=none]:transition-none [&:not([data-visible])]:hidden top-(--segmented-control-indicator-top) left-(--segmented-control-indicator-left) h-(--segmented-control-indicator-height) w-(--segmented-control-indicator-width)" />
        {options.map((o) => (
          <SegmentedControlItem
            key={o.value}
            value={o.value}
            title={o.hint}
            className="h-full cursor-pointer whitespace-nowrap rounded-[7px] px-3 text-[13px] font-medium text-muted transition-[color,scale] duration-150 hover:text-fg active:scale-[0.96] data-checked:text-fg data-disabled:cursor-not-allowed data-disabled:opacity-50"
          >
            {o.label}
          </SegmentedControlItem>
        ))}
      </SegmentedControl>
      <PlainMessage id={messageId} description={description} />
    </div>
  );
}
