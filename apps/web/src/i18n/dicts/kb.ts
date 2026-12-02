/** Knowledge base pages strings. */
export const uk = {
  "kb.title": "База знань",
  "kb.lead":
    "Записи K = (X, S, Z, E) про виконані задачі та пошук найближчих сусідів у просторі ознак.",
} as const;

export const en: Record<keyof typeof uk, string> = {
  "kb.title": "Knowledge base",
  "kb.lead":
    "Records K = (X, S, Z, E) of completed tasks and nearest-neighbour search in feature space.",
};
