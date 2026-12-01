/**
 * Typed UI dictionary. Ukrainian is the source of truth (default language); English must
 * provide exactly the same keys — the compiler enforces it. No user-facing string may be
 * hardcoded in components: add a key here.
 *
 * `{name}` placeholders are interpolated by `t(key, { name })`.
 */
export const uk = {
  "app.name": "Інтелектуальна система адаптивного чисельного моделювання",
  "app.short": "AMS",
  "a11y.skip": "Перейти до основного вмісту",
  "a11y.mainNav": "Головна навігація",

  "nav.dashboard": "Панель",
  "nav.newTask": "Нова задача",
  "nav.experiments": "Експерименти",
  "nav.knowledgeBase": "База знань",
  "nav.mlRl": "ML/RL",
  "nav.about": "Про систему",

  "lang.label": "Мова інтерфейсу",
  "lang.uk": "Українська",
  "lang.en": "English",
  "lang.ukShort": "UA",
  "lang.enShort": "EN",

  "theme.label": "Тема оформлення",
  "theme.toLight": "Світла тема",
  "theme.toDark": "Темна тема",

  "placeholder.badge": "Заготовка",
  "placeholder.planned": "Буде реалізовано: {milestone}",
  "placeholder.contents": "Заплановано на цій сторінці",
  "common.none": "—",
  "common.loading": "Завантаження…",
  "common.error": "Помилка",
  "common.retry": "Повторити",

  // Dashboard
  "dashboard.title": "Панель",
  "dashboard.lead":
    "Огляд поточної задачі, стратегії та результатів. Живі дані з'являться після реалізації запуску обчислень.",
  "dashboard.cardTask": "Характеристики задачі",
  "dashboard.cardStrategy": "Поточна стратегія",
  "dashboard.cardResults": "Результати моделювання",
  "dashboard.chart": "Динаміка адаптивного обчислювального процесу",
  "dashboard.chartEmpty":
    "Немає виконаних запусків: похибка за ітераціями з лінією допуску з'явиться після M3.",
  "dashboard.catalog": "Каталог задач",
  "dashboard.catalogLead": "Задачі P1–P6, які система вміє моделювати (дані з API).",
  "dashboard.f.type": "Тип задачі",
  "dashboard.f.dimension": "Вимірність",
  "dashboard.f.mesh": "Сітка",
  "dashboard.f.nonlinearity": "Нелінійність",
  "dashboard.f.coupling": "Зв'язність",
  "dashboard.f.heterogeneity": "Неоднорідність",
  "dashboard.f.complexity": "Складність C(X)",
  "dashboard.f.method": "Метод",
  "dashboard.f.step": "Крок h",
  "dashboard.f.tau": "Крок τ",
  "dashboard.f.epsilon": "Допуск ε",
  "dashboard.f.level": "Рівень L",
  "dashboard.f.subtasks": "Підзадачі",
  "dashboard.f.resources": "Ресурси",
  "dashboard.f.error": "Похибка",
  "dashboard.f.time": "Час",
  "dashboard.f.convergence": "Збіжність",
  "dashboard.f.cpu": "CPU, %",
  "dashboard.f.gpu": "GPU, %",
  "dashboard.f.memory": "Пам'ять, %",
  "dashboard.f.status": "Статус",

  // New task
  "newTask.title": "Нова задача",
  "newTask.lead":
    "Оберіть задачу з каталогу P1–P6. Параметри за замовчуванням узято зі специфікації; перевірка виконується на сервері.",
  "newTask.problem": "Задача",
  "newTask.dimension": "Вимірність: {d}D",
  "newTask.thesisRef": "Розділ тези: {ref}",
  "newTask.methods": "Методи: {methods}",
  "newTask.params": "Параметри за замовчуванням",
  "newTask.validate": "Перевірити специфікацію",
  "newTask.validating": "Перевірка…",
  "newTask.valid": "Специфікація коректна й нормалізована сервером.",
  "newTask.invalid": "Специфікація не пройшла перевірку.",
  "newTask.runDisabled": "Запуск обчислень буде доступний після M3 (платформа) та M4 (інтерфейс).",
  "newTask.loadError": "Не вдалося завантажити каталог задач.",

  // Experiments / KB / ML-RL placeholders
  "experiments.title": "Експерименти",
  "experiments.lead":
    "Відтворення експериментів розділу 4 з обчисленнями «наживо»; поруч — колонка «наведено в тезі» лише для довідки.",
  "experiments.i1": "Таблиці 4.1–4.7: порівняння рівномірної та адаптивної сіток",
  "experiments.i2": "Рисунки 4.1–4.14: профілі, спектри, карти поля",
  "experiments.i3":
    "Прискорення та ефективність паралелізації (статичний / динамічний / динамічний + ML)",
  "experiments.milestone": "M4",

  "kb.title": "База знань",
  "kb.lead":
    "Записи K = (X, S, Z, E) про виконані задачі та пошук найближчих сусідів у просторі ознак.",
  "kb.i1": "Перегляд і пошук записів",
  "kb.i2": "Сусіди нової задачі та їхні стратегії",
  "kb.i3": "Статистика за типами задач і методами",
  "kb.milestone": "M3a / M4",

  "mlrl.title": "ML/RL",
  "mlrl.lead":
    "Моделі ML-предиктора та RL-контролера: картки моделей, криві навчання, залежність від глибини мережі.",
  "mlrl.i1": "Картки моделей (архітектура, метрики, версії)",
  "mlrl.i2": "Криві навчання PPO та MLP",
  "mlrl.i3": "Вплив глибини мережі на похибку та час (рис. 4.5), динаміка сітки RL (рис. 4.6)",
  "mlrl.milestone": "M3b / M4",

  // About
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

  // Footer
  "footer.version": "Версія",
  "footer.commit": "Збірка",
  "footer.mode": "Режим",
  "footer.status": "Стан сервісів",
  "footer.db": "D1",
  "footer.blobs": "R2",
  "footer.runs": "Durable Object",
  "footer.ok": "ок",
  "footer.error": "помилка",
  "footer.loading": "перевірка…",
  "footer.unavailable": "API недоступне",
} as const;

