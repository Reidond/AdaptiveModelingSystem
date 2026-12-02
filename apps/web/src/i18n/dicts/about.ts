/** About page strings. */
export const uk = {
  "about.title": "Про систему",
  "about.summary":
    "Дисертаційна робота присвячена інтелектуальній системі адаптивного чисельного моделювання. Система оцінює інтегральну складність задачі C(X), багаторівнево розкладає її на підзадачі, гібридний ML + RL рушій обирає чисельний метод, параметри дискретизації та ресурси, підзадачі виконуються паралельно, а у замкненому циклі за показниками ефективності стратегія коригується, доки не будуть досягнуті критерії якості; увесь досвід накопичується в базі знань для наступних рішень.",
  "about.pipeline": "Конвеєр обробки",
  "about.pipelineLabel": "Етапи конвеєра: X, C(X), S, U, Z, E, K",
  "about.step.X": "Характеристики задачі",
  "about.step.C": "Інтегральна складність",
  "about.step.S": "Стратегія {m, Θ, L, R}",
  "about.step.U": "Керуюче рішення",
  "about.step.Z": "Результат моделювання",
  "about.step.E": "Вектор ефективності",
  "about.step.K": "База знань",
  "about.feedback":
    "Зворотний зв'язок: E → U′ (локальна корекція планувальником) або E → S′ (зміна стратегії рушієм рішень).",
  "about.honesty":
    "Усі числа в системі обчислюються; значення з тези показуються лише як окремо позначений довідковий стовпець.",
} as const;

export const en: Record<keyof typeof uk, string> = {
  "about.title": "About",
  "about.summary":
    "The dissertation presents an intelligent adaptive numerical modeling system. It estimates the integral complexity C(X) of a task, decomposes it into subtasks across several levels, lets a hybrid ML + RL engine choose the numerical method, discretization parameters and resources, runs the subtasks in parallel, and — in a closed loop driven by efficiency metrics — corrects the strategy until the quality criteria are met; all experience is accumulated in a knowledge base for later decisions.",
  "about.pipeline": "Processing pipeline",
  "about.pipelineLabel": "Pipeline stages: X, C(X), S, U, Z, E, K",
  "about.step.X": "Task characteristics",
  "about.step.C": "Integral complexity",
  "about.step.S": "Strategy {m, Θ, L, R}",
  "about.step.U": "Control decision",
  "about.step.Z": "Modeling result",
  "about.step.E": "Efficiency vector",
  "about.step.K": "Knowledge base",
  "about.feedback":
    "Feedback: E → U′ (local correction by the scheduler) or E → S′ (strategy change by the Decision Engine).",
  "about.honesty":
    "Every number in the system is computed; values from the thesis are shown only as a separately labelled reference column.",
};
