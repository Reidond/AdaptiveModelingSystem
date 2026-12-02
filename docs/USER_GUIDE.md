# User guide / Посібник користувача

Production: <https://ams.sands.red> · [Українська](#українська) · [English](#english)

---

## Українська

### Що це

AMS — інтелектуальна система адаптивного чисельного моделювання (реалізація дисертації). Ви описуєте задачу та
пріоритети, система аналізує її (ознаки **X**, інтегральна складність **C(X)**, ярус), обирає стратегію **S**
(метод, сітку, крок, декомпозицію), виконує обчислення реальними розв'язувачами на Cloudflare Workers або у Web
Workers вашого браузера і, якщо похибка чи час виходять за допустиму область, коригує стратегію (E → S′) або
локально поправляє підобласть (E → U′). Кожен запуск потрапляє до бази знань.

Угорі сторінки: назва, перемикач мови **UA / EN** і теми (світла/темна); нижче — навігація: **Панель · Нова
задача · Експерименти · База знань · ML/RL · Про систему**. Вибір мови й теми запам'ятовується в браузері. У
підвалі видно версію та стан Worker, D1, R2 і Durable Object (дані `/api/health`).

### Швидкий старт (2 хвилини)

1. Відкрийте **Нова задача**. Залишіть задачу **P1** і параметри за замовчуванням — праворуч одразу з'явиться
   попередній перегляд рішення системи: ознаки X, шкала складності C(X), ярус, обрана стратегія S\* і таблиця
   кандидатів з оцінками та причинами відхилення.
2. Натисніть **Запустити обчислення**. Відкриється сторінка запуску: події надходять наживо (WebSocket), поки
   триває цикл адаптації.
3. Коли запуск завершиться, перегляньте картки результатів і вкладки (**Моніторинг, Декомпозиція, Історія
   адаптації, Результат, Події**).

Не хочете налаштовувати нічого? На **Панелі** кнопка **Демо-запуск (приклад із тези)** запускає демонстраційну
фікстуру з тези — її числа **симульовані** і завжди позначені бейджем «симульовано».

### Нова задача

