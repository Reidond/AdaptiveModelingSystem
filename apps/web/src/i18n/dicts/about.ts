/** About page strings. */
export const uk = {
  "about.title": "Про систему",
  "about.summary":
    "Дисертацію присвячено інтелектуальній системі адаптивного чисельного моделювання. Система оцінює інтегральну складність задачі C(X) і розкладає її на підзадачі на кількох рівнях; гібридний механізм ML + RL обирає чисельний метод, параметри дискретизації та ресурси; підзадачі виконуються паралельно, а в замкненому циклі, керованому показниками ефективності, стратегія коригується, доки не буде виконано критерії якості; увесь досвід накопичується в базі знань для подальших рішень.",
  "about.name.title": "Назва",
  "about.name.uk": "Інтелектуальна система адаптивного чисельного моделювання",
  "about.name.en": "Intelligent Adaptive Numerical Modeling System",
  "about.name.short": "Скорочена назва: AMS (Adaptive Modeling System).",
  "about.ideas.title": "Ключові ідеї дисертації",
  "about.idea.complexity":
    "Інтегральна складність C(X) ∈ [0, 1] за ознаками задачі X (розмір, геометрія, неоднорідність, нелінійність, ресурси); пороги C₁ = 0,35 і C₂ = 0,65 (значення за замовчуванням) визначають клас стратегії: базова, адаптивна або інтелектуальна.",
  "about.idea.decomposition":
    "Багаторівнева декомпозиція L₁–L₅: від фізичної постановки задачі до розподілу підзадач між ресурсами.",
  "about.idea.hybrid":
    "Гібридний механізм прийняття рішень: ML-прогноз виконання та RL-контролер кроку сітки Δx, кожен із детермінованою резервною евристикою.",
  "about.idea.parallel":
    "Паралельне планування підзадач (статичне, динамічне, динамічне з ML-моделлю вартості) на доступних ресурсах.",
  "about.idea.loop":
    "Замкнений цикл адаптації E → U′ / E → S′ та база знань K = (X, S, Z, E), що накопичує досвід.",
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
    "Зворотний зв'язок: E → U′ (локальна корекція планувальником) або E → S′ (зміна стратегії модулем Decision Engine).",
  "about.honesty":
    "Усі числа в системі обчислюються; значення з дисертації показано лише в окремо позначеному довідковому стовпці.",

  // architecture
  "about.arch.title": "Архітектура: шари та модулі",
  "about.arch.subtitle":
    "П'ять шарів A = {L_UI, L_Core, L_AI, L_Compute, L_Storage} і десять модулів (назви модулів — як у дисертації).",
  "about.arch.region": "Діаграма архітектури (можна прокручувати)",
  "about.arch.label": "Діаграма багатошарової архітектури системи",
  "about.arch.desc":
    "П'ять шарів згори донизу: інтерфейс користувача, ядро, ШІ, обчислення та сховище. Шар ШІ містить Problem Analyzer, Complexity Estimator, ML Predictor і Decision Engine з RL Controller. Шар обчислень містить Scheduler, Execution Engine, Resource Manager і Result Aggregator. Шар ядра містить System Monitor, шар сховища — Knowledge Base. Пунктирні стрілки зворотного зв'язку виходять із System Monitor: E → S′ до Decision Engine та E → U′ до Scheduler.",
  "about.arch.layer.ui": "інтерфейс: введення задачі, запуск, візуалізація",
  "about.arch.layer.core": "ядро: координація, життєвий цикл задачі",
  "about.arch.layer.ai": "ШІ: аналіз X, оцінка C(X), стратегія S",
  "about.arch.layer.compute": "обчислення: планування й виконання",
  "about.arch.layer.storage": "сховище: Z, E, журнали, база знань",
  "about.arch.core.box": "Життєвий цикл задачі · координація",
  "about.arch.textTitle": "Діаграма в текстовому вигляді",
  "about.arch.feedback.s":
    "E → S′: System Monitor передає вектор ефективності E до Decision Engine, який змінює стратегію.",
  "about.arch.feedback.u":
    "E → U′: той самий вектор E надходить до Scheduler, який локально коригує план виконання.",
  "about.arch.kb":
    "Knowledge Base зберігає K = (X, S, Z, E) після кожного запуску й надає Decision Engine найближчих сусідів як апріорні дані; сама вона методів не змінює.",
  "about.arch.placement":
    "Розподіл модулів між шарами відповідає опису шарів у підрозділі 3.5 дисертації; рис. 3.5 недоступний у машинозчитуваному вигляді, тож розташування модулів визначили ми.",
  "about.arch.scrollHint": "Діаграму можна прокручувати горизонтально.",
  "about.mod.monitor": "контроль параметрів виконання та вектора E",
  "about.mod.analyzer": "аналіз вхідної постановки задачі",
  "about.mod.estimator": "визначення характеристик X та оцінка C(X)",
  "about.mod.predictor": "прогноз часу, похибки й пам'яті виконання",
  "about.mod.decision": "формування та вибір стратегії S*",
  "about.mod.rl": "RL-контролер кроку сітки (PPO); його рішення все одно перевіряє Decision Engine",
  "about.mod.scheduler": "побудова плану виконання підзадач",
  "about.mod.engine": "запуск чисельних модулів",
  "about.mod.resources": "контроль і розподіл ресурсів R",
  "about.mod.aggregator": "формування узагальненого результату Z",
  "about.mod.kb": "збереження результатів та інформації про попередні розрахунки",

  // Cloudflare mapping
  "about.map.title": "Компоненти дисертації та їх реалізація на Cloudflare",
  "about.map.subtitle":
    "Програмний стек дисертації на Python перенесено на TypeScript і Cloudflare.",
  "about.map.colThesis": "Компонент дисертації",
  "about.map.colImpl": "Реалізація",
  "about.map.ui.thesis": "L_UI (Streamlit)",
  "about.map.ui.impl": "React SPA, яку віддає Worker (статичні ресурси).",
  "about.map.core.thesis": "L_Core, L_AI (Python)",
  "about.map.core.impl": "Пакет packages/core (TypeScript): працює у Worker і в браузері.",
  "about.map.cpu.thesis": "L_Compute, «CPU» (NumPy / SciPy)",
  "about.map.cpu.impl":
    "Виконання всередині Worker для невеликих запусків; пул Web Worker у браузері (справжні потоки).",
  "about.map.cluster.thesis": "«Кластер» (mpi4py)",
  "about.map.cluster.impl":
    "Паралельне розсилання підзадач на Cloudflare: координатор запуску в Durable Object розподіляє підзадачі між паралельними викликами Worker; для великої кількості процесорів — віртуальний кластер (дискретно-подієве моделювання), завжди позначений як змодельований.",
  "about.map.gpu.thesis": "«GPU» (CUDA)",
  "about.map.gpu.impl":
    "Недоступно в цій версії (WebGPU — можливе розширення в майбутньому): ресурс завжди показано як «н/д», числа не вигадуються.",
  "about.map.storage.thesis": "L_Storage (SQLite)",
  "about.map.storage.impl":
    "D1 (задачі, стратегії, запуски, ітерації, метрики, база знань) і R2 (великі масиви результатів, ваги моделей).",
  "about.map.lifecycle.thesis": "Життєвий цикл запуску",
  "about.map.lifecycle.impl":
    "Окремий Durable Object для кожного запуску: скінченний автомат станів і передавання прогресу через WebSocket.",
  "about.map.ml.thesis": "Навчання ML/RL (PyTorch)",
  "about.map.ml.impl":
    "Модуль навчання на TypeScript з @ams/core у Cloudflare Workflow; моделі — в R2, реєстр — у D1; «перенавчання з бази знань».",

  // sources
  "about.src.title": "Вихідний код і документація",
  "about.src.repo": "Репозиторій на GitHub",
  "about.src.spec": "SPEC — що будуємо",
  "about.src.plan": "PLAN — стек, структура, віхи",
  "about.src.platform": "PLATFORM — API, запуски, база знань",
  "about.src.ml": "ML — навчання та реєстр моделей",
  "about.src.deviations": "DEVIATIONS — відхилення від дисертації",
  "about.src.newTab": "відкривається в новій вкладці",
} as const;

