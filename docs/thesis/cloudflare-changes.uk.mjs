// Builds docs/thesis/cloudflare-changes.uk.docx: a short Ukrainian note on how the program layout
// of the thesis (§3.5, appendix A) changed for the Cloudflare implementation. Formatting follows the
// original thesis file: A4, margins 2 / 1.5 / 2 / 2.5 cm, Times New Roman 14 pt, 1.5 line spacing,
// first-line indent 1 cm, justified text, right-aligned table captions, page number top right.
//
// Not part of the workspace build. Rebuild in a scratch folder (in a sandbox):
//   npm install docx@9 && cp <repo>/docs/thesis/cloudflare-changes.uk.mjs . &&
//   node cloudflare-changes.uk.mjs cloudflare-changes.uk.docx
import { writeFileSync } from "node:fs";
import {
  AlignmentType,
  BorderStyle,
  Document,
  Header,
  LevelFormat,
  Packer,
  PageNumber,
  Paragraph,
  Table,
  TableCell,
  TableRow,
  TabStopType,
  TextRun,
  VerticalAlign,
  WidthType,
} from "docx";

const FONT = "Times New Roman";
const SIZE = 28; // 14 pt
const LINE = 360; // 1.5 lines
const INDENT = 567; // 1 cm, as in the thesis body text
const TEXT_WIDTH = 11906 - 1418 - 851; // 9637 DXA

const run = (text, opts = {}) => new TextRun({ text, font: FONT, size: SIZE, ...opts });

// "L" with an italic letter and a subscript layer name, as in the thesis (L_UI, L_Core, ...).
const layer = (name) => [run("L", { italics: true }), run(name, { subScript: true })];

const body = (children, opts = {}) =>
  new Paragraph({
    children: typeof children === "string" ? [run(children)] : children,
    alignment: AlignmentType.JUSTIFIED,
    spacing: { line: LINE, after: 0, before: 0 },
    indent: { firstLine: INDENT },
    ...opts,
  });

const bullet = (children) =>
  new Paragraph({
    children: typeof children === "string" ? [run(children)] : children,
    numbering: { reference: "dash", level: 0 },
    alignment: AlignmentType.JUSTIFIED,
    spacing: { line: LINE, after: 0, before: 0 },
  });

const border = { style: BorderStyle.SINGLE, size: 4, color: "000000" };
const borders = { top: border, bottom: border, left: border, right: border };
const COLS = [1300, 3400, 4937]; // sums to TEXT_WIDTH

// Cells as in the thesis tables: centred text, 1.5 line spacing.
const cell = (children, width) =>
  new TableCell({
    width: { size: width, type: WidthType.DXA },
    borders,
    verticalAlign: VerticalAlign.CENTER,
    margins: { top: 0, bottom: 0, left: 80, right: 80 },
    children: [
      new Paragraph({
        children: typeof children === "string" ? [run(children)] : children,
        alignment: AlignmentType.CENTER,
        spacing: { line: LINE, after: 0, before: 0 },
      }),
    ],
  });

const header = new TableRow({
  tableHeader: true,
  children: [
    cell("Рівень", COLS[0]),
    cell("У дисертації (Python)", COLS[1]),
    cell("На Cloudflare (TypeScript)", COLS[2]),
  ],
});

const rows = [
  [
    "UI",
    "Streamlit, Matplotlib (ui/dashboard.py, ui/visualization.py)",
    "односторінковий застосунок React + ECharts (apps/web/src), українською та англійською",
  ],
  [
    "Core",
    "main.py, модулі core/",
    "Cloudflare Worker з HTTP API (apps/web/worker); перебіг кожного запуску веде Durable Object RunCoordinator",
  ],
  [
    "AI",
    "PyTorch (models/ml_model.py, models/rl_agent.py)",
    "власні MLP та PPO на TypeScript (packages/core/src/ml); навчання в Cloudflare Workflows, ваги в R2, реєстр моделей у D1",
  ],
  [
    "Compute",
    "NumPy, SciPy, mpi4py, OpenMP, CUDA (compute/)",
    "чисельні модулі packages/core/src/solvers; паралельні виклики Worker (до 4 одночасно) і пул Web Workers у браузері; GPU не використовується",
  ],
  [
    "Storage",
    "SQLite (knowledge_base.py), datasets/",
    "D1 (база знань, запуски, реєстр моделей) і R2 (ваги моделей, кеш експериментів)",
  ],
].map(
  ([name, old, now]) =>
    new TableRow({
      cantSplit: true,
      children: [cell(layer(name), COLS[0]), cell(old, COLS[1]), cell(now, COLS[2])],
    }),
);

