/**
 * Typed UI dictionary. Ukrainian is the source of truth (default language); English must provide exactly
 * the same keys — the compiler enforces it per module. No user-facing string may be hardcoded in a
 * component: add a key to the dictionary module of the feature.
 *
 * The dictionary is split per feature (`dicts/*.ts`, each exporting `uk` and `en`; keys prefixed by the
 * module). Only `shell` (navigation, shared words, chart/status labels, system status) ships in the initial
 * bundle; every other module is its own chunk, loaded together with the pages that use it
 * (`App.tsx` → `page(…, dicts)`), which keeps the initial route small. Because the keys are typed
 * across all modules, a page that uses a key from a module it did not register still compiles — a
 * missing key is reported at runtime (see `t` in `index.tsx`) and covered by the e2e journeys.
 *
 * `{name}` placeholders are interpolated by `t(key, { name })`.
 */
import type * as about from "./dicts/about.ts";
import type * as dashboard from "./dicts/dashboard.ts";
import type * as experiments from "./dicts/experiments.ts";
import type * as kb from "./dicts/kb.ts";
import type * as mlrl from "./dicts/mlrl.ts";
import type * as newtask from "./dicts/newtask.ts";
import type * as run from "./dicts/run.ts";
import * as shell from "./dicts/shell.ts";

export type DictKey =
  | keyof typeof shell.uk
  | keyof typeof dashboard.uk
  | keyof typeof newtask.uk
  | keyof typeof run.uk
  | keyof typeof experiments.uk
  | keyof typeof kb.uk
  | keyof typeof mlrl.uk
  | keyof typeof about.uk;
export type Dict = Record<string, string>;

/** Live dictionaries per language: `shell` now, the other modules as their pages load. */
export const uk: Dict = { ...shell.uk };
export const en: Dict = { ...shell.en };

/** Adds a feature module's strings (called before the page that uses them renders). */
export function registerDict(m: { uk: Record<string, string>; en: Record<string, string> }): void {
  Object.assign(uk, m.uk);
  Object.assign(en, m.en);
}

/** Lazy feature modules. */
export const DICT_LOADERS = {
  dashboard: () => import("./dicts/dashboard.ts"),
  newtask: () => import("./dicts/newtask.ts"),
  run: () => import("./dicts/run.ts"),
  experiments: () => import("./dicts/experiments.ts"),
  kb: () => import("./dicts/kb.ts"),
  mlrl: () => import("./dicts/mlrl.ts"),
  about: () => import("./dicts/about.ts"),
} as const;

export type DictModule = keyof typeof DICT_LOADERS;

/** Loads and registers the given feature modules (idempotent). */
export async function loadDicts(modules: readonly DictModule[]): Promise<void> {
  const loaded = await Promise.all(modules.map((m) => DICT_LOADERS[m]()));
  for (const m of loaded) registerDict(m);
}
