/**
 * A parameter form generated from the JSON Schema (`paramSchema`) of a problem in the catalog: numbers and
 * integers become number inputs (bounds from the schema), booleans switches, enums selects, [a, b] tuples
 * one range field, number lists a text field in the locale's number format, lists of objects (P5 layers) an
 * editable list and nested objects collapsible groups. Every level is a `FieldGrid`, so the fields share one
 * anatomy and line up. Validation messages from the API (`issues[].path`) show next to the field.
 */
import { createContext, useCallback, useContext, useEffect, useState } from "react";
import { useI18n } from "../../i18n/index.tsx";
import { formatNumberList, parseNumberList } from "../../lib/numberList.ts";
import { Button } from "../../ui/Button.tsx";
import { Disclosure } from "../../ui/Disclosure.tsx";
import {
  FieldGrid,
  GROUP_HEADING,
  NumberField,
  RangeField,
  SwitchField,
  TextField,
} from "../../ui/Inputs.tsx";
import { SelectField } from "../../ui/Select.tsx";

export interface JsonSchema {
  type?: string;
  enum?: string[];
  properties?: Record<string, JsonSchema>;
  items?: JsonSchema | false;
  prefixItems?: JsonSchema[];
  default?: unknown;
  minimum?: number;
  maximum?: number;
  exclusiveMinimum?: number;
  minItems?: number;
  maxItems?: number;
  required?: string[];
}

/** Validation messages keyed by the dotted path inside `params` (`D`, `layers.0.n`). */
export type FieldErrors = Record<string, string>;

type Json = Record<string, unknown>;

/**
 * A field whose text is not (yet) a valid value keeps showing what was typed, while the last valid value stays in the
 * parameters. Such fields report themselves through this context so the form can tell its owner that the parameters on
 * screen differ from the ones that would be submitted.
 */
const ReportInvalid = createContext<(path: string, invalid: boolean) => void>(() => {});

const NUMBER_FORMAT: Intl.NumberFormatOptions = { maximumFractionDigits: 12, useGrouping: false };
const isObject = (s: JsonSchema): boolean => s.type === "object" && !!s.properties;
const isTuple = (s: JsonSchema): boolean => s.type === "array" && !!s.prefixItems;
const isNumberList = (s: JsonSchema): boolean =>
  s.type === "array" && !!s.items && (s.items as JsonSchema).type === "number";
const isObjectList = (s: JsonSchema): boolean =>
  s.type === "array" && !!s.items && isObject(s.items as JsonSchema);

/** A sensible step for a continuous parameter: one decade below its default's magnitude. */
function stepFor(s: JsonSchema, current: number | null): number {
  if (s.type === "integer") return 1;
  const ref = Math.abs(current ?? (typeof s.default === "number" ? s.default : 1)) || 1;
  return 10 ** (Math.floor(Math.log10(ref)) - 1);
}

const joinPath = (base: string, key: string | number): string =>
  base ? `${base}.${key}` : String(key);

function hasErrorUnder(errors: FieldErrors, path: string): boolean {
  return Object.keys(errors).some((p) => p === path || p.startsWith(`${path}.`));
}

function NumberNode({
  schema,
  label,
  value,
  onChange,
  error,
  testId,
}: {
  schema: JsonSchema;
  label: string;
  value: number | null;
  onChange: (v: number | null) => void;
  error?: string | undefined;
  testId: string;
}) {
  const { t } = useI18n();
  const min = schema.minimum ?? schema.exclusiveMinimum;
  return (
    <NumberField
      label={label}
      value={value}
      onValueChange={onChange}
      step={stepFor(schema, value)}
      format={NUMBER_FORMAT}
      {...(min === undefined ? {} : { min })}
      {...(schema.maximum === undefined ? {} : { max: schema.maximum })}
      error={error}
      testId={testId}
      decreaseLabel={t("newTask.decrease")}
      increaseLabel={t("newTask.increase")}
    />
  );
}

/**
 * A list of numbers in one text field, written with the locale's decimal separator (`lib/numberList.ts`). It
 * keeps its own text (so partially typed input is not rewritten) and re-formats it when the language changes.
 */