export type DictKey = keyof typeof uk;
export type Dict = Record<DictKey, string>;

export const en: Dict = {
  "app.name": "Intelligent Adaptive Numerical Modeling System",
  "app.short": "AMS",
  "a11y.skip": "Skip to main content",
  "a11y.mainNav": "Main navigation",

  "nav.dashboard": "Dashboard",
  "nav.newTask": "New task",
  "nav.experiments": "Experiments",
  "nav.knowledgeBase": "Knowledge base",
  "nav.mlRl": "ML/RL",
  "nav.about": "About",

  "lang.label": "Interface language",
  "lang.uk": "Українська",
  "lang.en": "English",
  "lang.ukShort": "UA",
  "lang.enShort": "EN",

  "theme.label": "Colour theme",
  "theme.toLight": "Light theme",
  "theme.toDark": "Dark theme",

  "placeholder.badge": "Placeholder",
  "placeholder.planned": "Planned: {milestone}",
  "placeholder.contents": "Planned on this page",
  "common.none": "—",
  "common.loading": "Loading…",
  "common.error": "Error",
  "common.retry": "Retry",

  "dashboard.title": "Dashboard",
  "dashboard.lead":
    "Overview of the current task, strategy and results. Live data appears once running computations is implemented.",
  "dashboard.cardTask": "Task characteristics",
  "dashboard.cardStrategy": "Current strategy",
  "dashboard.cardResults": "Modeling results",
  "dashboard.chart": "Dynamics of the adaptive computation process",
  "dashboard.chartEmpty":
    "No runs yet: error per iteration with the tolerance line will appear after M3.",
  "dashboard.catalog": "Problem catalog",
  "dashboard.catalogLead": "Problems P1–P6 the system can model (data from the API).",
  "dashboard.f.type": "Problem type",
  "dashboard.f.dimension": "Dimension",
  "dashboard.f.mesh": "Mesh",
  "dashboard.f.nonlinearity": "Nonlinearity",
  "dashboard.f.coupling": "Coupling",
  "dashboard.f.heterogeneity": "Heterogeneity",
  "dashboard.f.complexity": "Complexity C(X)",
  "dashboard.f.method": "Method",
  "dashboard.f.step": "Step h",
  "dashboard.f.tau": "Step τ",
  "dashboard.f.epsilon": "Tolerance ε",
  "dashboard.f.level": "Level L",
  "dashboard.f.subtasks": "Subtasks",
  "dashboard.f.resources": "Resources",
  "dashboard.f.error": "Error",
  "dashboard.f.time": "Time",
  "dashboard.f.convergence": "Convergence",
  "dashboard.f.cpu": "CPU, %",
  "dashboard.f.gpu": "GPU, %",
  "dashboard.f.memory": "Memory, %",
  "dashboard.f.status": "Status",

  "newTask.title": "New task",
  "newTask.lead":
    "Pick a problem from the P1–P6 catalog. Defaults come from the specification; validation runs on the server.",
  "newTask.problem": "Problem",
  "newTask.dimension": "Dimension: {d}D",
  "newTask.thesisRef": "Thesis section: {ref}",
  "newTask.methods": "Methods: {methods}",
  "newTask.params": "Default parameters",
  "newTask.validate": "Validate specification",
  "newTask.validating": "Validating…",
  "newTask.valid": "The specification is valid and was normalized by the server.",
  "newTask.invalid": "The specification failed validation.",
  "newTask.runDisabled":
    "Running computations will be available after M3 (platform) and M4 (interface).",
  "newTask.loadError": "Could not load the problem catalog.",

  "experiments.title": "Experiments",
  "experiments.lead":
    "Reproduction of the chapter 4 experiments with live-computed numbers; a separate “reported in thesis” column is for reference only.",
  "experiments.i1": "Tables 4.1–4.7: uniform vs adaptive grid comparisons",
  "experiments.i2": "Figures 4.1–4.14: profiles, spectra, field maps",
  "experiments.i3": "Parallel speedup and efficiency (static / dynamic / dynamic + ML)",
  "experiments.milestone": "M4",

  "kb.title": "Knowledge base",
  "kb.lead":
    "Records K = (X, S, Z, E) of completed tasks and nearest-neighbour search in feature space.",
  "kb.i1": "Browse and search records",
  "kb.i2": "Neighbours of a new task and their strategies",
  "kb.i3": "Statistics by problem type and method",
  "kb.milestone": "M3a / M4",

  "mlrl.title": "ML/RL",
  "mlrl.lead":
    "ML predictor and RL controller models: model cards, training curves, network depth study.",
  "mlrl.i1": "Model cards (architecture, metrics, versions)",
  "mlrl.i2": "PPO and MLP training curves",
  "mlrl.i3": "Effect of network depth on error and time (fig. 4.5), RL mesh dynamics (fig. 4.6)",
  "mlrl.milestone": "M3b / M4",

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

  "footer.version": "Version",
  "footer.commit": "Build",
  "footer.mode": "Mode",
  "footer.status": "Service status",
  "footer.db": "D1",
  "footer.blobs": "R2",
  "footer.runs": "Durable Object",
  "footer.ok": "ok",
  "footer.error": "error",
  "footer.loading": "checking…",
  "footer.unavailable": "API unavailable",
};