| Елемент | Що робить |
|---|---|
| Вибір задачі P1–P6 | P1 дифузія 1D (аналітична перевірка) · P2 дифузія з адаптивною сіткою · P3 теплопровідність у неоднорідному середовищі (полігон RL) · P4 хвиля 2D · P5 багатошарова оптика (TE) · P6 сценарії паралельної продуктивності (лише демо-розв'язувач) |
| Параметри | форма будується зі схеми задачі: числа з межами, перемикачі, списки; повідомлення сервера показуються біля поля. Список чисел (наприклад, моменти звітування) вводиться через кому; **поки в полі некоректний текст, кнопка запуску вимкнена** і підказка під нею вказує на поле |
| Пріоритети α, β, γ | ваги похибки, часу та ресурсів у цільовій функції J = αE + βT + γQ |
| Допуск ε | логарифмічний повзунок від 10⁻⁶ до 10⁻¹ |
| Часовий бюджет | критерій часу допустимої області E_dop |
| Макс. ітерацій | межа замкненого циклу адаптації (1–12) |
| Режим виконання | **Край (Workers)** — піддомени розв'язуються окремими викликами Worker; **Браузер (Web Workers)** — у пулі Web Workers вкладки, що створила запуск |
| Розв'язувач | **Реальний** (P1–P5) або **Демо** (симульовані числа) |

### Результати запуску

* **Статус.** «Успіх» — критерій досягнуто. «Завершено · ε не досягнуто» — цикл дійшов до ліміту ітерацій, але
  похибка лишилась вище ε; це не помилка і не успіх (жовтий бейдж, однаково на панелі, у списку запусків і на
  сторінці запуску). Також бувають «Помилка» та «Скасовано» (кнопка **Скасувати запуск** доступна, поки запуск іде).
* **Моніторинг:** похибка за ітераціями з лінією допуску, прогноз проти спостереження, завантаженість. GPU
  показується як «н/д», а не числом.
* **Декомпозиція:** теплова карта піддоменів (локальна складність, крок h, метод, вузли, вартість) для обраної
  ітерації.
* **Історія адаптації:** які стратегії змінювались і чому (E → S′, E → U′). Система вибирає серед методів FDM,
  AdaptiveFDM, FEM, AdaptiveFEM (P1–P4), FDTD (P4) і TMM (P5), тож історія може йти, наприклад, FDM → FEM →
  AdaptiveFEM; FVM, BEM і RCWA — лише довідкові записи каталогу (причини — у `docs/DEVIATIONS.md`).
* **Результат:** профілі проти аналітичного/еталонного розв'язку, амплітуда й поле P4, спектри T/R/A і поле |E| для
  P5. Вони перераховуються у вашому браузері (Web Worker) і так і підписані.
* **Час.** Біля кожного часу є позначка його джерела (підказка пояснює деталі). Час запуску на краю — це
  **round-trip**: годинник координатора навколо виклику підзадачі, тобто час розв'язувача **разом з накладними витратами
  виклику** (верхня межа часу розв'язання). Час браузерного пулу — реальний `performance.now()`; демо-запуск і сценарій
  масштабування — «симульовано»; час і прискорення в таблицях експериментів — «модель роботи» (вузло-кроки × калібрувальна
  стала, а не показання годинника). Лише для запусків, збережених до цієї зміни, час «не вимірюється у Worker» — тоді
  показано обсяг роботи (вузли сітки).
* **Повторити з іншими параметрами** на сторінці запуску відкриває форму з параметрами цього запуску.

### Експерименти

Сім експериментів тези (таблиці 4.1–4.6, оптика, масштабування). Результати обчислюються системою й кешуються;
кнопка перерахунку обчислює заново. Значення з тези показуються лише в окремих колонках «за тезою» і ніколи не
підмінюють обчислених. Кожен графік має «Показати таблицю даних».

### База знань

Усі запуски записуються: X, C(X), стратегія S, область Z, ефективність E та походження (які моделі використано).
Фільтр за задачею та текстовий пошук; на сторінці запису — **Знайти схожі** (k найближчих сусідів за X). На цій сторінці також є форма **Знайти схожі для нової задачі**: вона шукає сусідів для ще не запущеної задачі.
Сторінка оновлюється сама: запис, який зберіг завершений запуск (у цій вкладці, іншій вкладці чи іншому браузері), з'являється за кілька секунд без перезавантаження. Якщо ви на першій сторінці без пошуку, нові записи додаються у список самі; інакше (інша сторінка, активний пошук, курсор над таблицею) у заголовку картки з'являється кнопка **N нових записів · показати** — список не зміщується, доки ви її не натиснете.

### ML/RL

Реєстр моделей (предиктор, вартісна модель планувальника, політика PPO, діаграма глибини), картка й криві
навчання кожної, залежність від глибини (рис. 4.5), динаміка сітки евристики та RL (рис. 4.6, обчислюється у вашому
браузері), порівняння евристики з RL. Діалог **Перенавчання з бази знань** потребує адміністративного токена (лишається тільки в
`sessionStorage`); без нього сервер відмовить. Результати повного навчання в production — у
[`docs/ML.md`](ML.md).

### Клавіатура та доступність

* **Tab** — перший пункт «Перейти до основного вмісту» (skip-link); далі шість посилань навігації по порядку.
* Вибір задачі та сегментовані перемикачі — стрілки; повзунки — стрілки, **Home/End**; числові поля — ↑/↓.
* Вкладки сторінки запуску — стрілки ←/→, **Home/End**; **Tab** виходить з переліку вкладок до їхнього вмісту.
* Кожен графік має текстову альтернативу (таблицю даних); кольори не єдиний носій інформації.

### Обмеження публічного сервісу

Не більше **2 активних запусків** на клієнта, **12 створень запусків** і 60 запитів аналізу на хвилину з однієї
IP-адреси; розміри задач обмежені (відповідь 422 називає параметр, що перевищує ліміт). Це захищає спільний
розгорнутий сервіс; деталі — у [`docs/PLATFORM.md`](PLATFORM.md).

---

## English

### What it is

AMS is an intelligent adaptive numerical modeling system (the implementation of a dissertation). You describe a task
and your priorities; the system analyses it (features **X**, integral complexity **C(X)**, tier), chooses a strategy
**S** (method, mesh, step, decomposition), runs real numerical solvers on Cloudflare Workers or in your browser's Web
Workers and — when the error or the time leaves the admissible region — corrects the strategy (E → S′) or a single
sub-domain (E → U′). Every run is stored in the knowledge base.

At the top: the product name, the **UA / EN** language switch, the **system status** button and the light/dark
theme switch; below it the navigation: **Dashboard · New task · Experiments · Knowledge base · ML/RL · About**.
Language and theme are remembered in the browser. The status button carries one dot (green: everything works,
red: a service or the API fails, pulsing grey: checking); it opens a card with the version, build and mode and the
live state of D1, R2 and the Durable Object with their latency (`/api/health`, refreshed when the card opens and
every 30 s). Esc closes the card.

### Quick start (2 minutes)

1. Open **New task**. Keep **P1** and the default parameters — a live preview of the system's decision appears on
   the right: the features X, the complexity gauge C(X), the tier, the chosen strategy S\* and a table of the
   candidates with scores and the reasons for rejecting them.
2. Press **Start computation**. The run page opens and events arrive live (WebSocket) while the adaptation loop runs.
3. When the run is over, read the result cards and the tabs (**Monitoring, Decomposition, Adaptation history, Result,
   Events**).

If you do not want to configure anything, the **Dashboard** has a **Demo run (thesis example)** button: it runs the
thesis fixture, and its numbers are **simulated** and always carry a "simulated" badge.

### New task

| Element | What it does |
|---|---|
| Problem P1–P6 | P1 1D diffusion (analytic validation) · P2 diffusion with an adaptive mesh · P3 heat in a heterogeneous medium (the RL testbed) · P4 2D wave · P5 TE multilayer optics · P6 parallel-performance scenarios (demo solver only) |
| Parameters | the form is generated from the problem's schema: bounded numbers, switches, lists; server messages appear next to the field. A list of numbers (e.g. report times) is typed comma-separated; **while a field holds invalid text the Start button is disabled** and the hint below it points at the field |
| Priorities α, β, γ | the weights of error, time and resources in the objective J = αE + βT + γQ |
| Tolerance ε | a logarithmic slider from 10⁻⁶ to 10⁻¹ |
| Time budget | the time criterion of the admissible region E_dop |
| Max iterations | the bound of the closed adaptation loop (1–12) |
| Execution mode | **Edge (Workers)** — sub-domains are solved by separate Worker invocations; **Browser (Web Workers)** — in the Web Worker pool of the tab that created the run |
| Solver | **Real** (P1–P5) or **Demo** (simulated numbers) |

### Reading a run

* **Status.** "Success" — the criterion was met. "Finished · ε not reached" — the loop hit its iteration limit and
  the error stayed above ε; neither a failure nor a success (an amber badge, the same on the dashboard, in the recent
  runs and on the run page). There are also "Failed" and "Cancelled" (**Cancel run** is available while the run is going).
* **Monitoring:** error per iteration with the tolerance line, forecast vs observed, utilisation. GPU is shown as
  "n/a", never as a number.
* **Decomposition:** a heat map of the sub-domains (local complexity, step h, method, nodes, cost) for the chosen
  iteration.
* **Adaptation history:** which strategies changed and why (E → S′, E → U′). The engine chooses among FDM,
  AdaptiveFDM, FEM, AdaptiveFEM (P1–P4), FDTD (P4) and TMM (P5), so a history can read, for example, FDM → FEM →
  AdaptiveFEM; FVM, BEM and RCWA are catalog-only references (the reasons are in `docs/DEVIATIONS.md`).
* **Result:** profiles against the analytic/reference solution, the P4 amplitude and field, the P5 T/R/A spectra and
  the |E| map. These are re-solved in your browser (a Web Worker) and labelled so.
* **Time.** Every time carries a label of its source (the tooltip explains it). The time of an edge run is a **round
  trip**: the coordinator's clock around each subtask's call, i.e. solver time **plus dispatch overhead** (an upper bound
  of the solve). Browser-pool timings are real `performance.now()` readings; the demo run and the scaling study are
  labelled “simulated”; times and speedups in the experiment tables are a “work model” (node-steps × a calibrated
  constant, not a clock reading). Only runs stored before this change read “not measurable in a Worker” — the system
  then shows the work (mesh nodes) instead.
* **Repeat with other parameters** on the run page opens the form with this run's parameters.

### Experiments

The seven experiments of the thesis (tables 4.1–4.6, optics, scaling). Results are computed by the system and cached;
the recompute button computes them again. Thesis values only appear in separate "reported in thesis" columns and never
replace computed ones. Every chart has a "Show data table".

### Knowledge base

Every run is recorded: X, C(X), strategy S, region Z, efficiency E and provenance (which models were used). Filter by
problem and search by text; a record page offers **Find similar** (k nearest neighbours by X). The page also has a **Find similar records for a new task** form that looks up neighbours for a task you have not run yet.
The page keeps itself current: a record stored by a run that finishes (in this tab, another tab or another browser) shows up within a few seconds, without a reload. On the first page without a search new records are added to the list by themselves; otherwise (another page, an active search, the pointer over the table) a **N new records · show** button appears in the card header and the list does not move until you press it.

### ML/RL

The model registry (predictor, scheduler cost model, PPO policy, depth sweep), each model's card and training
curves, the depth sweep (fig. 4.5), the mesh dynamics of the heuristic and the RL policy (fig. 4.6, computed in your
browser) and the heuristic-vs-RL comparison. The **Retrain from the knowledge base** dialog needs an admin token (kept in `sessionStorage`
only); without it the server refuses. The production training results are in [`docs/ML.md`](ML.md).

### Keyboard and accessibility

* **Tab** — the first stop is the "Skip to main content" link; then the six navigation links in order.
* The problem picker and the segmented controls — arrow keys; sliders — arrows and **Home/End**; number fields — ↑/↓.
* The run tabs — ←/→ and **Home/End**; **Tab** leaves the tab list for its content.
* Every chart has a text alternative (its data table); colour is never the only carrier of information.

### Limits of the public service

At most **2 active runs** per client, **12 run creations** and 60 analysis requests per minute from one IP address;
task sizes are capped (a 422 answer names the parameter over the limit). This protects the shared deployment; see
[`docs/PLATFORM.md`](PLATFORM.md).
