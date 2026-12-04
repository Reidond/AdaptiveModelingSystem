import type { Translate } from "../../i18n/index.tsx";

/** Localized name of a resource id (`edge-cpu`, `browser-cpu`, `browser-gpu`, `virtual-cluster`); unknown ids pass through. */
export function resourceName(t: Translate, id: string): string {
  switch (id) {
    case "edge-cpu":
      return t("res.edge-cpu");
    case "browser-cpu":
      return t("res.browser-cpu");
    case "browser-gpu":
      return t("res.browser-gpu");
    case "virtual-cluster":
      return t("res.virtual-cluster");
    case "edge-cluster":
      return t("res.edge-cluster");
    default:
      return id;
  }
}

/** “CPU Cloudflare Worker ×4 + CPU браузера ×8”. */
export function resourcesLabel(t: Translate, resources: { id: string; units: number }[]): string {
  return resources.map((r) => `${resourceName(t, r.id)} ×${r.units}`).join(" + ");
}

/** The localized level name for `L1`…`L5`, else the raw value. */
export function levelName(t: Translate, level: string): string {
  switch (level) {
    case "L1":
      return t("level.L1");
    case "L2":
      return t("level.L2");
    case "L3":
      return t("level.L3");
    case "L4":
      return t("level.L4");
    case "L5":
      return t("level.L5");
    default:
      return level;
  }
}
