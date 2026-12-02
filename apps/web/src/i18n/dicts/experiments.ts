/** Experiments pages strings (index + one page per thesis experiment). */
export const uk = {
  "experiments.title": "Експерименти",
  "experiments.lead":
    "Відтворення експериментів розділу 4 з обчисленнями «наживо»; поруч — колонка «наведено в тезі» лише для довідки.",
} as const;

export const en: Record<keyof typeof uk, string> = {
  "experiments.title": "Experiments",
  "experiments.lead":
    "Reproduction of the chapter 4 experiments with live-computed numbers; a separate “reported in thesis” column is for reference only.",
};
