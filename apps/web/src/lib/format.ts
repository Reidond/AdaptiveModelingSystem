/** Locale-aware number/date formatting (uk-UA / en-US). Pure functions + a memoised hook. */
import { useMemo } from "react";
import type { Lang } from "../i18n/index.tsx";

const LOCALES: Record<Lang, string> = { uk: "uk-UA", en: "en-US" };
const SUPERSCRIPT: Record<string, string> = {
  "-": "⁻",
  "0": "⁰",
  "1": "¹",
  "2": "²",
  "3": "³",
  "4": "⁴",
  "5": "⁵",
  "6": "⁶",
  "7": "⁷",
  "8": "⁸",
  "9": "⁹",
};

export interface Formatter {
  lang: Lang;
  /** Fixed number of fraction digits (default 2), locale separators. */
  fixed(x: number | null | undefined, digits?: number): string;
  /** Significant digits (default 3); plain notation for 1e-3 ≤ |x| < 1e6, scientific outside. */
  sig(x: number | null | undefined, digits?: number): string;
  /** Scientific notation 1.23·10⁻³ with the locale's decimal separator. */
  sci(x: number | null | undefined, digits?: number): string;
  /** Integer with grouping. */
  int(x: number | null | undefined): string;
  /** A ratio 0..1 as a percentage. */
  pct(x: number | null | undefined, digits?: number): string;
  /** Milliseconds as "12.3 ms" / "1.23 s" with unit labels from the caller. */
  ms(x: number | null | undefined, unit: { ms: string; s: string }): string;
  date(ms: number | null | undefined): string;
  time(ms: number | null | undefined): string;
}

export function makeFormatter(lang: Lang): Formatter {
  const locale = LOCALES[lang];
  const dash = "—";
  const ok = (x: number | null | undefined): x is number =>
    typeof x === "number" && Number.isFinite(x);
  const sep = (s: string): string => (lang === "uk" ? s.replace(".", ",") : s);
  const sci: Formatter["sci"] = (x, digits = 2) => {
    if (!ok(x)) return dash;
    if (x === 0) return "0";
    const [m, e] = x.toExponential(digits).split("e") as [string, string];
    const exp = String(Number(e))
      .split("")
      .map((c) => SUPERSCRIPT[c] ?? c)
      .join("");
    return `${sep(m)}·10${exp}`;
  };
  const dateFmt = new Intl.DateTimeFormat(locale, { dateStyle: "medium", timeStyle: "short" });
  const timeFmt = new Intl.DateTimeFormat(locale, { timeStyle: "medium" });
  return {
    lang,
    fixed: (x, digits = 2) =>
      ok(x)
        ? new Intl.NumberFormat(locale, {
            minimumFractionDigits: digits,
            maximumFractionDigits: digits,
          }).format(x)
        : dash,
    sig: (x, digits = 3) => {
      if (!ok(x)) return dash;
      if (x === 0) return "0";
      const a = Math.abs(x);
      if (a < 1e-3 || a >= 1e6) return sci(x, digits - 1);
      return new Intl.NumberFormat(locale, { maximumSignificantDigits: digits }).format(x);
    },
    sci,
    int: (x) =>
      ok(x) ? new Intl.NumberFormat(locale, { maximumFractionDigits: 0 }).format(x) : dash,
    pct: (x, digits = 1) =>
      ok(x)
        ? new Intl.NumberFormat(locale, {
            style: "percent",
            minimumFractionDigits: digits,
            maximumFractionDigits: digits,
          }).format(x)
        : dash,
    ms: (x, unit) => {
      if (!ok(x)) return dash;
      if (x >= 1000) {
        return `${new Intl.NumberFormat(locale, { maximumFractionDigits: 2 }).format(x / 1000)} ${unit.s}`;
      }
      return `${new Intl.NumberFormat(locale, { maximumSignificantDigits: 3 }).format(x)} ${unit.ms}`;
    },
    date: (ms) => (ok(ms) ? dateFmt.format(new Date(ms)) : dash),
    time: (ms) => (ok(ms) ? timeFmt.format(new Date(ms)) : dash),
  };
}

export function useFormatter(lang: Lang): Formatter {
  return useMemo(() => makeFormatter(lang), [lang]);
}