function NumberListNode({
  label,
  value,
  onChange,
  error,
  testId,
  path,
}: {
  label: string;
  value: number[];
  onChange: (v: number[]) => void;
  error?: string | undefined;
  testId: string;
  path: string;
}) {
  const { t, lang } = useI18n();
  const report = useContext(ReportInvalid);
  const [text, setText] = useState(() => formatNumberList(value, lang));
  const [local, setLocal] = useState<string | undefined>();
  const invalid = local !== undefined;
  useEffect(() => {
    report(path, invalid);
    return () => report(path, false);
  }, [report, path, invalid]);
  // A language switch re-writes a valid list in the new format (an invalid one is left as typed).
  const [shownLang, setShownLang] = useState(lang);
  if (shownLang !== lang) {
    setShownLang(lang);
    if (!invalid) setText(formatNumberList(value, lang));
  }
  return (
    <TextField
      label={label}
      value={text}
      testId={testId}
      description={t("newTask.list.hint")}
      error={local ?? error}
      onValueChange={(v) => {
        setText(v);
        const nums = parseNumberList(v, lang);
        if (nums === null) {
          setLocal(t("newTask.list.invalid"));
          return;
        }
        setLocal(undefined);
        onChange(nums);
      }}
    />
  );
}

function Node({
  schema,
  name,
  value,
  onChange,
  errors,
  path,
}: {
  schema: JsonSchema;
  name: string;
  value: unknown;
  onChange: (v: unknown) => void;
  errors: FieldErrors;
  path: string;
}) {
  const { t, tx } = useI18n();
  const label = tx(`param.${name}`, name);
  const testId = `param-${path}`;
  const err = errors[path];

  if (schema.type === "boolean") {
    return (
      <SwitchField
        label={label}
        checked={value === true}
        onCheckedChange={onChange}
        testId={testId}
      />
    );
  }
  if (schema.enum) {
    return (
      <SelectField
        label={label}
        value={typeof value === "string" ? value : null}
        onValueChange={onChange}
        options={schema.enum.map((v) => ({ value: v, label: tx(`param.value.${v}`, v) }))}
        testId={testId}
      />
    );
  }
  if (schema.type === "number" || schema.type === "integer") {
    return (
      <NumberNode
        schema={schema}
        label={label}
        value={typeof value === "number" ? value : null}
        onChange={(v) => onChange(v === null ? undefined : v)}
        error={err}
        testId={testId}
      />
    );
  }
  if (isTuple(schema)) {
    const pair = Array.isArray(value) ? (value as (number | null)[]) : [];
    const items = schema.prefixItems ?? [];
    const end = (i: 0 | 1) => {
      const s = items[i] ?? {};
      const v = typeof pair[i] === "number" ? (pair[i] as number) : null;
      const min = s.minimum ?? s.exclusiveMinimum;
      return {
        label: i === 0 ? t("newTask.from") : t("newTask.to"),
        value: v,
        onValueChange: (next: number | null) => {
          const out = [...pair];
          out[i] = next;
          onChange(out);
        },
        step: stepFor(s, v),
        ...(min === undefined ? {} : { min }),
        ...(s.maximum === undefined ? {} : { max: s.maximum }),
        error: errors[`${path}.${i}`],
        testId: `${testId}-${i}`,
      };
    };
    return <RangeField label={label} error={err} ends={[end(0), end(1)]} format={NUMBER_FORMAT} />;
  }
  if (isNumberList(schema)) {
    return (
      <NumberListNode
        label={label}
        value={Array.isArray(value) ? (value as number[]) : []}
        onChange={onChange}
        error={err}
        testId={testId}
        path={path}
      />
    );
  }
  if (isObjectList(schema)) {
    return (
      <ObjectList
        schema={schema.items as JsonSchema}
        label={label}
        name={name}
        rows={Array.isArray(value) ? (value as Json[]) : []}
        onChange={onChange}
        errors={errors}
        path={path}
        minItems={schema.minItems ?? 0}
      />
    );
  }
  if (isObject(schema)) {
    const open = hasErrorUnder(errors, path);
    return (
      <Disclosure
        variant="section"
        summary={label}
        testId={`group-${path}`}
        {...(open ? { open: true } : {})}
      >
        <ObjectFields
          schema={schema}
          value={(value as Json | undefined) ?? {}}
          onChange={onChange}
          errors={errors}
          path={path}
        />
      </Disclosure>
    );
  }
  return null;
}

