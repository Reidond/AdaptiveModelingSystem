# Ukrainian UI glossary and style

Ukrainian is the default language of the interface. Every Ukrainian string (the `uk` dictionaries in
`apps/web/src/i18n/dicts/*.ts` and the `{ uk, en }` texts of `packages/core`) follows this page, so the
same idea is always called the same way. Terms come from the dissertation (`docs/thesis/thesis.md`)
wherever it has one.

## Style

- Write natural Ukrainian of a scientific interface. Translate the meaning, not the words: no calques
  such as «край» for *edge*, «теза» for *thesis*, «числовий метод» for *numerical method*.
- Keep the meaning of the English string exactly: no added or dropped facts, numbers, conditions.
- Keep `{placeholders}` as they are. The dictionary has no plural forms, so put a count after a colon
  («Рядків: {n}») instead of agreeing a noun with it.
- Labels, headings and buttons use sentence case. Buttons use the infinitive («Запустити», «Скасувати»).
- Quotes «…», a spaced em dash « — », the ellipsis «…», apostrophe «'». Decimal comma in prose
  («0,05»); formulas, code and identifiers keep their own notation.
- Units: мс, с, МБ, нм; a space between the number and the unit.
- Names of the thesis modules stay in English (Problem Analyzer, Complexity Estimator, ML Predictor,
  Decision Engine, RL Controller, Scheduler, Execution Engine, Resource Manager, Result Aggregator,
  System Monitor, Knowledge Base) where the text names the module; in running prose the Ukrainian
  term is fine («база знань», «планувальник»).
- Product and API names stay as they are: Cloudflare, Cloudflare Workers, Worker, Durable Object, D1,
  R2, Workflows, Web Worker, WebGPU, TypeScript, PPO, MLP, `performance.now()`, `sessionStorage`,
  service binding.
- An English jargon term that is not a product name is translated; give the English in brackets only
  where a reader may look it up, once per text: «тривалість розкладу (makespan)».

## Terms

