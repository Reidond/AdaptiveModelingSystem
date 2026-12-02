import { useMemo } from "react";
import { useTheme } from "../theme.tsx";

/** Colours for charts, read from the CSS design tokens so charts follow light/dark. */
export interface ChartTheme {
  dark: boolean;
  fg: string;
  muted: string;
  line: string;
  surface: string;
  sunken: string;
  accent: string;
  ok: string;
  bad: string;
  warn: string;
  /** Categorical palette (6 colours, colour-blind friendly hues). */
  series: string[];
  font: string;
}

function read(style: CSSStyleDeclaration, name: string, fallback: string): string {
  const v = style.getPropertyValue(name).trim();
  return v || fallback;
}

export function readChartTheme(dark: boolean): ChartTheme {
  const style = getComputedStyle(document.documentElement);
  return {
    dark,
    fg: read(style, "--fg", "#14181f"),
    muted: read(style, "--muted", "#566170"),
    line: read(style, "--line", "#dde2ea"),
    surface: read(style, "--surface", "#fff"),
    sunken: read(style, "--sunken", "#eef0f4"),
    accent: read(style, "--accent", "#1f5fbf"),
    ok: read(style, "--ok", "#17794a"),
    bad: read(style, "--bad", "#b3261e"),
    warn: read(style, "--warn", "#8a5300"),
    series: ["--s1", "--s2", "--s3", "--s4", "--s5", "--s6"].map((v, i) =>
      read(
        style,
        v,
        ["#2c6fd6", "#d9731a", "#1f9d6a", "#8a55d6", "#d4443b", "#12a0b8"][i] ?? "#888",
      ),
    ),
    font: read(style, "--font-sans", "system-ui, sans-serif"),
  };
}

/** The chart theme for the current colour scheme (the class on <html> is toggled before this re-renders). */
export function useChartTheme(): ChartTheme {
  const { theme } = useTheme();
  return useMemo(() => readChartTheme(theme === "dark"), [theme]);
}
