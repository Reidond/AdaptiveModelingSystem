/**
 * Typed UI dictionary. Ukrainian is the source of truth (default language); English must
 * provide exactly the same keys — the compiler enforces it. No user-facing string may be
 * hardcoded in components: add a key to the dictionary module of the feature.
 *
 * The dictionary is split per feature (`dicts/*.ts`, each exporting `uk` and `en`) so pages can be
 * developed independently; this file merges them. Keys are prefixed by their module.
 *
 * `{name}` placeholders are interpolated by `t(key, { name })`.
 */
import * as about from "./dicts/about.ts";
import * as dashboard from "./dicts/dashboard.ts";
import * as experiments from "./dicts/experiments.ts";
import * as kb from "./dicts/kb.ts";
import * as mlrl from "./dicts/mlrl.ts";
import * as newtask from "./dicts/newtask.ts";
import * as run from "./dicts/run.ts";
import * as shell from "./dicts/shell.ts";

const modules = [shell, dashboard, newtask, run, experiments, kb, mlrl, about] as const;

export const uk = Object.assign({}, ...modules.map((m) => m.uk)) as typeof shell.uk &
  typeof dashboard.uk &
  typeof newtask.uk &
  typeof run.uk &
  typeof experiments.uk &
  typeof kb.uk &
  typeof mlrl.uk &
  typeof about.uk;

export type DictKey = keyof typeof uk;
export type Dict = Record<DictKey, string>;

export const en: Dict = Object.assign({}, ...modules.map((m) => m.en)) as Dict;
