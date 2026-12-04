/**
 * Experiments pages strings (index + one page per thesis experiment). Numbers shown on those pages are
 * computed live; thesis values appear only as separately labelled reference (SPEC §9).
 */
export const uk = {
  "experiments.title": "Експерименти",
  "experiments.lead":
    "Відтворення експериментів розділу 4: усі числа обчислює система, а окремий стовпець «Наведено в дисертації» — лише для довідки.",
  "experiments.lead2":
    "Кожна сторінка містить обчислені таблиці й графіки, а також відкрито описані відмінності від дисертації; результати кешуються на сервері, і їх можна перерахувати.",
  "experiments.group.numerical": "Чисельні експерименти розділу 4",
  "experiments.group.numericalLead":
    "Обчислюються на сервері (Cloudflare Worker) розв'язувачами @ams/core; профілі для рисунків — у вашому браузері.",
  "experiments.group.ml": "Експерименти ML/RL",
  "experiments.group.mlLead":
    "Навчання виконується на Cloudflare; ці два експерименти відкриваються на сторінці ML/RL.",
  "experiments.index.cached": "У кеші · {date} · обчислено за {time}",
  "experiments.index.notComputed": "Ще не обчислено — буде обчислено під час відкриття",
  "experiments.pageTitle": "Експеримент {id}",
  "experiments.loading": "Завантаження експерименту",
  "experiments.loadError": "Не вдалося отримати результат експерименту.",
  "experiments.notFound.title": "Експеримент не знайдено",
  "experiments.notFound.heading": "Немає експерименту «{id}»",
  "experiments.notFound.hint": "Доступні експерименти перелічено на сторінці «Експерименти».",
  "experiments.notFound.back": "До списку експериментів",

  "experiments.ref.t4.1": "підрозд. 4.2 · табл. 4.1 · рис. 4.1",
  "experiments.ref.t4.2": "підрозд. 4.2 · табл. 4.2 · рис. 4.2",
  "experiments.ref.t4.3": "підрозд. 4.3 · табл. 4.3",
  "experiments.ref.t4.4": "підрозд. 4.3 · табл. 4.4 · рис. 4.7",
  "experiments.ref.t4.6": "підрозд. 4.5 · табл. 4.6 · рис. 4.12, 4.13",
  "experiments.ref.optics": "підрозд. 4.2 · рис. 4.3, 4.4 · підрозд. 4.5 · рис. 4.14 · табл. 4.7",
  "experiments.ref.scaling": "підрозд. 4.4 · табл. 4.5 · рис. 4.8–4.11",
  "experiments.ref.depth": "підрозд. 4.1 · рис. 4.5",
  "experiments.ref.rl": "підрозд. 4.3 · рис. 4.6",
  "experiments.problem.P1": "P1 · 1D дифузія",
  "experiments.problem.P2": "P2 · 1D адаптивна сітка",
  "experiments.problem.P3": "P3 · 1D теплопровідність",
  "experiments.problem.P4": "P4 · 2D хвильове рівняння",
  "experiments.problem.P5": "P5 · багатошарова оптика",
  "experiments.problem.P6": "P6 · паралельні сценарії",
  "experiments.desc.t4.1":
    "Чисельний розв'язок задачі дифузії з початковим дельта-імпульсом порівняно з аналітичним у контрольних точках (t = 0,05).",
  "experiments.desc.t4.2":
    "Адаптивна сітка порівняно з еталонною дрібною рівномірною (h = 0,01): похибки в точках і вартість у вузлах та вузло-кроках.",
  "experiments.desc.t4.3":
    "Теплопровідність у неоднорідному середовищі, профілі k(x) A–D: еталонна, груба рівномірна та адаптивна сітки.",
  "experiments.desc.t4.4":
    "Затухання амплітуди хвильової моди в прямокутній області: точні та чисельні значення на рівномірній і адаптивній сітках.",
  "experiments.desc.t4.6":
    "Дифузія на [0, 1]: рівномірні сітки h = 0,01 і 0,05 порівняно з адаптивною — вузли, вузло-кроки та похибка.",
  "experiments.desc.optics":
    "Багатошарова структура (TMM): спектри T і R, профіль n(z), карта поля |E(z, λ)|, адаптивна дискретизація спектра, рекомендації.",
  "experiments.desc.scaling":
    "Масштабування на віртуальному кластері: режими розподілу навантаження «статичний», «динамічний» і «динамічний + ML» для p = 1…32.",
  "experiments.ml.badge": "ML/RL",
  "experiments.ml.depth.title": "Залежність від глибини мережі",
  "experiments.ml.depth.desc":
    "Перебір глибини MLP-предиктора від 1 до 10: похибка прогнозу та вартість навчання (рис. 4.5).",
  "experiments.ml.rl.title": "Динаміка зміни сітки під керуванням RL",
  "experiments.ml.rl.desc":
    "Як змінюється адаптивна сітка, коли нею керує політика RL-контролера, порівняно з евристикою (рис. 4.6).",
  "experiments.ml.footer": "Відкривається на сторінці ML/RL",

  "experiments.recompute": "Перерахувати",
  "experiments.recompute.running": "Перерахунок…",
  "experiments.recompute.done": "Експеримент перераховано",
  "experiments.recompute.failed": "Не вдалося перерахувати експеримент",
  "experiments.repeat.label": "Кількість повторень для медіани часу",
  "experiments.repeat.option": "{n} ×",
  "experiments.rateLimited.title": "Забагато перерахунків",
  "experiments.rateLimited.toast":
    "Перерахунок обмежено до 12 разів на хвилину для одного клієнта. Спробуйте ще раз за хвилину.",
  "experiments.rateLimited.inline":
    "Перерахунок тимчасово обмежено (12 разів на хвилину). Повторити можна через {s} с — показано збережений результат.",
  "experiments.status.cached": "з кешу",
  "experiments.status.computed": "обчислено щойно",
  "experiments.status.cachedAt": "обчислено {date}",
  "experiments.status.compute": "Час обчислення на сервері: {time}",
  "experiments.status.computeHint":
    "Повний цикл виклику, який обчислив експеримент (разом із накладними витратами на виклик); це не час окремих запусків у таблицях.",

  "experiments.honesty.title": "Чесно про відмінності від дисертації",
  "experiments.honesty.lead":
    "Що саме тут обчислюється інакше, ніж у дисертації, і чому числа можуть не збігатися.",
  "experiments.serverNotes": "Примітки розв'язувача",
  "experiments.serverNotes.lead": "Дослівно з відповіді сервера (англійською):",
  "experiments.timingNote":
    "Час у цій таблиці обчислено за моделлю обсягу роботи, а не зчитано з годинника: виміряні під час запуску вузло-кроки × відкалібрована стала для кожного ядра (під час обчислень годинник Worker не йде). Тому прискорення та ефективність за часом — це відношення змодельованої роботи, а не секунд; значення менше 1 мс показано як «<1 мс», і вони не характеризують швидкість. Мірою вартості є вузло-кроки та відношення вартостей (не залежать від апаратного забезпечення).",
  "experiments.timingNote.unlabelled":
    "Час — це показання годинника Worker на сервері без позначки джерела (обчислено старішою версією): у робочому середовищі під час обчислень цей годинник не йде, тож такий час фактично не виміряно; значення менше 1 мс показано як «<1 мс», і вони не характеризують швидкість. Мірою вартості є вузло-кроки та відношення вартостей (не залежать від апаратного забезпечення).",
  "experiments.browserNote":
    "Профілі розв'язків не входять до відповіді API: їх обчислюють у вашому браузері (Web Worker) ті самі розв'язувачі @ams/core.",
  "experiments.profilesError": "Не вдалося обчислити профілі в браузері.",
  "experiments.profilesLoading": "Обчислення профілів у браузері",
  "experiments.tableDownsampled":
    "Таблиця — скорочений підсумок (рядків: {n}), а не всі точки графіка.",
  "experiments.refHint": "наведено в дисертації: {v} (довідково)",
  "experiments.unit.ms": "мс",
  "experiments.unit.s": "с",
  "experiments.unit.simS": "с (змодельовано)",
  "experiments.view.label": "Масштаб графіка",
  "experiments.view.zoom": "Навколо x = 0",
  "experiments.view.full": "Уся область",

  "experiments.axis.x": "x",
  "experiments.axis.u": "u(x, t)",
  "experiments.axis.uT": "u(x, T)",
  "experiments.axis.t": "Час t, с",
  "experiments.axis.lambda": "λ, нм",
  "experiments.axis.z": "Глибина z, нм",
  "experiments.axis.n": "Показник заломлення n",
  "experiments.axis.p": "Кількість процесів p",
  "experiments.axis.nodes": "Кількість вузлів",
  "experiments.axis.nodeSteps": "Вузло-кроки",
  "experiments.axis.maxError": "Макс. похибка",
  "experiments.axis.dx": "Δx",
  "experiments.axis.k": "k(x)",
  "experiments.axis.l2": "Похибка L2, %",
  "experiments.axis.amplitude": "Амплітуда моди",
  "experiments.axis.relErrorPct": "Відносна похибка, %",
  "experiments.axis.dlambda": "Δλ, нм",
  "experiments.axis.points": "Кількість точок",

  "experiments.legend.analytic": "Аналітичний, t = {t}",
  "experiments.legend.adaptiveNodes": "Вузли адаптивної сітки, t = {t}",
  "experiments.legend.analyticShort": "Аналітичний",
  "experiments.legend.numeric": "Чисельний (адаптивний)",
  "experiments.legend.adaptive": "Адаптивна",
  "experiments.legend.uniform": "Рівномірна",
  "experiments.legend.uniformFine": "Рівномірна h = 0,01",
  "experiments.legend.uniformCoarse": "Рівномірна h = 0,05",
  "experiments.legend.exact": "Точний (спектральний)",
  "experiments.legend.adaptiveNodesShort": "Вузли адаптивної сітки",
  "experiments.legend.reference": "Еталон (дрібна сітка)",
  "experiments.legend.coarse": "Груба рівномірна",
  "experiments.legend.adaptiveHeuristic": "Адаптивна (евристика Δx)",
  "experiments.legend.equalNodes": "Рівномірна з тією ж кількістю вузлів",
  "experiments.legend.modelUniform": "Модель (рівномірна сітка)",
  "experiments.legend.modelAdaptive": "Модель (адаптивна сітка)",
  "experiments.legend.thesisAnalytic": "Аналітична — з дисертації (довідково)",
  "experiments.legend.thesisModel": "Модель — з дисертації (довідково)",
  "experiments.legend.thesisError": "Похибка — з дисертації (довідково)",
  "experiments.legend.thesisRef": "З дисертації (довідково)",
  "experiments.legend.adaptiveSamples": "Вузли адаптивної дискретизації",

  "experiments.col.timeServer": "Час на сервері",
  "experiments.col.costRatio": "Виграш у вузло-кроках",
  "experiments.col.speedupMeasured": "Прискорення за часом",
  "experiments.col.profile": "Профіль k(x)",
  "experiments.col.dxRange": "Δx мін…макс",
  "experiments.col.layer": "Шар",
  "experiments.col.thicknessNm": "Товщина, нм",
  "experiments.col.maxE": "max |E|",
  "experiments.col.zAtMax": "z у максимумі, нм",
  "experiments.col.stack": "Структура",

  "experiments.method.uniformFine": "Рівномірна h = 0,01",
  "experiments.method.uniformCoarse": "Рівномірна h = 0,05",
  "experiments.method.adaptive": "Адаптивна",
  "experiments.method.uniform": "Рівномірна",
  "experiments.method.gridSelection": "Адаптивна (підбір сітки)",
  "experiments.method.reference": "Еталон (дрібна сітка)",
  "experiments.method.coarse": "Груба рівномірна",
  "experiments.method.heuristic": "Адаптивна (евристика Δx)",
  "experiments.method.rl": "Адаптивна (політика RL)",
  "experiments.method.equalNodes": "Рівномірна з тією ж кількістю вузлів ({n})",

  "experiments.refKey.analytic": "аналіт.",
  "experiments.refKey.numeric": "числ.",
  "experiments.refKey.reference": "еталон",
  "experiments.refKey.adaptive": "адапт.",
  "experiments.refKey.model": "модель",
  "experiments.refKey.relativeErrorPercent": "похибка, %",
  "experiments.ref.show": "Показати ({n})",
  "experiments.ref.hint":
    "Значення цього рядка, наведені в дисертації, — лише для довідки: ця система їх не обчислювала.",
  "experiments.refKey.Nx": "Nx",
  "experiments.refKey.dxMin": "Δx_min",
  "experiments.refKey.dxMax": "Δx_max",
  "experiments.refKey.Nt": "N_t",
  "experiments.refKey.timeS": "час, с (Python)",
  "experiments.refKey.l2Percent": "L2, %",
  "experiments.refKey.maxPercent": "макс., %",
  "experiments.refKey.speedup": "прискор.",
  "experiments.refKey.meanReward": "R",
  "experiments.refKey.nodes": "вузлів",
  "experiments.refKey.maxError": "макс. похибка",
  "experiments.refKey.adaptiveMeanDeviationPercent": "відх. адапт., %",
  "experiments.refKey.uniformMeanDeviationPercent": "відх. без адапт., %",
  "experiments.refKey.resourceSavings": "економія ресурсів",
  "experiments.refKey.time": "T, с",
  "experiments.refKey.efficiency": "E_p",

  // t4.1
  "experiments.t41.peak": "Аналітичне u(0; 0,05)",
  "experiments.t41.peakHint": "обчислено для D = 0,01",
  "experiments.t41.errAdaptive": "Макс. відносна похибка, адаптивна сітка",
  "experiments.t41.errHint": "у контрольних точках",
  "experiments.t41.errUniform": "Макс. відносна похибка, рівномірна сітка",
  "experiments.t41.l2Adaptive": "Відносна похибка L2, адаптивна сітка",
  "experiments.t41.l2Uniform": "Відносна похибка L2, рівномірна сітка",
  "experiments.t41.nodes": "Кількість вузлів: рівномірна / адаптивна (середня)",
  "experiments.t41.nodesHint": "h = 0,01 порівняно з адаптивною сіткою",
  "experiments.t41.profiles.title": "Профілі u(x, t): аналітичний і чисельний розв'язки",
  "experiments.t41.profiles.sub":
    "Рис. 4.1: лінії — аналітичний розв'язок, точки — вузли адаптивної сітки в моменти t = 0,01; 0,05; 0,1",
  "experiments.t41.error.title": "Похибка у вузлах",
  "experiments.t41.error.sub": "|u_числ − u_аналіт| / max u_аналіт при t = 0,05",
  "experiments.t41.error.note":
    "Похибки, менші за 10⁻¹⁶ від піка (машинна точність), на графіку не показано: далеко від піка аналітичне значення < 10⁻⁵⁰, і «похибка» там — лише хвіст аналітичного розв'язку.",
  "experiments.t41.errAxis": "Похибка / max u",

  // t4.2
  "experiments.t42.nodesUniform": "Кількість вузлів, рівномірна сітка (h = 0,01)",
  "experiments.t42.nodesAdaptive": "Кількість вузлів, адаптивна сітка (середня за часом)",
  "experiments.t42.saving": "Економія вузлів",
  "experiments.t42.stepRatio": "Виграш у вузло-кроках",
  "experiments.t42.stepRatioHint":
    "рівномірна / адаптивна; не залежить від апаратного забезпечення",
  "experiments.t42.profiles.title": "Адаптивна сітка порівняно з дрібною рівномірною (t = 0,05)",
  "experiments.t42.profiles.sub":
    "Рис. 4.2: лінія — рівномірна сітка, точки — вузли адаптивної сітки",
  "experiments.t42.nodes.title": "Кількість вузлів у часі",
  "experiments.t42.nodes.sub":
    "Адаптивна сітка згущується біля піка й розріджується далеко від нього",

  // t4.3
  "experiments.t43.adaptiveL2": "Похибка L2, адаптивна сітка (мін–макс)",
  "experiments.t43.rangeHint": "для профілів A–D",
  "experiments.t43.coarseL2": "Похибка L2, груба рівномірна сітка",
  "experiments.t43.equalL2": "Похибка L2, рівномірна сітка з тією ж кількістю вузлів",
  "experiments.t43.equalHint": "додатковий базовий варіант, якого немає в дисертації",
  "experiments.t43.nxMean": "Середня кількість комірок, адаптивна сітка",
  "experiments.t43.nxHint": "комірок в еталоні: {n}",
  "experiments.t43.costRatio": "Виграш у вузло-кроках, адаптивна сітка",
  "experiments.t43.costHint": "еталон / адаптивна",
  "experiments.t43.weights": "Вагові коефіцієнти винагороди",
  "experiments.t43.weightsHint": "R = −(α·L2 + β·cost)",
  "experiments.t43.tableNote":
    "Прискорення за часом показано, лише коли обидва значення часу ≥ 1 мс; «—» означає, що час замалий для змістовного відношення.",
  "experiments.t43.selectLabel": "Профіль k(x):",
  "experiments.t43.field.title": "Розв'язок u(x, T), профіль {p}",
  "experiments.t43.field.sub": "Еталонна, груба рівномірна та адаптивна сітки",
  "experiments.t43.k.title": "Коефіцієнт теплопровідності k(x), профіль {p}",
  "experiments.t43.dx.title": "Розмір комірки Δx(x) адаптивної сітки, профіль {p}",
  "experiments.t43.dx.sub": "Дрібніші комірки біля стрибків k та імпульсів",
  "experiments.t43.err.title": "Похибка L2 за профілями",
  "experiments.t43.err.sub":
    "Груба рівномірна, рівномірна з тією ж кількістю вузлів та адаптивна сітки",

  // t4.4
  "experiments.t44.errUniform": "Макс. відносна похибка, рівномірна сітка",
  "experiments.t44.errHint": "амплітуда моди, t = 0,1…0,5",
  "experiments.t44.errAdaptive": "Макс. відносна похибка, адаптивна сітка",
  "experiments.t44.grid": "Обрана сітка (кількість інтервалів)",
  "experiments.t44.gridHint": "самозбіжність, ε = {eps}",
  "experiments.t44.stepRatio": "Виграш у вузло-кроках",
  "experiments.t44.stepRatioHint": "рівномірна / адаптивна (з урахуванням усіх пробних сіток)",
  "experiments.t44.ampRange": "Аналітична амплітуда",
  "experiments.t44.ampHint": "від першого до останнього моменту часу",
  "experiments.t44.amp.title": "Амплітуда моди: точна та чисельна",
  "experiments.t44.amp.sub":
    "Рис. 4.7А; сірий пунктир — значення, наведені в дисертації (довідково)",
  "experiments.t44.err.title": "Відносна похибка амплітуди",
  "experiments.t44.err.sub": "Рис. 4.7Б",
  "experiments.t44.refNote":
    "Сірі позначки — значення, наведені в дисертації; їх показано лише для порівняння форми кривої, в обчисленнях вони не використовуються.",

  // t4.6
  "experiments.t46.nodes": "Кількість вузлів, адаптивна сітка",
  "experiments.t46.nodesHint": "рівномірна h = 0,01 — вузлів: {fine}",
  "experiments.t46.errVsFine": "Похибка адаптивної / рівномірної h = 0,01",
  "experiments.t46.errHint": "макс. похибка відносно спектрального розв'язку",
  "experiments.t46.errVsCoarse": "Похибка адаптивної / рівномірної h = 0,05",
  "experiments.t46.etaFine": "η відносно h = 0,01 (за вузло-кроками)",
  "experiments.t46.etaHint": "η = (E_баз / E_адапт) · (W_баз / W_адапт), W — вузло-кроки",
  "experiments.t46.etaCoarse": "η відносно h = 0,05 (за вузло-кроками)",
  "experiments.t46.profiles.title": "Профіль u(x, T): три варіанти сітки",
  "experiments.t46.profiles.sub":
    "Рис. 4.12: точний розв'язок, вузли рівномірних та адаптивної сіток у момент T",
  "experiments.t46.spacing.title": "Розмір комірки адаптивної сітки",
  "experiments.t46.spacing.sub": "Рис. 4.13: Δx(x) порівняно з кроками рівномірних сіток",
  "experiments.t46.work.title": "Похибка залежно від вартості",
  "experiments.t46.work.sub": "Макс. похибка та вузло-кроки кожного варіанта",

  // optics
  "experiments.optics.samples": "Кількість точок спектра: рівномірна / адаптивна",
  "experiments.optics.samplesHint": "структура з дисертації (за замовчуванням)",
  "experiments.optics.meanT": "Середнє пропускання T",
  "experiments.optics.rangeT": "T: мін–макс",
  "experiments.optics.rangeHint": "максимум при λ = {l} нм",
  "experiments.optics.energy": "Макс. |1 − R − T|",
  "experiments.optics.energyHint": "збереження енергії (без поглинання)",
  "experiments.optics.strongest": "Найсильніше поле",
  "experiments.optics.strongestValue": "шар {layer} · {l} нм",
  "experiments.optics.strongestHint": "n = {n}; {ref}",
  "experiments.optics.thesisLayer": "шар n = 2,0 завтовшки 50 нм",
  "experiments.optics.stack.thesis": "Структура з дисертації",
  "experiments.optics.stack.bragg": "Брегівський резонатор",
  "experiments.optics.spectrumNote":
    "Показано дев'ять довжин хвиль із щільного сканування; A = 1 − R − T (0 — з точністю до округлення).",
  "experiments.optics.samplingNote":
    "Структура з дисертації: 1,5/100 → 2,0/50 → 1,7/200 (n/нм). Брегівський резонатор (додали ми): (HL)⁴ 2L (LH)⁴, n_H = 2,3, n_L = 1,38, κ_H = 0,002. Допуск на положення піків і метрику «середнє відхилення T» описано в примітках нижче; виграш — відношення кількостей точок.",
  "experiments.optics.spectrum.title": "Спектри T(λ) і R(λ)",
  "experiments.optics.spectrum.sub":
    "Рис. 4.4Б; точки — вузли адаптивної дискретизації на кривій T",
  "experiments.optics.index.title": "Профіль показника заломлення n(z)",
  "experiments.optics.index.sub": "Рис. 4.4А: шари від боку падіння хвилі",
  "experiments.optics.field.title": "Розподіл поля |E(z, λ)| у структурі",
  "experiments.optics.field.sub": "Рис. 4.3; пунктир — межі шарів",
  "experiments.optics.field.note":
    "Обчислено у вашому браузері; на карті показано кожен {stride}-й відлік (усього відліків: {samples}). У таблиці — максимум за глибиною для довжин хвиль із кроком 50 нм.",
  "experiments.optics.spacing.title": "Крок адаптивної дискретизації за довжиною хвилі",
  "experiments.optics.spacing.sub":
    "Рис. 4.14: відстань між сусідніми вузлами адаптивної дискретизації та крок рівномірної сітки",
  "experiments.optics.budget.title": "Кількість точок для заданої точності положення піків",
  "experiments.optics.budget.sub": "Рівномірна та адаптивна дискретизація для двох структур",
  "experiments.optics.rec.title": "Рекомендації з оптимізації (за правилами)",
  "experiments.optics.rec.sub":
    "Сформовано за задокументованими правилами на основі обчисленого спектра",
  "experiments.optics.rec.none": "Рекомендацій немає.",
  "experiments.optics.rec.layers": "Товщини шарів",
  "experiments.optics.rec.layer": "Шар {n}",
  "experiments.optics.rec.quarter": "зараз {now} нм → ≈ {to} нм (відхилення {dev} %, λ = {l} нм)",
  "experiments.optics.rec.range": "зараз {now} нм → {lo}–{hi} нм",
  "experiments.optics.rec.intermediate": "Проміжний шар",
  "experiments.optics.rec.between": "Між шарами {a} і {b}",
  "experiments.optics.rec.intermediateValues": "n ≈ {n}, d ≈ {d} нм; відбиття на межі {r}",
  "experiments.optics.rec.broadband": "Широкосмугова оптимізація",
  "experiments.optics.rec.broadbandValues":
    "діапазон {lo}–{hi} нм; середнє T = {mean}, пульсація T = {ripple}",
  "experiments.optics.rec.note":
    "Правила: відхилення від чвертьхвильової умови > 10 %, тонкий шар із найвищим n, відбиття на межі > 0,5 %. Це не копія прикладу з дисертації.",

  // scaling
  "experiments.scaling.selectLabel": "Сценарій:",
  "experiments.scaling.scn.hotspots": "Складна область із «гарячими зонами» (h₀ → 0,01·h₀)",
  "experiments.scaling.scn.multilayer": "Багатошарова система: 100 шарів, контраст до 10⁶",
  "experiments.scaling.scn.multiphysics": "Мультифізика (тепло → механіка → ЕМ), важкі ядра",
  "experiments.scaling.t1": "T(1), час послідовного виконання",
  "experiments.scaling.t1Hint": "змодельовані секунди",
  "experiments.scaling.statSpeedup": "Прискорення при p = {p}",
  "experiments.scaling.statEfficiency": "Ефективність при p = {p}",
  "experiments.scaling.statBalance": "Збалансованість навантаження при p = {p}",
  "experiments.scaling.statComm": "Комунікаційний дисбаланс при p = {p}",
  "experiments.scaling.commHint": "менше — краще; {modes}",
  "experiments.scaling.speedup": "Прискорення S(p)",
  "experiments.scaling.efficiency": "Ефективність E(p) = S(p)/p",
  "experiments.scaling.time": "Час розв'язання T(p), змодельовані с",
  "experiments.scaling.balance": "Збалансованість навантаження",
  "experiments.scaling.comm": "Комунікаційний дисбаланс (менше — краще)",
  "experiments.scaling.ideal": "Ідеал",
  "experiments.scaling.refNote":
    "Порожні ромби — значення, наведені в дисертації для p = {p} (довідково); усі суцільні лінії змодельовано.",
  "experiments.scaling.simNote": "Усі значення — результат моделювання віртуального кластера.",
  "experiments.scaling.tableNote":
    "Час — у змодельованих секундах (дискретно-подієве моделювання), а не виміряний на реальному кластері.",
  "experiments.mode.static": "Статичний",
  "experiments.mode.dynamic": "Динамічний",
  "experiments.mode.dynamicMl": "Динамічний + ML",

  // honest differences
  "experiments.note.t41.1":
    "Значення таблиці 4.1 дисертації не узгоджуються з наведеним там же D = 0,01: аналітичне u(0; 0,05) тут дорівнює {peak}. Значення з дисертації показано лише в довідковому стовпці.",
  "experiments.note.t41.2":
    "Далеко від піка (|x| ≥ 0,5) аналітичний розв'язок менший за 10⁻⁵⁰, тому відносну похибку там обчислено за резервною формулою — через масштабовану абсолютну похибку (такі рядки позначено в стовпці резервної формули).",
  "experiments.note.t41.3":
    "Дельта-функцію неможливо задати на сітці, тому обидва розв'язки починаються з аналітичного гауссового профілю в момент t₀ = 10⁻³ (усередненого по комірках); рівномірний варіант — явна схема з h = 0,01, Δt = 0,001.",
  "experiments.note.t41.4":
    "Адаптивна сітка складається з діадичних комірок (поділ навпіл, градація 2:1) із Δx від 0,08 до 0,01; індикатор — нормований градієнт і його стрибок (η_th = 0,05, η_low = 0,01).",
  "experiments.note.t42.1":
    "Еталон — наш власний розв'язок на дрібній рівномірній сітці (h = 0,01, Δt = 0,001), а не розрахунок із дисертації; при |x| ≥ 0,5 значення ≈ 0, тому відносну похибку там обчислено за резервною формулою.",
  "experiments.note.t42.2":
    "Довідковий стовпець із дисертації має ту саму розбіжність із D = 0,01, що й таблиця 4.1: його значення наведено лише для довідки.",
  "experiments.note.t42.3":
    "Економію вузлів і вузло-кроків обчислено, і вона не залежить від апаратного забезпечення; сітка діадична (комірки діляться навпіл), тому можливі Δx — це базова комірка, поділена на степінь двійки.",
  "experiments.note.t42.4":
    "Час обчислено за моделлю обсягу роботи (виміряні вузло-кроки × відкалібрована стала для кожного ядра) у мілісекундах JavaScript, а не в секундах Python, як у дисертації; на такій малій задачі він становить ≈ 0–1 мс і не характеризує швидкість.",
  "experiments.note.t43.1":
    "Усі варіанти використовують одну неявну сітку за часом (схема Кранка — Ніколсон зі стартом Раннахера, N_t = 1000), тож відмінності суто просторові; у дисертації застосовано явну схему з обмеженням CFL (N_t = 280…18000), тому N_t і час не можна порівнювати з нею.",
  "experiments.note.t43.2":
    "Δx регулює детермінована евристика (індикатори градієнта, стрибка градієнта та стрибка потоку; η_th = 0,05, η_low = 0,01), а не політика PPO; «винагорода» — значення R = −(α·L2 + β·cost) за епізод з α = 1, β = 0,1, а не статистика навчання RL.",
  "experiments.note.t43.3":
    "Масштаб k₀, початкову умову (три гауссові імпульси) і профіль D (випадковий, із фіксованим зерном генератора) обрали ми; адаптивний Δx лежить у межах [L/2048, L/256]. Рядок «рівномірна з тією ж кількістю вузлів» додали ми.",
  "experiments.note.t43.4":
    "Час обчислено за моделлю обсягу роботи, а не зчитано з годинника (під час обчислень годинник Worker не йде): прискорення за часом — це відношення змодельованої роботи, а не секунд, і його показано, лише коли обидва значення часу ≥ 1 мс. Мірою вартості є виграш у вузло-кроках.",
  "experiments.note.t44.1":
    "Показано модальну амплітуду початкової моди sin(πx)sin(πy) порівняно з точним розв'язком із затуханням (c = 0,5, γ = 0,5): вона монотонно спадає від {a0} (t = {t0}) до {a1} (t = {t1}). Крива з дисертації не випливає з рівняння u_tt + γu_t = c²Δu для власної моди.",
  "experiments.note.t44.2":
    "Адаптивний варіант — підбір сітки за самозбіжністю (оцінка Річардсона ≤ ε, починаючи з 8 інтервалів із подвоєнням); його вартість у вузло-кроках враховує всі пробні сітки.",
  "experiments.note.t44.3":
    "Похибки обчислено відносно точного розв'язку нашої моделі, тому їх не можна порівнювати з відносною похибкою з дисертації (довідковий стовпець).",
  "experiments.note.t44.4":
    "Час обчислено за моделлю обсягу роботи (вузло-кроки × відкалібрована стала) у мілісекундах; «<1 мс» не характеризує швидкість. Вартість порівнюється у вузло-кроках.",
  "experiments.note.t46.1":
    "Формулу початкового профілю з дисертації не вдалося видобути, тому для всіх варіантів взято exp(−(x−0,5)²/(2·0,08²)), D = 0,01, T = 0,1, Δt = 0,01 і схему Кранка–Ніколсон.",
  "experiments.note.t46.2":
    "Макс. похибку обчислено відносно спектрального розв'язку (ряд за синусами) на сітці з 1001 точки (лінійна інтерполяція); похибку у вузлах показано окремо.",
  "experiments.note.t46.3":
    "Комірки діадичні: Δx від 1/12 ≈ 0,0833 до ≈ 0,0104 замість 0,1 і 0,01; кількість вузлів адаптивної сітки змінюється в часі (у таблиці — мін–макс).",
  "experiments.note.t46.4":
    "На такій малій задачі час адаптивного запуску визначає переважно перебудова сітки, тому η тут обчислено за вузло-кроками (W), а не за часом; час наведено лише за моделлю обсягу роботи.",
  "experiments.note.optics.1":
    "TMM для TE-поляризації при нормальному падінні; метод RCWA з 15 гармоніками, використаний у дисертації, для плоскошарової структури зводиться до TMM (параметр harmonics ігнорується).",
  "experiments.note.optics.2":
    "Структура з дисертації має слабкий контраст показників заломлення, тож адаптивна дискретизація там майже нічого не заощаджує; доданий нами брегівський резонатор має вузькі резонанси й демонструє очікуваний ефект.",
  "experiments.note.optics.3":
    "Рекомендації сформовано за задокументованими правилами, а не скопійовано з дисертації; розташування проміжного шару й товщини шарів можуть відрізнятися від прикладу в дисертації.",
  "experiments.note.optics.4":
    "«Середнє відхилення T» — Σ|T_інт − T_щільне| / ΣT_щільне на сітці з кроком 0,1 нм за тієї ж кількості точок, що й в адаптивній дискретизації; це не та сама метрика, що в дисертації.",
  "experiments.note.scaling.1":
    "Усі числа — результат дискретно-подієвого моделювання віртуального кластера (змодельовані секунди); жодне з них не виміряно під час реального паралельного запуску.",
  "experiments.note.scaling.2":
    "Режими «статичний», «динамічний» і «динамічний + ML» визначили ми (дисертація їх лише називає): розміри задач, закон вартості «гарячих зон» і параметри комунікацій — це припущення моделі.",
  "experiments.note.scaling.3":
    "Таблицю 4.5 дисертації наведено лише для довідки при p = 16; змодельовані значення можуть відрізнятися, а напрям різниці між режимами показано таким, яким він вийшов.",
  "experiments.note.scaling.4":
    "Реальні паралельні запуски платформи (на серверах Cloudflare і в пулі Web Worker у браузері) виконуються окремо, на сторінці «Нова задача»; тут p до 32 лише моделюється.",
} as const;

