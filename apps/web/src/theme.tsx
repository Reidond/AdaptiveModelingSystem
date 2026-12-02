import { createContext, type ReactNode, useCallback, useContext, useEffect, useState } from "react";

export type Theme = "light" | "dark";
const STORAGE_KEY = "ams.theme";

interface ThemeValue {
  theme: Theme;
  toggle: () => void;
}

const ThemeContext = createContext<ThemeValue | null>(null);

function initialTheme(): Theme {
  try {
    const saved = localStorage.getItem(STORAGE_KEY);
    if (saved === "light" || saved === "dark") return saved;
  } catch {
    /* ignore */
  }
  return matchMedia("(prefers-color-scheme: dark)").matches ? "dark" : "light";
}

/**
 * A theme flip changes colour, background, border and shadow on nearly every element at once; with
 * their transitions running it smears instead of snapping. Turn transitions off for the swap, force a
 * reflow so the new colours commit while the override applies, and restore them after the paint.
 */
function suppressTransitions(apply: () => void): void {
  // A class (rule in styles.css), not an injected <style> element: the CSP allows no inline styles.
  const root = document.documentElement;
  root.classList.add("no-transitions");
  apply();
  void document.body.offsetHeight; // forces a synchronous style flush
  requestAnimationFrame(() => requestAnimationFrame(() => root.classList.remove("no-transitions")));
}

export function ThemeProvider({ children }: { children: ReactNode }) {
  const [theme, setTheme] = useState<Theme>(initialTheme);

  useEffect(() => {
    document.documentElement.classList.toggle("dark", theme === "dark");
  }, [theme]);

  const toggle = useCallback(() => {
    setTheme((prev) => {
      const next: Theme = prev === "dark" ? "light" : "dark";
      // Apply the class right away: charts read the CSS variables while re-rendering (child effects
      // run before this provider's effect).
      suppressTransitions(() => {
        document.documentElement.classList.toggle("dark", next === "dark");
      });
      try {
        localStorage.setItem(STORAGE_KEY, next);
      } catch {
        /* ignore */
      }
      return next;
    });
  }, []);

  return <ThemeContext.Provider value={{ theme, toggle }}>{children}</ThemeContext.Provider>;
}

export function useTheme(): ThemeValue {
  const ctx = useContext(ThemeContext);
  if (!ctx) throw new Error("useTheme must be used inside <ThemeProvider>");
  return ctx;
}
