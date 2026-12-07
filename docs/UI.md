# UI (M4)

React 19 SPA in `apps/web/src`, served by the same Worker as the API. All data is live: nothing on screen is copied
from the thesis except inside labelled "reported in thesis" reference columns.

## Stack

| Concern | Choice |
|---|---|
| Interactive primitives | **UI SDK** (`@ui-sdk/react` + `@ui-sdk/core`, `0.1.0-beta.23`, Apache-2.0, headless): Tabs (with sliding indicator), Select, Number Input, Slider, Segmented Control, Switch, Field, Dialog, Toast, Tooltip, Pagination, Collapsible, Meter, Progress. Every part is styled by us (`src/ui/*`) through its `data-*` state attributes; the SDK's behaviour CSS lives in the `ui-sdk` cascade layer declared first in `styles.css`. |
| Styling | Tailwind v4 + CSS design tokens (`styles.css`: surfaces, ink, series palette, tier colours, shadows; light/dark) |
| Charts | **ECharts**, tree-shaken (`charts/echarts-setup.ts`: line/bar/scatter/heatmap, grid/tooltip/legend/markLine/visualMap, SVG + canvas renderers) and **lazy**: it is a separate chunk (≈ 220 kB gzipped) loaded when the first chart mounts — and, for the below-the-fold chart of the dashboard, only when it nears the viewport (`EChart` `defer`). Options are built from CSS tokens (`charts/theme.ts`), so charts follow light/dark; reduced motion turns chart animation off. |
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

## How a new knowledge base record reaches the screen

A run writes its record `kb-<runId>` just before it turns terminal, so two things keep `/knowledge-base` current:

* **Anywhere a run finishes** (`lib/kb-sync.ts`, one subscriber on the query cache): when a cached run — the run page,
  the dashboard's list, the socket's refetches — goes from unfinished to terminal, the KB lists and the live probe are
  invalidated (records are immutable and keep `staleTime: Infinity`). An open KB page refetches at once; a closed one
  refetches when it is opened instead of showing a 15 s old copy.
* **While the page is open** (`pages/kb/useKbLive.ts`): a probe `GET /api/kb?after=<newest record the list holds>` every
  5 s (12 requests a minute per visible tab; paused while the tab is hidden, an immediate probe when it returns, a
  30 s back-off after an error such as 429). The probe is an indexed range scan and empty unless a record was stored,
  so it also catches runs started in another tab or browser.

News never replace rows by themselves unless that moves nothing the user works with: on the **first page, without a
search, with the pointer and keyboard focus away from the table**, the records are put into the list in place (no
refetch, the total follows, the new rows are tinted for ~2 s). Otherwise a control in the card header — "N new records ·
show" (plural forms by `Intl.PluralRules`, announced by an `aria-live` region) — offers them; it also appears when more
than a probe page (100) arrived or when the probe's `total` does not add up (a record committed with an older timestamp
than the newest known one), in which case pressing it refetches the list instead of trusting the probe.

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
* **Times are labelled by their source** (`features/run/clock.ts`, `ui/TimingBadge.tsx`): the UI shows the `timing`
  label the API puts on every timed value, as a short badge with the explanation as its tooltip. `edge-roundtrip` — the
  coordinator's clock around the awaited service-binding call of a subtask — is a real duration that includes dispatch
  overhead (an upper bound of the solve): the Д1 card, the Д3 time chart and the event log show it with that label.
  `browser` is `performance.now()` of the Web Worker pool, `mixed` a browser run with edge fallbacks, `simulated` the demo
  solver, `work-model` the time and speedup columns of the experiment tables (calibrated node-steps × constant, not a
  clock reading: the note says ratios are ratios of modelled work). Only data without a label — a run stored before
  M3c, whose Worker clock was frozen (≈ 0) — reads "not measurable in a Worker": its Д1 card says so and the Д3 chart
  plots the work (Σ mesh nodes) instead. KB times below the clock resolution (0.01 ms) read "n/a". Work units
  (node-steps, cost ratio) stay the hardware-independent measure on the experiment pages.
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

## Forms (M5f)

Every field — text, number, interval, list, select, slider, switch, segmented control, text area — has one anatomy in
`src/ui/Inputs.tsx`: a label row (13 px, medium), a control row (single-line controls 36 px high, values left-aligned,
the same border, radius and focus ring) and a message row (hint and/or error, 12 px). Fields sit in a `FieldGrid`,
whose children are CSS-subgrid rows, so the controls of one row of fields share their top edge however the labels
wrap and whichever field has a hint; groups, lists and notes in a grid span its full width. Number inputs keep the
− / + steppers at the right edge. An interval [a, b] is one field with one label and both ends inside one control.
Numbers follow the UI language (`uk-UA` decimal comma, `en-US` point): number inputs re-format on a language switch,
and number lists are written `0,01; 0,05` in Ukrainian and `0.01, 0.05` in English (`src/lib/numberList.ts`; ", " still
separates items in Ukrainian, an item mixing "," and "." is rejected). Nested parameter groups and item lists use one
section heading (13 px semibold over a divider); "show more" toggles keep the accent link style. `e2e/forms.spec.ts`
checks the alignment on P1–P6 in both languages and on a phone.

