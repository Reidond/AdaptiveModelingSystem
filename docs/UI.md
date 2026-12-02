# UI (M4)

React 19 SPA in `apps/web/src`, served by the same Worker as the API. All data is live: nothing on screen is copied
from the thesis except inside labelled "reported in thesis" reference columns.

## Stack

| Concern | Choice |
|---|---|
| Interactive primitives | **UI SDK** (`@ui-sdk/react` + `@ui-sdk/core`, `0.1.0-beta.23`, Apache-2.0, headless): Tabs (with sliding indicator), Select, Number Input, Slider, Segmented Control, Switch, Field, Dialog, Toast, Tooltip, Pagination, Collapsible, Meter, Progress. Every part is styled by us (`src/ui/*`) through its `data-*` state attributes; the SDK's behaviour CSS lives in the `ui-sdk` cascade layer declared first in `styles.css`. |
| Styling | Tailwind v4 + CSS design tokens (`styles.css`: surfaces, ink, series palette, tier colours, shadows; light/dark) |
| Charts | **ECharts**, tree-shaken (`charts/echarts-setup.ts`: line/bar/scatter/heatmap, grid/tooltip/legend/markLine/visualMap, SVG + canvas renderers) and **lazy**: it is a separate chunk loaded when the first chart mounts. Options are built from CSS tokens (`charts/theme.ts`), so charts follow light/dark; reduced motion turns chart animation off. |
| Data | TanStack Query + the typed `api` client (`lib/api.ts`, wire types in `shared/api.ts`); live runs over the run's WebSocket (`runtime/run-client.ts`) |
| i18n | typed dictionary split per feature (`i18n/dicts/*.ts`, merged by `i18n/dict.ts`); Ukrainian default; numbers/dates through `useI18n().fmt` (uk-UA / en-US) |

## Screens

| Route | Screen |
|---|---|
| `/` | **Dashboard** (thesis Д1): task / strategy / results cards, error-vs-iteration chart with the tolerance line, run picker + recent runs; empty state and a one-click demo run of the thesis fixture (`GET /api/meta/fixtures`) |
| `/new` | **New task**: problem picker, parameter form *generated from the problem's JSON Schema*, priorities α/β/γ, tolerance ε (log slider), time budget, execution mode (edge / browser) and solvers; live preview from `/api/analyze` + `/api/decide` — X, C(X) gauge with C₁/C₂, tier, S* and an expandable table of candidates with scores and rejection reasons; server validation messages next to their fields |
| `/runs/:id` | **Run page**: cards, iteration timeline, decomposition heatmap (Д2), error & time (Д3), utilization (Д4), forecast-vs-observed on a log scale, adaptation history (Д5), event log, result visualisations, cancel |
| `/experiments`, `/experiments/:id` | Experiments (index + one page per thesis experiment) |
| `/knowledge-base`, `/knowledge-base/:id` | Knowledge base (browse, search, record, find similar) |
| `/ml-rl` | Model registry, training curves, depth sweep, RL dynamics, heuristic-vs-RL, admin retrain |
| `/about` | Thesis summary, architecture diagram, Cloudflare mapping |

Every chart sits in a `ChartCard`: plot (`role="img"`, named) + a "Show data table" disclosure with the same data, so
the numbers are reachable without a pointer or a screen. Heatmaps with thousands of cells show a summary table and say so.

## How a live run reaches the screen

`useRunLive(id)` loads the run + iteration rows over HTTP, then (for non-terminal runs only) opens the run's WebSocket
(`replay from seq 0`, so history and live events are one code path): `iteration.end` upserts the row into the query cache,
other events refresh the run detail, toasts fire for events that happen while the page is open (`E → S′`, `E → U′`,
resume, done/failed/cancelled). A slow HTTP poll is the fallback. For `execution: "browser"` the tab that created the run
(navigation state `{ execute: true }`) also drives the Web Worker pool (`RunClient.watch({ execute })`); other viewers
only watch, and the coordinator falls back to the edge when nobody answers.

