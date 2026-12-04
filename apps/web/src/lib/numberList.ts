/**
 * Lists of numbers typed into one text field, with the locale's decimal separator — the same one the number
 * fields show. Ukrainian writes the decimal comma ("0,01"), so its items are separated by semicolons
 * ("0,01; 0,05"); English writes "0.01, 0.05".
 *
 * Parsing is lenient but never ambiguous: items may also be separated by spaces, and in Ukrainian ", " (a comma
 * followed by a space) still separates items, so "0.01, 0.05" works in both languages. A comma *inside* an item
 * is a decimal comma in Ukrainian and a separator in English; an item mixing "," and "." is rejected.
 */
import type { Lang } from "../i18n/index.tsx";

const NUMBER = /^[+-]?(\d+\.?\d*|\.\d+)(e[+-]?\d+)?$/i;

export function formatNumberList(values: readonly number[], lang: Lang): string {
  return lang === "uk"
    ? values.map((v) => String(v).replace(".", ",")).join("; ")
    : values.map(String).join(", ");
}

/** The numbers of `text`, or `null` when it is empty or any item is not a finite number. */
export function parseNumberList(text: string, lang: Lang): number[] | null {
  const trimmed = text.trim().replaceAll("−", "-");
  if (!trimmed) return null;
  const items = (lang === "uk" ? trimmed.split(/\s*;\s*|,\s+|\s+/) : trimmed.split(/[\s,;]+/))
    .map((s) => s.trim())
    .filter(Boolean);
  if (items.length === 0) return null;
  const out: number[] = [];
  for (const item of items) {
    if (lang === "uk" && item.includes(",") && item.includes(".")) return null;
    const s = lang === "uk" ? item.replace(",", ".") : item;
    if (!NUMBER.test(s)) return null;
    const n = Number(s);
    if (!Number.isFinite(n)) return null;
    out.push(n);
  }
  return out;
}