| English | Українською | Note |
|---|---|---|
| edge (Cloudflare's network) | Cloudflare, сервери Cloudflare | never «край»; execution mode «Cloudflare (Workers)»; «запуск на Cloudflare» |
| edge CPU / edge cluster | CPU Cloudflare Worker / кластер Cloudflare Workers | resources |
| browser pool | пул Web Worker у браузері | |
| round trip | повний цикл виклику | badge: «Cloudflare · повний цикл» |
| fan-out | паралельне розсилання підзадач | |
| dispatch overhead | накладні витрати на виклик | |
| isolate | ізолят V8 | |
| makespan | тривалість розкладу | |
| wall time | фактичний час | |
| work model | модель обсягу роботи | |
| simulated | змодельовано | not «симульовано» |
| thesis / dissertation | дисертація | «наведено в дисертації (довідково)» |
| task, problem (P1–P6) | задача | |
| subtask | підзадача | |
| run (noun / verb) | запуск / запустити | |
| iteration | ітерація | |
| tier (base / adaptive / intelligent) | клас стратегії: базова / адаптивна / інтелектуальна | thesis table 2.x |
| strategy S | стратегія S | |
| level L₁…L₅ | рівень | L₃ «чисельний метод» |
| numerical method | чисельний метод | |
| decomposition | декомпозиція | |
| integral complexity C(X) | інтегральна складність C(X) | |
| mesh, grid | сітка | uniform «рівномірна», adaptive «адаптивна» |
| refine / refinement | згущувати / згущення сітки | thesis |
| coarsen / coarsening | розріджувати / розрідження сітки | thesis |
| cell / node | комірка / вузол | |
| node-steps | вузло-кроки | |
| step Δx, time step τ | крок Δx, крок за часом τ | |
| solver | розв'язувач | |
| reference solution | еталонний розв'язок | |
| error | похибка | relative L2 «відносна похибка L2» |
| tolerance ε | допустима похибка ε | |
| converged | критерії виконано | |
| speedup / efficiency | прискорення / ефективність | |
| forecast, prediction | прогноз | |
| heuristic | евристика, евристичний | |
| knowledge base / record | база знань / запис | |
| nearest neighbours | найближчі сусіди | |
| scheduler | планувальник (Scheduler) | |
| resources R | обчислювальні ресурси R | |
| virtual cluster | віртуальний кластер | |
| policy (RL) | політика | thesis |
| reward | винагорода | thesis |
| episode / agent | епізод / агент | |
| actor / critic | актор / критик | |
| advantage | перевага (advantage) | |
| rollout | прогін | |
| behaviour cloning | клонування поведінки | |
| teacher / student | вчитель / учень | |
| distillation | дистиляція | |
| checkpoint | знімок моделі | «контрольні точки» are the points x of a problem |
| learning rate | швидкість навчання | |
| epoch / batch / loss | епоха / пакет / функція втрат | |
| hidden layer / depth / weights | прихований шар / глибина / ваги | |
| dataset / sample | набір даних / зразок | |
| split: train / validation / test / confirm | вибірка: навчальна / валідаційна / тестова / підтверджувальна | |
| held-out | відкладена | |
| smoke / full (training profile) | пробний / повний | |
| model registry / bundled model | реєстр моделей / вбудована модель | |
| active / activate | активна / активувати | |
| run states: queued, starting, running, succeeded, failed, cancelled | у черзі, запускається, виконується, завершено, помилка, скасовано | |
| decision engine (prose) | механізм прийняття рішень | thesis |
| RL controller, Δx controller | RL-контролер, контролер кроку Δx | not «регулятор» |
| fallback | резервний (резервна евристика, резервне виконання, резервна формула) | not «запасний» |
| coupling (feature of X) | зв'язаність | «зв'язність» is graph connectivity |
| multiphysics / hot spots | мультифізичність / гарячі зони | thesis §4.4 |
| model size N | розмірність дискретної моделі N | thesis §2 |
| report times t / probe points x | контрольні моменти часу t / контрольні точки x | thesis §4.1 |
| split / merge thresholds η_th / η_low | поріг розбиття / поріг об'єднання | thesis §4.5 |
| E_dop | область допустимих характеристик виконання | |
| time budget | бюджет часу | |
| planned / wall / observed | плановий / фактичний / фактична похибка | |
| work (metric) | обсяг роботи | |
| live (updates) | в/у реальному часі | not «наживо» |
| simulation | моделювання; discrete-event — дискретно-подієве моделювання | |
| load balance / communication imbalance | збалансованість навантаження / комунікаційний дисбаланс | thesis §4.4 |
| damped | із затуханням; damping γ — коефіцієнт загасання γ | |
| Crank–Nicolson / backward Euler | схема Кранка — Ніколсон / обернений метод Ейлера | |
| adaptive λ sampling | адаптивна дискретизація λ | «вибірка» is for datasets |
| L2 error | похибка L2 | |
| loss | функція втрат | never «втрата» |
| return (RL) | сумарна винагорода за епізод | |
| trainer | модуль навчання | |
| residual policy / override margin | залишкова політика / поріг заміни дії евристики | |
| seed | зерно генератора випадкових чисел (seed) | |
| fine-tune / retrain from the KB | донавчити / перенавчання на даних бази знань | |
| sweep (depth sweep) | перебір | «прогін» is a rollout |
| column (table) | стовпець | not «колонка» |
| thesis section | підрозділ 4.x (підрозд. 4.x) | |
| vs / against (captions) | порівняно з, відносно | never «проти» |
| "a clock does not advance" | годинник не йде | |
| clock resolution | роздільна здатність годинника | |
| production (environment) | робоче середовище | |
| counts | «Кількість вузлів …», or «вузлів: {n}» | no «Макс.», «Мін.», «Коеф.» abbreviations |
| intervals with decimals | «[0; 1]», «t = 0,05», «u(0; 0,05)» | semicolon separates numbers with decimal commas |