const table = new Table({
  width: { size: TEXT_WIDTH, type: WidthType.DXA },
  columnWidths: COLS,
  rows: [header, ...rows],
});

// Project tree in the style of appendix A: single spacing, a tab stop for the comments.
const TREE_TAB = 4300;
const tree = [
  ["AdaptiveModelingSystem/", ""],
  ["├── apps/web/", ""],
  ["│   ├── src/", "інтерфейс користувача"],
  ["│   ├── worker/", "API, RunCoordinator, виконання, навчання"],
  ["│   ├── migrations/", "схема бази D1"],
  ["│   └── cloudflare.config.ts", "конфігурація Cloudflare"],
  ["├── packages/core/", "спільне ядро"],
  ["│   ├── src/intelligence/", "analyzer, complexity, decision, monitor"],
  ["│   ├── src/scheduler/", "scheduler, resource-manager"],
  ["│   ├── src/solvers/", "чисельні методи"],
  ["│   ├── src/ml/", "MLP, PPO, політика Δx"],
  ["│   ├── src/kb/", "база знань"],
  ["│   ├── src/cluster/", "віртуальний кластер"],
  ["│   └── cli/", "командний рядок ams"],
  ["├── tests/, e2e/", "інтеграційні та браузерні тести"],
  ["└── docs/", "специфікація, план, відхилення"],
].map(
  ([path, note]) =>
    new Paragraph({
      children: note ? [run(path), run(`\t${note}`)] : [run(path)],
      tabStops: [{ type: TabStopType.LEFT, position: TREE_TAB }],
      spacing: { line: 240, after: 0, before: 0 },
      keepNext: true, // the tree and its caption stay on one page
      keepLines: true,
    }),
);