export const en: Record<keyof typeof uk, string> = {
  "about.title": "About",
  "about.summary":
    "The dissertation presents an intelligent adaptive numerical modeling system. It estimates the integral complexity C(X) of a task, decomposes it into subtasks across several levels, lets a hybrid ML + RL engine choose the numerical method, discretization parameters and resources, runs the subtasks in parallel, and — in a closed loop driven by efficiency metrics — corrects the strategy until the quality criteria are met; all experience is accumulated in a knowledge base for later decisions.",
  "about.name.title": "Name",
  "about.name.uk": "Інтелектуальна система адаптивного чисельного моделювання",
  "about.name.en": "Intelligent Adaptive Numerical Modeling System",
  "about.name.short": "Short name: AMS (Adaptive Modeling System).",
  "about.ideas.title": "Key ideas of the dissertation",
  "about.idea.complexity":
    "Integral complexity C(X) ∈ [0, 1] from the task features X (size, geometry, heterogeneity, nonlinearity, resources); the thresholds C₁ = 0.35 and C₂ = 0.65 (configured defaults) select the tier: base, adaptive or intelligent.",
  "about.idea.decomposition":
    "Multi-level decomposition L₁–L₅: from the physical statement to the assignment of subtasks to resources.",
  "about.idea.hybrid":
    "A hybrid decision engine: an ML forecast of execution and an RL controller of the mesh step Δx, each with a deterministic fallback heuristic.",
  "about.idea.parallel":
    "Parallel scheduling of subtasks (static, dynamic, dynamic with an ML cost model) on the available resources.",
  "about.idea.loop":
    "A closed adaptation loop E → U′ / E → S′ and a knowledge base K = (X, S, Z, E) that accumulates experience.",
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

  "about.arch.title": "Architecture: layers and modules",
  "about.arch.subtitle":
    "Five layers A = {L_UI, L_Core, L_AI, L_Compute, L_Storage} and ten modules (module names as in the thesis).",
  "about.arch.region": "Architecture diagram (scrollable)",
  "about.arch.label": "Diagram of the layered architecture of the system",
  "about.arch.desc":
    "Five layers from top to bottom: user interface, core, AI, compute and storage. The AI layer holds Problem Analyzer, Complexity Estimator, ML Predictor and Decision Engine with the RL Controller. The compute layer holds Scheduler, Execution Engine, Resource Manager and Result Aggregator. The core layer holds System Monitor, the storage layer Knowledge Base. Dashed feedback arrows start at System Monitor: E → S′ to the Decision Engine and E → U′ to the Scheduler.",
  "about.arch.layer.ui": "interface: task input, launch, visualization",
  "about.arch.layer.core": "core: coordination, task lifecycle",
  "about.arch.layer.ai": "AI: analysis of X, estimate of C(X), strategy S",
  "about.arch.layer.compute": "compute: planning and execution",
  "about.arch.layer.storage": "storage: Z, E, logs, knowledge base",
  "about.arch.core.box": "Task lifecycle · coordination",
  "about.arch.textTitle": "The diagram as text",
  "about.arch.feedback.s":
    "E → S′: System Monitor passes the efficiency vector E to the Decision Engine, which changes the strategy.",
  "about.arch.feedback.u":
    "E → U′: the same vector E reaches the Scheduler, which corrects the execution plan locally.",
  "about.arch.kb":
    "The Knowledge Base stores K = (X, S, Z, E) after every run and gives the Decision Engine nearest neighbours as priors; it never changes methods by itself.",
  "about.arch.placement":
    "The assignment of modules to layers follows the layer descriptions in thesis section 3.5; fig. 3.5 is not machine-readable, so the placement is ours.",
  "about.arch.scrollHint": "Scroll the diagram horizontally.",
  "about.mod.monitor": "monitoring of execution parameters and the vector E",
  "about.mod.analyzer": "analysis of the input problem statement",
  "about.mod.estimator": "determines the features X and estimates C(X)",
  "about.mod.predictor": "forecast of execution time, error and memory",
  "about.mod.decision": "generation and choice of the strategy S*",
  "about.mod.rl": "RL controller of the mesh step (PPO); the Decision Engine still validates it",
  "about.mod.scheduler": "builds the execution plan of the subtasks",
  "about.mod.engine": "launches the numerical modules",
  "about.mod.resources": "control and distribution of the resources R",
  "about.mod.aggregator": "forms the aggregated result Z",
  "about.mod.kb": "stores results and information about earlier computations",

  "about.map.title": "Thesis components and their Cloudflare implementation",
  "about.map.subtitle": "The thesis' Python stack is mapped to TypeScript on Cloudflare.",
  "about.map.colThesis": "Thesis component",
  "about.map.colImpl": "Implementation",
  "about.map.ui.thesis": "L_UI (Streamlit)",
  "about.map.ui.impl": "React SPA served by the Worker (static assets).",
  "about.map.core.thesis": "L_Core, L_AI (Python)",
  "about.map.core.impl":
    "The packages/core package (TypeScript), running in the Worker and in the browser.",
  "about.map.cpu.thesis": "L_Compute, “CPU” (NumPy / SciPy)",
  "about.map.cpu.impl":
    "In-Worker execution for small runs; a pool of browser Web Workers (real threads).",
  "about.map.cluster.thesis": "“Cluster” (mpi4py)",
  "about.map.cluster.impl":
    "Edge fan-out: a Durable Object run coordinator dispatches subtasks to parallel Worker invocations; for large processor counts a virtual cluster (discrete-event simulation), always labelled simulated.",
  "about.map.gpu.thesis": "“GPU” (CUDA)",
  "about.map.gpu.impl":
    "Not available in this version (WebGPU is a stretch goal): the resource is always shown as “n/a” and no numbers are made up.",
  "about.map.storage.thesis": "L_Storage (SQLite)",
  "about.map.storage.impl":
    "D1 (tasks, strategies, runs, iterations, metrics, knowledge base) and R2 (large result arrays, model weights).",
  "about.map.lifecycle.thesis": "Run lifecycle",
  "about.map.lifecycle.impl":
    "A Durable Object per run: state machine and progress over WebSocket.",
  "about.map.ml.thesis": "ML/RL training (PyTorch)",
  "about.map.ml.impl":
    "The TypeScript trainer of @ams/core in a Cloudflare Workflow; models in R2, registry in D1; “retrain from knowledge base”.",

  "about.src.title": "Source code and documentation",
  "about.src.repo": "Repository on GitHub",
  "about.src.spec": "SPEC — what is built",
  "about.src.plan": "PLAN — stack, layout, milestones",
  "about.src.platform": "PLATFORM — API, runs, knowledge base",
  "about.src.ml": "ML — training and the model registry",
  "about.src.deviations": "DEVIATIONS — differences from the thesis",
  "about.src.newTab": "opens in a new tab",
};
