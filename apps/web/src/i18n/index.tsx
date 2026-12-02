import {
  createContext,
  type ReactNode,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useState,
} from "react";
import { type Formatter, makeFormatter } from "../lib/format.ts";
import { type Dict, type DictKey, en, uk } from "./dict.ts";

export type Lang = "uk" | "en";
const STORAGE_KEY = "ams.lang";
const DICTS: Record<Lang, Dict> = { uk, en };

type Vars = Record<string, string | number>;
export type Translate = (key: DictKey, vars?: Vars) => string;

interface I18nValue {
  lang: Lang;
  setLang: (lang: Lang) => void;
  t: Translate;
  /** Locale-aware number / date formatting. */
  fmt: Formatter;
  /** Picks the string of the current language from a `{ uk, en }` pair (API catalogs). */
  loc: (s: { uk: string; en: string }) => string;
  /** Looks up a key that may not exist (generated keys such as `param.<name>`); returns `fallback` when absent. */
  tx: (key: string, fallback: string) => string;
}

const reported = new Set<string>();

/** A key whose dictionary module was not registered for the page (a bug): logged once, never silent. */
function reportMissing(key: string): void {
  if (reported.has(key)) return;
  reported.add(key);
  console.error(
    `i18n: missing key "${key}" — register its dictionary module in App.tsx (page dicts)`,
  );
}

const I18nContext = createContext<I18nValue | null>(null);

function initialLang(): Lang {
  try {
    return localStorage.getItem(STORAGE_KEY) === "en" ? "en" : "uk"; // Ukrainian by default
  } catch {
    return "uk";
  }
}

/** A translation outside React (error paths of plain modules): the language the toggle stored. */
export function translateNow(key: DictKey): string {
  return DICTS[initialLang()][key] ?? key;
}

export function I18nProvider({ children }: { children: ReactNode }) {
  const [lang, setLangState] = useState<Lang>(initialLang);

  useEffect(() => {
    document.documentElement.lang = lang;
  }, [lang]);

  const setLang = useCallback((next: Lang) => {
    setLangState(next);
    try {
      localStorage.setItem(STORAGE_KEY, next);
    } catch {
      /* storage unavailable: keep in-memory choice */
    }
  }, []);

  const value = useMemo<I18nValue>(() => {
    const dict = DICTS[lang];
    const t: Translate = (key, vars) => {
      const raw = dict[key];
      if (raw === undefined) {
        reportMissing(key);
        return key;
      }
      if (!vars) return raw;
      return raw.replace(/\{(\w+)\}/g, (m, name: string) => String(vars[name] ?? m));
    };
    const tx = (key: string, fallback: string): string => dict[key] ?? fallback;
    return { lang, setLang, t, fmt: makeFormatter(lang), loc: (s) => s[lang], tx };
  }, [lang, setLang]);

  return <I18nContext.Provider value={value}>{children}</I18nContext.Provider>;
}

export function useI18n(): I18nValue {
  const ctx = useContext(I18nContext);
  if (!ctx) throw new Error("useI18n must be used inside <I18nProvider>");
  return ctx;
}