function ObjectList({
  schema,
  label,
  name,
  rows,
  onChange,
  errors,
  path,
  minItems,
}: {
  schema: JsonSchema;
  label: string;
  name: string;
  rows: Json[];
  onChange: (v: unknown) => void;
  errors: FieldErrors;
  path: string;
  minItems: number;
}) {
  const { t, tx } = useI18n();
  const itemLabel = tx(`param.item.${name}`, label);
  return (
    <div className="border-t border-line pt-1">
      <fieldset className="m-0 min-w-0 border-0 p-0" data-testid={`param-${path}`}>
        <legend className={`${GROUP_HEADING} flex min-h-9 items-center p-0`}>{label}</legend>
        <ol className="m-0 grid list-none gap-3 p-0">
          {rows.map((row, i) => (
            // The list is edited positionally (no stable ids), so the index is the identity here.
            <li key={i} className="rounded-xl bg-sunken p-3">
              <div className="mb-2 flex items-center justify-between gap-2">
                <span className="text-xs font-semibold text-muted">
                  {itemLabel} {i + 1}
                </span>
                <Button
                  size="sm"
                  variant="ghost"
                  disabled={rows.length <= minItems}
                  onClick={() => onChange(rows.filter((_, j) => j !== i))}
                  aria-label={`${t("newTask.remove")} ${itemLabel} ${i + 1}`}
                >
                  {t("newTask.remove")}
                </Button>
              </div>
              <ObjectFields
                schema={schema}
                value={row}
                onChange={(v) => onChange(rows.map((r, j) => (j === i ? v : r)))}
                errors={errors}
                path={joinPath(path, i)}
                columns={3}
              />
            </li>
          ))}
        </ol>
        <Button
          size="sm"
          className="mt-3"
          onClick={() => onChange([...rows, { ...(rows.at(-1) ?? {}) }])}
          data-testid={`param-${path}-add`}
        >
          {t("newTask.add", { what: itemLabel })}
        </Button>
      </fieldset>
    </div>
  );
}

function ObjectFields({
  schema,
  value,
  onChange,
  errors,
  path,
  columns = 2,
}: {
  schema: JsonSchema;
  value: Json;
  onChange: (v: Json) => void;
  errors: FieldErrors;
  path: string;
  columns?: 2 | 3;
}) {
  const entries = Object.entries(schema.properties ?? {});
  // Scalars first, structured groups after.
  const rank = (s: JsonSchema) => (isObject(s) ? 2 : isObjectList(s) ? 1 : 0);
  entries.sort((a, b) => rank(a[1]) - rank(b[1]));
  return (
    <FieldGrid columns={columns} testId={`fields-${path || "root"}`}>
      {entries.map(([key, sub]) => (
        <Node
          key={key}
          schema={sub}
          name={key}
          value={value[key]}
          onChange={(v) => {
            const next = { ...value };
            if (v === undefined) delete next[key];
            else next[key] = v;
            onChange(next);
          }}
          errors={errors}
          path={joinPath(path, key)}
        />
      ))}
    </FieldGrid>
  );
}

export function SchemaForm({
  schema,
  value,
  onChange,
  errors,
  onInvalidChange,
}: {
  schema: JsonSchema;
  value: Json;
  onChange: (v: Json) => void;
  errors: FieldErrors;
  /** Called with `true` while any field holds text that is not a valid value (the form must not be submitted). */
  onInvalidChange?: (invalid: boolean) => void;
}) {
  const [invalidPaths, setInvalidPaths] = useState<ReadonlySet<string>>(new Set());
  const report = useCallback((path: string, invalid: boolean) => {
    setInvalidPaths((prev) => {
      if (prev.has(path) === invalid) return prev;
      const next = new Set(prev);
      if (invalid) next.add(path);
      else next.delete(path);
      return next;
    });
  }, []);
  const anyInvalid = invalidPaths.size > 0;
  useEffect(() => {
    onInvalidChange?.(anyInvalid);
  }, [anyInvalid, onInvalidChange]);
  useEffect(() => () => onInvalidChange?.(false), [onInvalidChange]);
  return (
    <ReportInvalid.Provider value={report}>
      <ObjectFields schema={schema} value={value} onChange={onChange} errors={errors} path="" />
    </ReportInvalid.Provider>
  );
}