Decomposition: `IterationRow.decomposition` (added in M4; subdomain ids, bounds, local complexity ℓ, h, method, nodes,
cost) is stored with every iteration row, which is what the Д2 heatmap shows for the selected iteration.

Result visualisations: the aggregated result of a run keeps scalars only, so `/runs/:id → Result` re-solves the run's
spec in a Web Worker (`runtime/viz.worker.ts`, the same `@ams/core` solvers) for profiles vs analytic/reference, P4
amplitude + field, P5 T/R/A spectra, n(z) and the |E(z,λ)| map — and says so on the page.

## Honesty and accessibility rules

* Simulated numbers (demo solver, virtual cluster) carry a `simulated` badge; GPU is `n/a`, never a number.
* **Status vs outcome.** The lifecycle status (`succeeded`, `failed`, …) stays what the API says, but a run that
  finished without meeting its criteria (`outcome` ≠ `converged`, e.g. the iteration limit) is shown as "Finished · ε not
  reached" in the warning tone, never as a green "Success" (`StatusBadge`: run header, Д1 card, recent runs).
* **Thesis reference cells** (“reported in thesis”) are compact: one or two values read inline, a longer record is behind a
  small button that opens it in a dialog, so the cell never sizes the table row.
* **Clocks are labelled by their source** (`features/run/clock.ts`). Browser-pool timings are real `performance.now()`
  readings and are shown as durations. A Cloudflare Worker's clock does not advance during computation (production
  edge timings are always ≈ 0), so the time of an edge run is *not measurable*: the Д1 card says so and shows the work
  (Σ mesh nodes), the Д3 chart plots the work per iteration instead of time (and its table has no time columns), the
  event log omits subtask durations, and KB/experiment times below the clock resolution (0.01 ms) read "n/a" / "<1 ms"
  with a note. Work units (node-steps, cost ratio) are the primary measure on the experiment pages. No chart has an
  edge wall time on its y-axis.
* Errors and predictor ratios (×10²…×10¹²) are plotted on log axes and the chart says "log scale".
* axe (WCAG 2 A/AA, 2.1 AA) has no serious/critical violations on any page in both themes and both languages; keyboard
  accessible (skip link, focus moves to the page on route change, scrollable regions are focusable); responsive down to
  375 px without horizontal page scroll; `prefers-reduced-motion` removes motion.

## Polish pass (`/better-ui`, `/emil-design-eng`)

Depth from layered transparent shadows instead of borders on cards, buttons and toggles (`--shadow-card`, hover
variant); borders kept for form inputs, dividers and tables. Concentric radii where surfaces nest closely (select list
12 px → items 8 px; segmented control 10 px → indicator 7 px with 3 px padding). Press feedback `scale(0.96)` on buttons,
segments and language toggle; transitions name their properties (no `transition: all`), custom ease-out curves
(`cubic-bezier(0.23, 1, 0.32, 1)`), popovers scale from their trigger (`--transform-origin`), tooltips skip their
animation after the first one; modals stay centred. The theme icon cross-fades (opacity, scale 0.25 → 1, blur 4 px → 0)
and transitions are suppressed during a theme flip so it snaps instead of smearing. Route changes fade in; the first
render does not animate. Tabs have a sliding underline (the SDK's `--active-tab-*` variables). Hit areas ≥ 32–36 px
(the info "?" has an enlarged target). Tabular figures everywhere numbers line up.

## Tests

Black-box only. `e2e/runs.spec.ts` (journeys: dashboard, demo run, new-task preview and candidates, start in edge and in
browser mode, live iterations, charts and their data tables, result visualisations, cancel, language/theme, 375 px,
axe) plus the specs of the other pages; `e2e/screens.spec.ts` writes the page screenshots used in the PR (never
committed).