## Tests

Black-box only. `e2e/runs.spec.ts` (journeys: dashboard, demo run, new-task preview and candidates, start in edge and in
browser mode, live iterations, charts and their data tables, result visualisations, cancel, language/theme, 375 px,
axe) plus the specs of the other pages; `e2e/screens.spec.ts` writes the page screenshots used in the PR (never
committed). M5 adds the specs that are safe on a deployed URL: `smoke` (health, every page in both languages, one real
P1 run and one demo run, experiments list, ML/RL registry), `a11y` (axe on the main pages and every run tab; keyboard
journeys through the navigation, the New-task form and the run tabs), `security` (headers; no CSP violations) and `perf`
(bundle budgets). Against a non-local `E2E_BASE_URL` every other spec skips itself (`e2e/run-helpers.ts`).

## Security headers and bundle budgets (M5)

**Headers.** The Worker runs first for every request (`runWorkerFirst: true`) and `worker/lib/security-headers.ts` sets, on
the API and on the SPA (assets come through the `ASSETS` binding): `X-Content-Type-Options: nosniff`,
`Referrer-Policy: strict-origin-when-cross-origin`, `Permissions-Policy` (camera, microphone, geolocation, payment, usb,
sensors off) and a CSP — on documents and SVG, and a locked-down `default-src 'none'; frame-ancestors 'none'` on `/api/*`.
The page CSP has no inline script and no `eval`: `default-src 'self'; script-src 'self'
https://static.cloudflareinsights.com/beacon.min.js; style-src 'self'; style-src-attr 'unsafe-inline';
img-src 'self' data:; connect-src 'self' https://cloudflareinsights.com; worker-src 'self'; object-src 'none';
base-uri 'self'; form-action 'self'; frame-ancestors 'none'`. The only remote sources are the Cloudflare Web Analytics
beacon and its report endpoint ([`PRODUCTION.md`](PRODUCTION.md)). What this required of the app:

* the theme/language bootstrap is `/theme-init.js` (a same-origin script), not an inline `<script>`; the analytics
  loader `/analytics.js` likewise;
* `index.html` carries `<meta property="csp-nonce" nonce="">`, which makes the UI SDK adopt constructed stylesheets
  instead of injecting `<style>` elements; the theme flip toggles a `no-transitions` class instead of injecting CSS;
* ECharts' SVG text and tooltips use `style="…"` *attributes*, hence `style-src-attr 'unsafe-inline'` (attributes only;
  `<style>` elements stay forbidden);
* Zod's JIT probe (`new Function`) is switched off for the main-thread schemas (`runtime/zod-jitless.ts`);
* the Web Worker pool and the chart/profile workers are same-origin module scripts (`worker-src 'self'`); the run
  WebSocket is same-origin (`connect-src 'self'`).

Under `cf dev` (Vite) the policy additionally allows the dev server's inline preamble and its HMR socket; the strict
production policy is exercised by `e2e/security.spec.ts` against a production build (`vite preview`) and against any
deployed URL.

**Bundle.** Every page is a lazy chunk (with its dictionary modules), the chart library is its own lazy chunk, and the
workers are separate files. First-load JS + CSS with a cold cache, gzipped (measured in a real browser, `e2e/perf.spec.ts`
asserts the budgets):

| Route | Before M5 | After M5 |
|---|---|---|
| `/` desktop 1280 × 800 (chart in view) | 430.6 kB (with ECharts) | 431.3 kB (with ECharts) |
| `/` phone 375 × 667 (chart below the fold) | 430.6 kB (with ECharts) | 215.6 kB (no ECharts) |
| `/new` · `/experiments` · `/knowledge-base` · `/about` | 246.0 · 202.4 · 224.2 · 166.4 kB | 246.9 · 203.1 · 224.8 · 167.0 kB (no ECharts) |
| run page · `/ml-rl` | 462.6 · 550.5 kB | 463.3 · 551.2 kB |

**Expired WAF challenge (M5).** `lib/challenge.ts` wraps every client `fetch`: on `cf-mitigated: challenge` the page reloads
(at most once a minute, `sessionStorage`), otherwise a localized error asks for a manual reload; a lost run WebSocket probes
`/api/health` the same way. See [`PRODUCTION.md`](PRODUCTION.md); `e2e/challenge.spec.ts` simulates the challenge with `page.route`.