export const en: Record<keyof typeof uk, string> = {
  "experiments.title": "Experiments",
  "experiments.lead":
    "Reproduction of the chapter 4 experiments with live-computed numbers; a separate “reported in thesis” column is for reference only.",
  "experiments.lead2":
    "Each page shows the computed tables and charts and the honest differences from the thesis; results are cached on the server and can be recomputed.",
  "experiments.group.numerical": "Numerical experiments of chapter 4",
  "experiments.group.numericalLead":
    "Computed on the server (Cloudflare Worker) by the @ams/core solvers; the profiles for the figures are computed in your browser.",
  "experiments.group.ml": "ML/RL experiments",
  "experiments.group.mlLead":
    "Training runs on Cloudflare; these two experiments open on the ML/RL page.",
  "experiments.index.cached": "Cached · {date} · computed in {time}",
  "experiments.index.notComputed": "Not computed yet — computed when opened",
  "experiments.pageTitle": "Experiment {id}",
  "experiments.loading": "Loading the experiment",
  "experiments.loadError": "Could not get the experiment result.",
  "experiments.notFound.title": "Experiment not found",
  "experiments.notFound.heading": "There is no experiment “{id}”",
  "experiments.notFound.hint": "The available experiments are listed on the Experiments page.",
  "experiments.notFound.back": "Back to the experiments",

  "experiments.ref.t4.1": "§4.2 · table 4.1 · fig. 4.1",
  "experiments.ref.t4.2": "§4.2 · table 4.2 · fig. 4.2",
  "experiments.ref.t4.3": "§4.3 · table 4.3",
  "experiments.ref.t4.4": "§4.3 · table 4.4 · fig. 4.7",
  "experiments.ref.t4.6": "§4.5 · table 4.6 · figs 4.12, 4.13",
  "experiments.ref.optics": "§4.2 · figs 4.3, 4.4 · §4.5 · fig. 4.14 · table 4.7",
  "experiments.ref.scaling": "§4.4 · table 4.5 · figs 4.8–4.11",
  "experiments.ref.depth": "§4.1 · fig. 4.5",
  "experiments.ref.rl": "§4.3 · fig. 4.6",
  "experiments.problem.P1": "P1 · 1D diffusion",
  "experiments.problem.P2": "P2 · 1D adaptive mesh",
  "experiments.problem.P3": "P3 · 1D heat conduction",
  "experiments.problem.P4": "P4 · 2D wave",
  "experiments.problem.P5": "P5 · multilayer optics",
  "experiments.problem.P6": "P6 · parallel scenarios",
  "experiments.desc.t4.1":
    "Numerical solution of diffusion from a delta pulse against the analytic one at probe points (t = 0.05).",
  "experiments.desc.t4.2":
    "Adaptive mesh against the fine uniform reference (h = 0.01): point errors and cost in nodes and node-steps.",
  "experiments.desc.t4.3":
    "Heat conduction in a heterogeneous medium, k(x) profiles A–D: reference, coarse uniform and adaptive meshes.",
  "experiments.desc.t4.4":
    "Decay of a wave mode's amplitude in a rectangle: exact and numeric values, uniform and adaptive grids.",
  "experiments.desc.t4.6":
    "Diffusion on [0, 1]: uniform grids h = 0.01 and 0.05 against the adaptive one — nodes, node-steps and error.",
  "experiments.desc.optics":
    "Multilayer stack (TMM): T and R spectra, n(z) profile, |E(z, λ)| field map, adaptive spectral sampling, recommendations.",
  "experiments.desc.scaling":
    "Scaling on a virtual cluster: static, dynamic and dynamic + ML scheduling for p = 1…32.",
  "experiments.ml.badge": "ML/RL",
  "experiments.ml.depth.title": "Dependence on network depth",
  "experiments.ml.depth.desc":
    "Sweep of the MLP predictor depth 1–10: forecast error and training cost (fig. 4.5).",
  "experiments.ml.rl.title": "Mesh dynamics under RL control",
  "experiments.ml.rl.desc":
    "How the adaptive mesh evolves under the RL controller's policy compared with the heuristic (fig. 4.6).",
  "experiments.ml.footer": "Opens on the ML/RL page",

  "experiments.recompute": "Recompute",
  "experiments.recompute.running": "Recomputing…",
  "experiments.recompute.done": "Experiment recomputed",
  "experiments.recompute.failed": "Could not recompute the experiment",
  "experiments.repeat.label": "Repeats for the timing median",
  "experiments.repeat.option": "{n} ×",
  "experiments.rateLimited.title": "Too many recomputations",
  "experiments.rateLimited.toast":
    "Recomputing is limited to 12 per minute per client. Try again in a minute.",
  "experiments.rateLimited.inline":
    "Recomputing is temporarily limited (12 per minute). You can retry in {s} s — the stored result is shown.",
  "experiments.status.cached": "cached",
  "experiments.status.computed": "computed now",
  "experiments.status.cachedAt": "computed {date}",
  "experiments.status.compute": "Server compute time: {time}",
  "experiments.status.computeHint":
    "Round trip of the call that computed the experiment (dispatch overhead included); not the time of the individual runs in the tables.",

  "experiments.honesty.title": "Honest differences from the thesis",
  "experiments.honesty.lead":
    "What is computed differently here than in the dissertation, and why the numbers may not match.",
  "experiments.serverNotes": "Solver notes",
  "experiments.serverNotes.lead": "Verbatim from the server response (English):",
  "experiments.timingNote":
    "Times in this table are a work model, not clock readings: node-steps measured in the run × a calibrated per-kernel constant (a Worker's clock does not advance during computation). Speedups and efficiencies by time are therefore ratios of modelled work, not of seconds; values below 1 ms are shown as “<1 ms” and are not a speed claim. The cost measure is node-steps and the cost ratio (hardware-independent).",
  "experiments.timingNote.unlabelled":
    "Times are readings of the Worker clock on the server with no source label (computed by an older version): in production it does not advance during computation, so such times are not measured; values below 1 ms are shown as “<1 ms” and are not a speed claim. The cost measure is node-steps and the cost ratio (hardware-independent).",
  "experiments.browserNote":
    "Solution profiles are not part of the API response; they are computed in your browser (Web Worker) by the same @ams/core solvers.",
  "experiments.profilesError": "Could not compute the profiles in the browser.",
  "experiments.profilesLoading": "Computing profiles in the browser",
  "experiments.tableDownsampled":
    "The table is a down-sampled summary ({n} rows), not every plotted point.",
  "experiments.refHint": "reported in thesis: {v} (reference only)",
  "experiments.unit.ms": "ms",
  "experiments.unit.s": "s",
  "experiments.unit.simS": "s (simulated)",
  "experiments.view.label": "Chart zoom",
  "experiments.view.zoom": "Around x = 0",
  "experiments.view.full": "Whole domain",

  "experiments.axis.x": "x",
  "experiments.axis.u": "u(x, t)",
  "experiments.axis.uT": "u(x, T)",
  "experiments.axis.t": "Time t, s",
  "experiments.axis.lambda": "λ, nm",
  "experiments.axis.z": "Depth z, nm",
  "experiments.axis.n": "Refractive index n",
  "experiments.axis.p": "Number of processes p",
  "experiments.axis.nodes": "Nodes",
  "experiments.axis.nodeSteps": "Node-steps",
  "experiments.axis.maxError": "Max error",
  "experiments.axis.dx": "Δx",
  "experiments.axis.k": "k(x)",
  "experiments.axis.l2": "L2 error, %",
  "experiments.axis.amplitude": "Mode amplitude",
  "experiments.axis.relErrorPct": "Relative error, %",
  "experiments.axis.dlambda": "Δλ, nm",
  "experiments.axis.points": "Number of points",

  "experiments.legend.analytic": "Analytic, t = {t}",
  "experiments.legend.adaptiveNodes": "Adaptive nodes, t = {t}",
  "experiments.legend.analyticShort": "Analytic",
  "experiments.legend.numeric": "Numeric (adaptive)",
  "experiments.legend.adaptive": "Adaptive",
  "experiments.legend.uniform": "Uniform",
  "experiments.legend.uniformFine": "Uniform h = 0.01",
  "experiments.legend.uniformCoarse": "Uniform h = 0.05",
  "experiments.legend.exact": "Exact (spectral)",
  "experiments.legend.adaptiveNodesShort": "Adaptive nodes",
  "experiments.legend.reference": "Reference (fine mesh)",
  "experiments.legend.coarse": "Coarse uniform",
  "experiments.legend.adaptiveHeuristic": "Adaptive (heuristic Δx)",
  "experiments.legend.equalNodes": "Uniform, same node count",
  "experiments.legend.modelUniform": "Model (uniform)",
  "experiments.legend.modelAdaptive": "Model (adaptive)",
  "experiments.legend.thesisAnalytic": "Analytic — thesis (reference)",
  "experiments.legend.thesisModel": "Model — thesis (reference)",
  "experiments.legend.thesisError": "Error — thesis (reference)",
  "experiments.legend.thesisRef": "Thesis (reference only)",
  "experiments.legend.adaptiveSamples": "Adaptive sampling nodes",

  "experiments.col.timeServer": "Time (server)",
  "experiments.col.costRatio": "Node-step ratio",
  "experiments.col.speedupMeasured": "Speedup by time",
  "experiments.col.profile": "Profile k(x)",
  "experiments.col.dxRange": "Δx min…max",
  "experiments.col.layer": "Layer",
  "experiments.col.thicknessNm": "Thickness, nm",
  "experiments.col.maxE": "max |E|",
  "experiments.col.zAtMax": "z at max, nm",
  "experiments.col.stack": "Stack",

  "experiments.method.uniformFine": "Uniform h = 0.01",
  "experiments.method.uniformCoarse": "Uniform h = 0.05",
  "experiments.method.adaptive": "Adaptive",
  "experiments.method.uniform": "Uniform",
  "experiments.method.gridSelection": "Adaptive (grid selection)",
  "experiments.method.reference": "Reference (fine mesh)",
  "experiments.method.coarse": "Coarse uniform",
  "experiments.method.heuristic": "Adaptive (heuristic Δx)",
  "experiments.method.rl": "Adaptive (RL policy)",
  "experiments.method.equalNodes": "Uniform, same node count ({n})",

  "experiments.refKey.analytic": "analytic",
  "experiments.refKey.numeric": "numeric",
  "experiments.refKey.reference": "reference",
  "experiments.refKey.adaptive": "adaptive",
  "experiments.refKey.model": "model",
  "experiments.refKey.relativeErrorPercent": "error, %",
  "experiments.ref.show": "Show ({n})",
  "experiments.ref.hint":
    "This row's values as reported in the thesis — reference only: they are not computed by this system.",
  "experiments.refKey.Nx": "Nx",
  "experiments.refKey.dxMin": "Δx_min",
  "experiments.refKey.dxMax": "Δx_max",
  "experiments.refKey.Nt": "N_t",
  "experiments.refKey.timeS": "time, s (Python)",
  "experiments.refKey.l2Percent": "L2, %",
  "experiments.refKey.maxPercent": "max, %",
  "experiments.refKey.speedup": "speedup",
  "experiments.refKey.meanReward": "R",
  "experiments.refKey.nodes": "nodes",
  "experiments.refKey.maxError": "max error",
  "experiments.refKey.adaptiveMeanDeviationPercent": "adaptive dev., %",
  "experiments.refKey.uniformMeanDeviationPercent": "non-adaptive dev., %",
  "experiments.refKey.resourceSavings": "resource savings",
  "experiments.refKey.time": "T, s",
  "experiments.refKey.efficiency": "E_p",

  // t4.1
  "experiments.t41.peak": "Analytic u(0, 0.05)",
  "experiments.t41.peakHint": "computed for D = 0.01",
  "experiments.t41.errAdaptive": "Max relative error, adaptive",
  "experiments.t41.errHint": "at the probe points",
  "experiments.t41.errUniform": "Max relative error, uniform",
  "experiments.t41.l2Adaptive": "Relative L2 error, adaptive",
  "experiments.t41.l2Uniform": "Relative L2 error, uniform",
  "experiments.t41.nodes": "Nodes: uniform / adaptive (mean)",
  "experiments.t41.nodesHint": "h = 0.01 vs the adaptive mesh",
  "experiments.t41.profiles.title": "Profiles u(x, t): analytic and numeric solution",
  "experiments.t41.profiles.sub":
    "Fig. 4.1: lines — analytic solution, dots — adaptive mesh nodes at t = 0.01, 0.05, 0.1",
  "experiments.t41.error.title": "Error at the nodes",
  "experiments.t41.error.sub": "|u_num − u_analytic| / max u_analytic at t = 0.05",
  "experiments.t41.error.note":
    "Errors below 10⁻¹⁶ of the peak (machine precision) are not drawn: far from the peak the analytic value is < 10⁻⁵⁰ and an “error” there is just the tail of the analytic solution.",
  "experiments.t41.errAxis": "Error / max u",

  // t4.2
  "experiments.t42.nodesUniform": "Nodes, uniform (h = 0.01)",
  "experiments.t42.nodesAdaptive": "Nodes, adaptive (time mean)",
  "experiments.t42.saving": "Node saving",
  "experiments.t42.stepRatio": "Node-step ratio",
  "experiments.t42.stepRatioHint": "uniform / adaptive, hardware-independent",
  "experiments.t42.profiles.title": "Adaptive vs fine uniform mesh (t = 0.05)",
  "experiments.t42.profiles.sub": "Fig. 4.2: line — uniform mesh, dots — adaptive mesh nodes",
  "experiments.t42.nodes.title": "Number of nodes over time",
  "experiments.t42.nodes.sub": "The adaptive mesh refines near the peak and coarsens away from it",

  // t4.3
  "experiments.t43.adaptiveL2": "L2 error, adaptive (min–max)",
  "experiments.t43.rangeHint": "over profiles A–D",
  "experiments.t43.coarseL2": "L2 error, coarse uniform",
  "experiments.t43.equalL2": "L2 error, uniform with the same node count",
  "experiments.t43.equalHint": "extra baseline that the thesis does not have",
  "experiments.t43.nxMean": "Mean cell count, adaptive",
  "experiments.t43.nxHint": "reference has {n} cells",
  "experiments.t43.costRatio": "Node-step ratio, adaptive",
  "experiments.t43.costHint": "reference / adaptive",
  "experiments.t43.weights": "Reward weights",
  "experiments.t43.weightsHint": "R = −(α·L2 + β·cost)",
  "experiments.t43.tableNote":
    "Speedup by time is shown only when both times are ≥ 1 ms; “—” means a time too small for a meaningful ratio.",
  "experiments.t43.selectLabel": "Profile k(x):",
  "experiments.t43.field.title": "Solution u(x, T), profile {p}",
  "experiments.t43.field.sub": "Reference, coarse uniform and adaptive meshes",
  "experiments.t43.k.title": "Conductivity k(x), profile {p}",
  "experiments.t43.dx.title": "Cell size Δx(x) of the adaptive mesh, profile {p}",
  "experiments.t43.dx.sub": "Finer cells around k jumps and pulses",
  "experiments.t43.err.title": "L2 error by profile",
  "experiments.t43.err.sub": "Coarse, uniform with the same node count, and adaptive meshes",

  // t4.4
  "experiments.t44.errUniform": "Max relative error, uniform",
  "experiments.t44.errHint": "mode amplitude, t = 0.1…0.5",
  "experiments.t44.errAdaptive": "Max relative error, adaptive",
  "experiments.t44.grid": "Selected grid (intervals)",
  "experiments.t44.gridHint": "self-convergence, ε = {eps}",
  "experiments.t44.stepRatio": "Node-step ratio",
  "experiments.t44.stepRatioHint": "uniform / adaptive (including all trial grids)",
  "experiments.t44.ampRange": "Analytic amplitude",
  "experiments.t44.ampHint": "from the first to the last time",
  "experiments.t44.amp.title": "Mode amplitude: exact and numeric",
  "experiments.t44.amp.sub": "Fig. 4.7A; grey dashes — thesis values (reference only)",
  "experiments.t44.err.title": "Relative error of the amplitude",
  "experiments.t44.err.sub": "Fig. 4.7B",
  "experiments.t44.refNote":
    "Grey markers are values reported in the thesis, shown only to compare the curve shape; they are not used in any computation.",

  // t4.6
  "experiments.t46.nodes": "Nodes, adaptive",
  "experiments.t46.nodesHint": "uniform h = 0.01: {fine} nodes",
  "experiments.t46.errVsFine": "Adaptive error / uniform h = 0.01",
  "experiments.t46.errHint": "max error against the spectral solution",
  "experiments.t46.errVsCoarse": "Adaptive error / uniform h = 0.05",
  "experiments.t46.etaFine": "η vs h = 0.01 (by node-steps)",
  "experiments.t46.etaHint": "η = (E_base / E_adaptive) · (W_base / W_adaptive), W = node-steps",
  "experiments.t46.etaCoarse": "η vs h = 0.05 (by node-steps)",
  "experiments.t46.profiles.title": "Profile u(x, T): three mesh variants",
  "experiments.t46.profiles.sub": "Fig. 4.12: exact, uniform and adaptive nodes at time T",
  "experiments.t46.spacing.title": "Cell size of the adaptive mesh",
  "experiments.t46.spacing.sub": "Fig. 4.13: Δx(x) against the uniform grid steps",
  "experiments.t46.work.title": "Error against cost",
  "experiments.t46.work.sub": "Max error and node-steps of each variant",

  // optics
  "experiments.optics.samples": "Spectrum points: uniform / adaptive",
  "experiments.optics.samplesHint": "the thesis' default stack",
  "experiments.optics.meanT": "Mean transmission T",
  "experiments.optics.rangeT": "T: min–max",
  "experiments.optics.rangeHint": "maximum at λ = {l} nm",
  "experiments.optics.energy": "Max |1 − R − T|",
  "experiments.optics.energyHint": "energy conservation (no absorption)",
  "experiments.optics.strongest": "Strongest field",
  "experiments.optics.strongestValue": "layer {layer} · {l} nm",
  "experiments.optics.strongestHint": "n = {n}; {ref}",
  "experiments.optics.thesisLayer": "layer n = 2.0, 50 nm thick",
  "experiments.optics.stack.thesis": "Thesis stack",
  "experiments.optics.stack.bragg": "Bragg cavity",
  "experiments.optics.spectrumNote":
    "Nine wavelengths of the dense scan are shown; A = 1 − R − T (0 up to rounding).",
  "experiments.optics.samplingNote":
    "Thesis stack: 1.5/100 → 2.0/50 → 1.7/200 (n/nm). Bragg cavity (our addition): (HL)⁴ 2L (LH)⁴, n_H = 2.3, n_L = 1.38, κ_H = 0.002. The peak-position tolerance and the “mean T deviation” metric are described in the notes below; the saving is the ratio of the point counts.",
  "experiments.optics.spectrum.title": "Spectra T(λ) and R(λ)",
  "experiments.optics.spectrum.sub": "Fig. 4.4B; dots — adaptive sampling nodes on the T curve",
  "experiments.optics.index.title": "Refractive index profile n(z)",
  "experiments.optics.index.sub": "Fig. 4.4A: layers from the incident side",
  "experiments.optics.field.title": "Field distribution |E(z, λ)| in the stack",
  "experiments.optics.field.sub": "Fig. 4.3; dashed lines — layer interfaces",
  "experiments.optics.field.note":
    "Computed in your browser; the map shows every {stride}th of {samples} samples. The table lists the maximum over depth for wavelengths at 50 nm steps.",
  "experiments.optics.spacing.title": "Adaptive sampling step over wavelength",
  "experiments.optics.spacing.sub":
    "Fig. 4.14: distance between neighbouring adaptive samples and the uniform grid step",
  "experiments.optics.budget.title": "Points for a given peak-position accuracy",
  "experiments.optics.budget.sub": "Uniform and adaptive sampling for the two stacks",
  "experiments.optics.rec.title": "Optimisation recommendations (rule-based)",
  "experiments.optics.rec.sub": "Produced by documented rules from the computed spectrum",
  "experiments.optics.rec.none": "No recommendations.",
  "experiments.optics.rec.layers": "Layer thicknesses",
  "experiments.optics.rec.layer": "Layer {n}",
  "experiments.optics.rec.quarter": "now {now} nm → ≈ {to} nm (deviation {dev} %, λ = {l} nm)",
  "experiments.optics.rec.range": "now {now} nm → {lo}–{hi} nm",
  "experiments.optics.rec.intermediate": "Intermediate layer",
  "experiments.optics.rec.between": "Between layers {a} and {b}",
  "experiments.optics.rec.intermediateValues": "n ≈ {n}, d ≈ {d} nm; interface reflectance {r}",
  "experiments.optics.rec.broadband": "Broadband optimisation",
  "experiments.optics.rec.broadbandValues":
    "range {lo}–{hi} nm; mean T = {mean}, T ripple = {ripple}",
  "experiments.optics.rec.note":
    "Rules: deviation from the quarter-wave condition > 10 %, thin highest-index layer, interface reflectance > 0.5 %. This is not a copy of the thesis example.",

  // scaling
  "experiments.scaling.selectLabel": "Scenario:",
  "experiments.scaling.scn.hotspots": "Complex domain with hot spots (h₀ → 0.01·h₀)",
  "experiments.scaling.scn.multilayer": "Multilayer system, 100 layers, contrast up to 10⁶",
  "experiments.scaling.scn.multiphysics": "Multiphysics (thermal → mechanical → EM), heavy kernels",
  "experiments.scaling.t1": "T(1), sequential time",
  "experiments.scaling.t1Hint": "simulated seconds",
  "experiments.scaling.statSpeedup": "Speedup at p = {p}",
  "experiments.scaling.statEfficiency": "Efficiency at p = {p}",
  "experiments.scaling.statBalance": "Load balance at p = {p}",
  "experiments.scaling.statComm": "Communication imbalance at p = {p}",
  "experiments.scaling.commHint": "lower is better; {modes}",
  "experiments.scaling.speedup": "Speedup S(p)",
  "experiments.scaling.efficiency": "Efficiency E(p) = S(p)/p",
  "experiments.scaling.time": "Time to solution T(p), simulated s",
  "experiments.scaling.balance": "Load balance",
  "experiments.scaling.comm": "Communication imbalance (lower is better)",
  "experiments.scaling.ideal": "Ideal",
  "experiments.scaling.refNote":
    "Hollow diamonds — thesis values at p = {p} (reference only); all solid lines are simulated.",
  "experiments.scaling.simNote": "Every value is a result of the virtual-cluster simulation.",
  "experiments.scaling.tableNote":
    "Time is in simulated seconds (discrete-event simulation), not a measurement of a real cluster.",
  "experiments.mode.static": "Static",
  "experiments.mode.dynamic": "Dynamic",
  "experiments.mode.dynamicMl": "Dynamic + ML",

  // honest differences
  "experiments.note.t41.1":
    "The thesis' table 4.1 values are inconsistent with its own D = 0.01: the analytic u(0, 0.05) here is {peak}. Thesis values appear only in the reference column.",
  "experiments.note.t41.2":
    "Far from the peak (|x| ≥ 0.5) the analytic solution is below 10⁻⁵⁰, so the relative error there uses a scaled-absolute fallback (flagged in the Fallback column).",
  "experiments.note.t41.3":
    "A delta function cannot be put on a mesh: both solutions start from the analytic Gaussian at t₀ = 10⁻³ (cell-averaged); the uniform variant is an explicit scheme with h = 0.01, Δt = 0.001.",
  "experiments.note.t41.4":
    "The adaptive mesh consists of dyadic cells (halving, 2:1 grading) with Δx from 0.08 down to 0.01; the indicator is the normalised gradient and its jump (η_th = 0.05, η_low = 0.01).",
  "experiments.note.t42.1":
    "The reference is our own fine uniform mesh (h = 0.01, Δt = 0.001), not a computation from the thesis; at |x| ≥ 0.5 the values are ≈ 0, so the relative error there is the fallback formula.",
  "experiments.note.t42.2":
    "The thesis column has the same mismatch with D = 0.01 as in table 4.1: its values are a reference only.",
  "experiments.note.t42.3":
    "Node and node-step savings are computed and independent of the hardware; the mesh is dyadic (cells split in halves), so the reachable Δx are powers of two of the base cell.",
  "experiments.note.t42.4":
    "Times are a work model (measured node-steps × a calibrated per-kernel constant) in JavaScript milliseconds, not the thesis' Python seconds; on a problem this small they are ≈ 0–1 ms and not a speed claim.",
  "experiments.note.t43.1":
    "All variants share one implicit time grid (Crank–Nicolson with a Rannacher start, N_t = 1000), so the differences are purely spatial; the thesis used an explicit CFL-limited scheme (N_t = 280…18000), so N_t and times are not comparable with it.",
  "experiments.note.t43.2":
    "The Δx controller is a deterministic heuristic (gradient, gradient-jump and flux-jump indicators; η_th = 0.05, η_low = 0.01), not the PPO policy; the “reward” is the episode value R = −(α·L2 + β·cost) with α = 1, β = 0.1, not an RL training statistic.",
  "experiments.note.t43.3":
    "The scale k₀, the initial condition (three Gaussian pulses) and profile D (random, fixed seed) are our choices; the adaptive Δx lies in [L/2048, L/256]. The “uniform with the same node count” row is our addition.",
  "experiments.note.t43.4":
    "Times are a work model, not clock readings (a Worker's clock does not advance during computation): speedup by time is a ratio of modelled work, not of seconds, and is shown only when both times are ≥ 1 ms. The cost measure is the node-step ratio.",
  "experiments.note.t44.1":
    "The modal amplitude of the initial mode sin(πx)sin(πy) is shown against the exact damped solution (c = 0.5, γ = 0.5): it decays monotonically from {a0} (t = {t0}) to {a1} (t = {t1}). The thesis curve does not follow from u_tt + γu_t = c²Δu for an eigenmode.",
  "experiments.note.t44.2":
    "The adaptive variant is grid selection by self-convergence (Richardson estimate ≤ ε, starting from 8 intervals and doubling); its node-step cost includes every trial grid.",
  "experiments.note.t44.3":
    "Errors are measured against the exact solution of our model, so they are not comparable with the thesis' relative error (reference column).",
  "experiments.note.t44.4":
    "Times are a work model (node-steps × a calibrated constant), in milliseconds; “<1 ms” is not a speed claim. Cost is compared in node-steps.",
  "experiments.note.t46.1":
    "The thesis' initial profile formula could not be extracted: we use exp(−(x−0.5)²/(2·0.08²)), D = 0.01, T = 0.1, Δt = 0.01 and Crank–Nicolson for all variants.",
  "experiments.note.t46.2":
    "Max error is measured against the spectral (sine-series) solution on a 1001-point grid (linear interpolation); the nodal error is shown separately.",
  "experiments.note.t46.3":
    "Cells are dyadic: Δx from 1/12 ≈ 0.0833 down to ≈ 0.0104 instead of 0.1 and 0.01; the adaptive node count changes over time (min–max in the table).",
  "experiments.note.t46.4":
    "On a problem this small the adaptive run's time is dominated by re-meshing, so η here is computed from node-steps (W) instead of time; time is shown only as the work model.",
  "experiments.note.optics.1":
    "TMM for TE polarisation at normal incidence; the thesis' RCWA with 15 harmonics reduces to TMM for a planar stack (the harmonics parameter is ignored).",
  "experiments.note.optics.2":
    "The thesis stack has weak index contrast, so adaptive sampling saves little there; the Bragg cavity we added has narrow resonances and shows the intended effect.",
  "experiments.note.optics.3":
    "Recommendations are produced by documented rules and are not copied from the thesis; the position of the intermediate layer and the thicknesses may differ from the dissertation's example.",
  "experiments.note.optics.4":
    "“Mean T deviation” is Σ|T_interp − T_dense| / ΣT_dense on a 0.1 nm grid at the adaptive point budget; it is not the same metric as in the thesis.",
  "experiments.note.scaling.1":
    "Every number is the result of a discrete-event simulation of a virtual cluster (simulated seconds); none is a measurement of a real parallel run.",
  "experiments.note.scaling.2":
    "The static / dynamic / dynamic + ML modes are defined by us (the thesis only names them): task sizes, the hot-spot cost law and the communication parameters are modelling choices.",
  "experiments.note.scaling.3":
    "The thesis' table 4.5 is printed only as a reference for p = 16; the simulated values can differ, and the direction of the differences between modes is shown as it is.",
  "experiments.note.scaling.4":
    "Real parallel runs of the platform (Cloudflare edge, browser pool) are separate, on the New task page; here p up to 32 is only simulated.",
};