const doc = new Document({
  creator: "AMS",
  title: "Зміни програмної реалізації системи при перенесенні на платформу Cloudflare",
  styles: {
    default: {
      document: { run: { font: FONT, size: SIZE }, paragraph: { spacing: { line: LINE, after: 0 } } },
      heading1: {
        run: { font: FONT, size: SIZE, bold: false, color: "000000" },
        paragraph: { spacing: { before: 0, after: 240, line: LINE }, alignment: AlignmentType.CENTER, keepNext: true },
      },
      heading2: {
        run: { font: FONT, size: SIZE, bold: false, color: "000000" },
        paragraph: { spacing: { before: 240, after: 0, line: LINE }, keepNext: true },
      },
    },
    paragraphStyles: [
      {
        id: "Heading1",
        name: "Heading 1",
        basedOn: "Normal",
        next: "Normal",
        quickFormat: true,
        run: { font: FONT, size: SIZE, bold: false, color: "000000" },
        paragraph: {
          spacing: { before: 0, after: 240, line: LINE },
          alignment: AlignmentType.CENTER,
          keepNext: true,
          keepLines: true,
          outlineLevel: 0,
        },
      },
      {
        id: "Heading2",
        name: "Heading 2",
        basedOn: "Normal",
        next: "Normal",
        quickFormat: true,
        run: { font: FONT, size: SIZE, bold: false, color: "000000" },
        paragraph: { spacing: { before: 360, after: 360, line: LINE }, keepNext: true, keepLines: true, outlineLevel: 1 },
      },
    ],
  },
  numbering: {
    config: [
      {
        reference: "dash",
        levels: [
          {
            level: 0,
            format: LevelFormat.BULLET,
            text: "•",
            alignment: AlignmentType.LEFT,
            style: { paragraph: { indent: { left: 360, hanging: 360 } }, run: { font: FONT } },
          },
        ],
      },
    ],
  },
  sections: [
    {
      properties: {
        page: {
          size: { width: 11906, height: 16838 },
          margin: { top: 1134, right: 851, bottom: 1134, left: 1418, header: 709, footer: 709 },
        },
      },
      headers: {
        default: new Header({
          children: [
            new Paragraph({
              alignment: AlignmentType.RIGHT,
              children: [new TextRun({ children: [PageNumber.CURRENT], font: FONT, size: SIZE })],
            }),
          ],
        }),
      },
      children: [
        new Paragraph({
          heading: "Heading1",
          children: [run("ЗМІНИ ПРОГРАМНОЇ РЕАЛІЗАЦІЇ СИСТЕМИ ПРИ ПЕРЕНЕСЕННІ НА ПЛАТФОРМУ CLOUDFLARE", { bold: true })],
        }),
        body(
          "У підрозділі 3.5 та додатку А програмну систему описано як застосунок мовою Python із бібліотеками NumPy, SciPy, PyTorch, mpi4py, OpenMP, CUDA, Matplotlib, Streamlit і базою SQLite. Робочу версію системи (https://ams.sands.red) реалізовано мовою TypeScript на платформі Cloudflare. Багатошарову архітектуру та модулі Problem Analyzer, Complexity Estimator, ML Predictor, Decision Engine, Scheduler, Execution Engine, Resource Manager, Result Aggregator, System Monitor і Knowledge Base збережено; змінено засоби реалізації кожного рівня (табл. 1) і структуру програмного проекту (рис. 1).",
        ),
        new Paragraph({
          children: [run("Таблиця 1 – Засоби реалізації рівнів архітектури")],
          alignment: AlignmentType.RIGHT,
          spacing: { before: 360, after: 0, line: LINE },
          keepNext: true,
        }),
        table,
        body(
          "Структура програмного проекту, що замінює структуру з додатка А, наведена на рис. 1. Модулі в каталогах intelligence/, scheduler/, ml/ і kb/ відповідають файлам core/ та models/ вихідної структури, а compute/ замінено каталогом solvers/ і виконавчими модулями Worker.",
          { spacing: { before: 360, after: 0, line: LINE } },
        ),
        new Paragraph({ children: [], spacing: { line: LINE, after: 0 }, keepNext: true }),
        ...tree,
        new Paragraph({
          children: [run("Рис. 1 – Структура програмного проекту на платформі Cloudflare")],
          alignment: AlignmentType.CENTER,
          spacing: { before: 120, after: 0, line: LINE },
        }),
        new Paragraph({ heading: "Heading2", children: [run("Основні зміни та їх причини")] }),
        bullet(
          "уся система, разом із навчанням моделей ML та RL, написана мовою TypeScript: одне чисельне ядро packages/core виконується у Worker, у браузерному Web Worker і в Node.js, тому інтерфейс, API і тести використовують той самий код. Відмова від Python зумовлена рішенням розмістити всю систему на Cloudflare;",
        ),
        bullet(
          "замість PyTorch використано власні реалізації MLP (оптимізатор Adam) і PPO: моделі невеликі, тож навчання на CPU в Cloudflare Workflows достатньо. Навчену політику Δx активують лише тоді, коли на відкладених задачах вона перевершує евристичний контролер;",
        ),
        bullet(
          "замість MPI-кластера підзадачі виконуються незалежними викликами Worker без обміну граничними шарами: граничні дані підобласті беруться з еталонного розв’язку задачі. Масштабування на кластері відтворює модель віртуального кластера, її результати позначено як змодельовані;",
        ),
        bullet(
          "годинник Worker не рухається під час обчислень, тому час підзадачі вимірює координатор навколо виклику (разом із накладними витратами), а в таблицях експериментів час розраховано за моделлю роботи; кожне значення часу має позначку джерела;",
        ),
        bullet(
          "для публічного доступу додано бюджет обчислювальної роботи на підзадачу та ітерацію, обмеження частоти запитів і кількості одночасних запусків;",
        ),
        bullet(
          "методи FVM, BEM і RCWA залишено в каталозі як невиконувані (для плоских шаруватих структур RCWA зводиться до TMM); Decision Engine обирає серед FDM, AdaptiveFDM, FEM, AdaptiveFEM, FDTD і TMM.",
        ),
        body("Повний перелік відхилень від дисертації з обґрунтуванням наведено у файлі docs/DEVIATIONS.md репозиторію."),
      ],
    },
  ],
});

Packer.toBuffer(doc).then((buf) => {
  writeFileSync(process.argv[2] || "cloudflare-changes.uk.docx", buf);
  console.log("written", buf.length);
});
