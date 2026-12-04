import AxeBuilder from "@axe-core/playwright";
import { expect, type Page, test } from "@playwright/test";
import { createRun, HEAVY, isDeployed, isLocalBase, seedRun, waitForRun } from "./run-helpers.ts";

// Heavy / dev-only: skipped unless the base URL is a local dev server (production runs the smoke suite).
test.skip(!isLocalBase, HEAVY);

/**
 * M4 journeys: dashboard, new task (form + preview + candidates), live run page, charts with their
 * data-table fallbacks, result visualisations, cancel, language/theme, a11y and the phone layout.
 */
// One worker runs the file top to bottom (shared seeded runs, a client may only have 2 active runs);
// "default" mode — unlike "serial" — keeps running the remaining tests after a failure.
test.describe.configure({ mode: "default" });
test.setTimeout(180_000);

const P1 = { problem: "P1", tolerance: 0.02 };
const P5 = { problem: "P5", tolerance: 0.01 };

let p1Run = "";
let p5Run = "";
let demoRun = "";

test.beforeAll(async ({ request }) => {
  test.setTimeout(300_000);
  p1Run = await seedRun(request, { spec: P1, options: { maxIterations: 4 }, title: "seed P1" });
  p5Run = await seedRun(request, { spec: P5, options: { maxIterations: 3 }, title: "seed P5" });
  const fixtures = (await (await request.get("/api/meta/fixtures")).json()) as Record<
    string,
    Record<string, unknown>
  >;
  demoRun = await seedRun(request, {
    spec: fixtures["thesis-dashboard-example"] as Record<string, unknown>,
    options: { solver: "demo", maxIterations: 4 },
    title: "seed demo",
  });
});

async function openChartData(page: Page, testId: string) {
  const plot = page.getByTestId(`${testId}-plot`);
  // The dashboard loads its chart library only when the chart nears the viewport.
  await plot.scrollIntoViewIfNeeded();
  await expect(plot).toHaveAttribute("data-ready", "true");
  await expect(plot.locator("svg, canvas").first()).toBeVisible();
  await page.getByTestId(`${testId}-data`).getByRole("button").click();
  const rows = page.getByTestId(`${testId}-table`).locator("tbody tr");
  await expect(rows.first()).toBeVisible();
  expect(await rows.count()).toBeGreaterThan(0);
}

test.describe("dashboard", () => {
  test("shows the cards of a run and its dynamics chart with a data table", async ({ page }) => {
    await page.goto(`/?run=${p1Run}`);
    const dash = page.getByTestId("dashboard-run");
    await expect(dash).toHaveAttribute("data-run-status", "succeeded");
    await expect(page.getByTestId("card-task")).toContainText("P1");
    await expect(page.getByTestId("tier-badge").first()).toBeVisible();
    await expect(page.getByTestId("complexity-value")).toContainText(/0[,.]\d{3}/);
    // M2c: FDM, AdaptiveFDM, FEM and AdaptiveFEM are all executable; the engine picks by F(m) and Q.
    await expect(page.getByTestId("card-strategy")).toContainText(/FDM|FEM/);
    await expect(page.getByTestId("card-results")).toContainText(/10/);
    // GPU is unavailable: shown as n/a, never a number.
    await expect(page.getByTestId("util-gpu")).toContainText("н/д");
    await openChartData(page, "chart-dynamics");
    await page.getByTestId("open-run").click();
    await expect(page).toHaveURL(new RegExp(`/runs/${p1Run}$`));
  });

  test("an empty dashboard invites a task and starts the thesis demo run", async ({ page }) => {
    await page.route("**/api/runs?limit=*", (route) =>
      route.fulfill({ json: { runs: [], next: null } }),
    );
    await page.goto("/");
    await expect(page.getByRole("link", { name: "Нова задача" }).first()).toBeVisible();
    await page.getByTestId("demo-run").click();
    await expect(page).toHaveURL(/\?run=[0-9a-f-]{36}$/);
    const dash = page.getByTestId("dashboard-run");
    await expect(dash).toBeVisible();
    await expect(page.getByTestId("card-task")).toContainText("P6");
    // Simulated numbers are labelled as such on the results card.
    await expect(page.getByTestId("card-results")).toContainText("демо-розв'язувач");
    await expect(dash).toHaveAttribute("data-run-status", "succeeded", { timeout: 120_000 });
  });
});

test.describe("new task", () => {
  test("P1 form shows the live preview: X, C(X), tier, S* and the candidates", async ({ page }) => {
    await page.goto("/new");
    await expect(page.getByTestId("preview-c")).toHaveText(/0[,.]\d{3}/);
    await expect(page.getByTestId("preview-gauge")).toBeVisible();
    await expect(page.getByTestId("preview-features").locator("tbody tr").first()).toBeVisible();
    await expect(page.getByTestId("preview-method")).toHaveText(/FDM|FEM/);
    await page.getByTestId("candidates-disclosure").getByRole("button").click();
    const rows = page.getByTestId("candidate-row");
    await expect(rows.first()).toBeVisible();
    expect(await rows.count()).toBeGreaterThan(1);
    // The chosen strategy is marked in the list.
    await expect(page.getByTestId("candidates-table")).toContainText("S*");
    // Priorities and tolerance are real controls.
    await expect(page.getByTestId("weight-alpha")).toBeVisible();
    await expect(page.getByTestId("tolerance-value")).toContainText("10");
  });

  test("P5 form is generated from the schema and previews TMM", async ({ page }) => {
    await page.goto("/new");
    await page.getByRole("radio", { name: /P5/ }).check();
    await expect(page.getByTestId("preview-method")).toHaveText(/TMM/);
    await expect(page.getByTestId("param-layers")).toBeVisible();
    await expect(page.getByTestId("param-layers").getByRole("listitem")).toHaveCount(3);
    await page.getByTestId("param-layers-add").click();
    await expect(page.getByTestId("param-layers").getByRole("listitem")).toHaveCount(4);
  });

  test("validation messages from the API show up and block starting", async ({ page }) => {
    await page.goto("/new");
    await expect(page.getByTestId("preview-c")).toBeVisible();
    // Intercept the preview with a server-style validation error for params.D.
    await page.route("**/api/analyze**", (route) =>
      route.fulfill({
        status: 400,
        json: {
          error: {
            code: "validation_error",
            message: "1 validation issue(s)",
            issues: [
              {
                path: "params.D",
                code: "too_small",
                message: "Too small: expected number to be >0",
              },
            ],
          },
        },
      }),
    );
    await page.getByTestId("param-D").fill("0.02");
    await page.getByTestId("param-D").press("Enter");
    await expect(page.getByTestId("preview-error")).toContainText("params.D");
    await expect(page.getByTestId("start-run")).toBeDisabled();
  });

  test("starting an edge-mode P1 run opens the run page and iterations arrive live", async ({
    page,
    request,
  }) => {
    await page.goto("/new");
    await expect(page.getByTestId("preview-method")).toBeVisible();
    await page.getByTestId("max-iterations").fill("3");
    await page.getByTestId("start-run").click();
    await expect(page).toHaveURL(/\/runs\/[0-9a-f-]{36}$/);
    const run = page.getByTestId("run-page");
    await expect(run).toBeVisible();
    await expect(page.getByTestId("timeline-item").first()).toBeVisible();
    await expect(run).toHaveAttribute("data-run-status", "succeeded", { timeout: 150_000 });
    // Lifecycle status vs outcome: "Success" only when the criteria were met, else "Finished · ε not reached".
    const id = page.url().split("/").pop() ?? "";
    const outcome = ((await (await request.get(`/api/runs/${id}`)).json()) as { outcome: string })
      .outcome;
    await expect(page.getByTestId("card-results").getByTestId("status-badge")).toHaveAttribute(
      "data-state",
      outcome === "converged" ? "succeeded" : "unmet",
    );
    await page.getByTestId("tab-history").click();
    await expect(page.getByTestId("history-row").first()).toBeVisible();
    await page.getByTestId("tab-events").click();
    await page
      .getByTestId("event-filter")
      .getByText(/Усі|All/)
      .click();
    await expect(page.getByTestId("event-log")).toContainText(/Запуск завершено|Run finished/);
  });

  test("a browser-mode run executes in the page's Web Worker pool", async ({ page, request }) => {
    await page.goto("/new");
    await expect(page.getByTestId("preview-method")).toBeVisible();
    await page.getByTestId("execution-mode").getByText("Браузер").click();
    await page.getByTestId("max-iterations").fill("2");
    await page.getByTestId("start-run").click();
    await expect(page).toHaveURL(/\/runs\/[0-9a-f-]{36}$/);
    await expect(page.getByTestId("run-page")).toHaveAttribute("data-run-status", "succeeded", {
      timeout: 170_000,
    });
    const id = page.url().split("/").pop() ?? "";
    const events = (await (await request.get(`/api/runs/${id}/events`)).json()).events as {
      type: string;
    }[];
    expect(events.some((e) => e.type === "browser.work")).toBe(true);
    // Browser timings are real performance.now() readings and an edge fallback is a labelled round trip: the time
    // chart (not the work chart) is shown either way, with the source of its times named.
    await expect(page.getByTestId("chart-error-time")).toContainText("Похибка та час");
    await expect(page.getByTestId("chart-timing-badge")).toHaveAttribute(
      "data-state",
      /^(browser|mixed|edge-roundtrip)$/,
    );
  });
});

test.describe("run page", () => {
  test("has the cards, timeline and the charts of Д1–Д5 with data-table fallbacks", async ({
    page,
  }) => {
    await page.goto(`/runs/${p1Run}`);
    await expect(page.getByTestId("run-page")).toHaveAttribute("data-run-status", "succeeded");
    await expect(page.getByTestId("run-cards")).toBeVisible();
    expect(await page.getByTestId("timeline-item").count()).toBeGreaterThan(0);
    await openChartData(page, "chart-dynamics");
    // Д3 / Д4
    await openChartData(page, "chart-error-time");
    await openChartData(page, "chart-utilization");
    await openChartData(page, "chart-forecast");
    // Д2
    await page.getByTestId("tab-decomposition").click();
    await openChartData(page, "chart-decomposition");
    // Д5
    await page.getByTestId("tab-history").click();
    const rows = page.getByTestId("history-row");
    await expect(rows.first()).toBeVisible();
    await expect(page.getByTestId("history-table")).toContainText(/FDM|FEM/);
  });

  test("the adaptation history shows the finite-element methods the engine chose (M2c)", async ({
    page,
    request,
  }) => {
    // A rough P3 task (adaptive tier): the baseline probe is the classic method with the best F(m),
    // which for a heterogeneous, nonlinear task is FEM; the corrections may switch to AdaptiveFEM/FDM.
    const id = await seedRun(request, {
      spec: {
        problem: "P3",
        tolerance: 0.01,
        params: { profile: "B", contrast: 100, referenceNodes: 512, coarseNodes: 64, steps: 100 },
        featureOverrides: { nu: 0.75, H: 0.72, coupling: 0.68 },
      },
      options: { maxIterations: 3 },
      title: "seed FEM",
    });
    await page.goto(`/runs/${id}`);
    await expect(page.getByTestId("run-page")).toHaveAttribute("data-run-status", "succeeded");
    await page.getByTestId("tab-history").click();
    const rows = page.getByTestId("history-row");
    await expect(rows.first()).toBeVisible();
    await expect(rows.first()).toContainText("FEM");
    await expect(page.getByTestId("history-table")).toContainText(/FEM/);
  });

  test("an edge run shows its measured round-trip time, labelled, next to the work", async ({
    page,
  }) => {
    await page.goto(`/runs/${p1Run}`);
    await expect(page.getByTestId("run-page")).toHaveAttribute("data-run-status", "succeeded");
    // The edge's time is the coordinator's round trip around each subtask (e2e/timing.spec.ts checks its label and
    // values); the work done (mesh nodes) is still on the card.
    const results = page.getByTestId("card-results");
    await expect(results.getByTestId("timing-badge")).toHaveAttribute(
      "data-state",
      "edge-roundtrip",
    );
    await expect(results).toContainText(/Обсяг роботи/);
    await expect(page.getByTestId("chart-error-time")).toContainText("Похибка та час");
  });

  test("a run that ended without reaching ε is not shown as a success", async ({
    page,
    request,
  }) => {
    // Premise: the thesis demo run stops at the iteration limit with ε not reached.
    const run = (await (await request.get(`/api/runs/${demoRun}`)).json()) as {
      status: string;
      outcome: string;
    };
    expect(run.status).toBe("succeeded");
    expect(run.outcome).toBe("max-iterations");

    await page.goto(`/runs/${demoRun}`);
    // The lifecycle status stays "succeeded"; the badges show the outcome.
    await expect(page.getByTestId("run-page")).toHaveAttribute("data-run-status", "succeeded");
    const header = page.getByTestId("status-badge").first();
    await expect(header).toHaveAttribute("data-state", "unmet");
    await expect(header).toHaveText("Завершено · ε не досягнуто");
    const card = page.getByTestId("card-results").getByTestId("status-badge");
    await expect(card).toHaveText("Завершено · ε не досягнуто");
    await expect(page.getByTestId("convergence-badge")).toContainText("не досягнуто");

    // The recent-runs table of the dashboard says the same.
    await page.goto(`/?run=${demoRun}`);
    const row = page.getByTestId("recent-run").filter({ hasText: "seed demo" });
    await expect(row.first().getByTestId("status-badge")).toHaveAttribute("data-state", "unmet");

    // The run picker names the run the same way, never "Успіх".
    await expect(page.getByTestId("run-picker")).toContainText("Завершено · ε не досягнуто");
    await expect(page.getByTestId("run-picker")).not.toContainText("Успіх");
    await page.getByTestId("run-picker").click();
    const option = page.getByRole("option", { name: /seed demo/ }).first();
    await expect(option).toContainText("Завершено · ε не досягнуто");
    await expect(option).not.toContainText("Успіх");
    await page.keyboard.press("Escape");

    // And in English.
    await page.evaluate(() => localStorage.setItem("ams.lang", "en"));
    await page.goto(`/runs/${demoRun}`);
    await expect(page.getByTestId("status-badge").first()).toHaveText("Finished · ε not reached");
  });

  test('the "ε not reached" badge fits its card at a 1024 px viewport', async ({ page }) => {
    await page.setViewportSize({ width: 1024, height: 800 });
    for (const lang of ["uk", "en"]) {
      await page.addInitScript((l) => localStorage.setItem("ams.lang", l), lang);
      await page.goto(`/?run=${demoRun}`);
      const card = page.getByTestId("card-results");
      const badge = card.getByTestId("status-badge");
      await expect(badge).toHaveAttribute("data-state", "unmet");
      const [c, b] = [await card.boundingBox(), await badge.boundingBox()];
      expect(c && b, "both boxes are laid out").toBeTruthy();
      if (!c || !b) return;
      expect(b.x, `${lang}: left edge`).toBeGreaterThanOrEqual(c.x);
      expect(b.x + b.width, `${lang}: right edge inside the card`).toBeLessThanOrEqual(
        c.x + c.width,
      );
      // Nothing inside the card is wider than the card either.
      const overflow = await card.evaluate((el) => el.scrollWidth - el.clientWidth);
      expect(overflow, `${lang}: the card does not scroll horizontally`).toBeLessThanOrEqual(0);
    }
  });

  test("the thesis demo run is labelled simulated and shows decomposition cells", async ({
    page,
  }) => {
    await page.goto(`/runs/${demoRun}`);
    await expect(page.getByTestId("simulated-badge").first()).toBeVisible();
    await page.getByTestId("tab-decomposition").click();
    await openChartData(page, "chart-decomposition");
    expect(
      await page.getByTestId("chart-decomposition-table").locator("tbody tr").count(),
    ).toBeGreaterThan(3);
  });

  test("result visualisations: P5 spectra, n(z) and the |E| map; P1 profiles", async ({ page }) => {
    await page.goto(`/runs/${p5Run}`);
    await page.getByTestId("tab-result").click();
    await expect(page.getByTestId("viz-note")).toBeVisible({ timeout: 60_000 });
    await openChartData(page, "viz-spectra");
    await openChartData(page, "viz-nz");
    await expect(page.getByTestId("viz-field-plot")).toHaveAttribute("data-ready", "true");
    await page.goto(`/runs/${p1Run}`);
    await page.getByTestId("tab-result").click();
    await expect(page.getByTestId("viz-note")).toBeVisible({ timeout: 60_000 });
    await openChartData(page, "viz-profile");
  });

  test("an unknown run is a friendly not-found state", async ({ page }) => {
    await page.goto("/runs/00000000-0000-0000-0000-000000000000");
    await expect(page.getByText("Запуск не знайдено")).toBeVisible();
  });

  test("a running run can be cancelled", async ({ page, request }) => {
    test.skip(isDeployed, "needs the development hook debug.iterationDelayMs");
    const id = await createRun(request, {
      spec: { problem: "P1", tolerance: 1e-6 },
      options: { maxIterations: 8 },
      debug: { iterationDelayMs: 3000 },
    });
    await page.goto(`/runs/${id}`);
    const cancel = page.getByTestId("cancel-run");
    await expect(cancel).toBeVisible();
    await cancel.click();
    await expect(page.getByTestId("run-page")).toHaveAttribute("data-run-status", "cancelled", {
      timeout: 120_000,
    });
    await expect(cancel).toBeHidden();
    await waitForRun(request, id);
  });
});

test.describe("language, theme, layout", () => {
  for (const lang of ["uk", "en"] as const) {
    test(`every page finds all of its strings (${lang}): no missing i18n keys`, async ({
      page,
      request,
    }) => {
      test.setTimeout(300_000);
      const problems: string[] = [];
      page.on("console", (m) => {
        if (m.type() === "error" && m.text().includes("i18n: missing key")) problems.push(m.text());
      });
      await page.addInitScript((l) => localStorage.setItem("ams.lang", l), lang);
      const kb = (await (await request.get("/api/kb?limit=1")).json()) as {
        records: { id: string }[];
      };
      const routes = [
        "/",
        `/?run=${p1Run}`,
        "/new",
        `/runs/${p5Run}`,
        `/runs/${demoRun}`,
        "/experiments",
        "/experiments/t4.1",
        "/experiments/t4.3",
        "/experiments/optics",
        "/experiments/scaling",
        "/knowledge-base",
        ...(kb.records[0] ? [`/knowledge-base/${kb.records[0].id}`] : []),
        "/ml-rl",
        "/about",
        "/debug/run",
      ];
      for (const route of routes) {
        await page.goto(route);
        await expect(page.getByRole("heading", { level: 1 })).toBeVisible();
        await page.waitForLoadState("networkidle");
        if (route.startsWith("/runs/")) {
          for (const tab of ["decomposition", "history", "result", "events"]) {
            await page.getByTestId(`tab-${tab}`).click();
            await page.waitForLoadState("networkidle");
          }
        }
      }
      expect(problems).toEqual([]);
    });
  }

  test("the document title is localized before the app renders and follows the toggle", async ({
    page,
  }) => {
    await page.addInitScript(() => localStorage.setItem("ams.lang", "en"));
    await page.goto("/", { waitUntil: "domcontentloaded" });
    expect(await page.title()).toContain("Intelligent Adaptive Numerical Modeling System");
    await expect(page.getByRole("heading", { level: 1 })).toHaveText("Dashboard");
    await page
      .getByRole("group", { name: "Interface language" })
      .getByRole("button", { name: "Українська" })
      .click();
    await expect(page).toHaveTitle(/Панель/);
  });

  test("language and theme persist on the run page", async ({ page }) => {
    await page.emulateMedia({ colorScheme: "light" });
    await page.goto(`/runs/${p1Run}`);
    await expect(page.getByTestId("run-cards")).toBeVisible();
    await page.getByRole("button", { name: "English" }).click();
    await expect(page.getByTestId("card-task")).toContainText("Task characteristics");
    await page.getByRole("button", { name: "Dark theme" }).click();
    await page.reload();
    await expect(page.locator("html")).toHaveClass(/dark/);
    await expect(page.getByTestId("card-strategy")).toContainText("Current strategy");
    // numbers follow the locale: en-US uses a dot
    await expect(page.getByTestId("complexity-value")).toContainText(/0\.\d{3}/);
  });

  test("phone layout has no horizontal page scroll on the M4 screens", async ({ page }) => {
    await page.setViewportSize({ width: 375, height: 800 });
    for (const route of ["/", `/?run=${p1Run}`, "/new", `/runs/${p1Run}`]) {
      await page.goto(route);
      await expect(page.getByRole("heading", { level: 1 })).toBeVisible();
      await page.waitForLoadState("networkidle");
      const overflow = await page.evaluate(
        () => document.documentElement.scrollWidth - window.innerWidth,
      );
      expect(overflow, `horizontal overflow on ${route}`).toBeLessThanOrEqual(0);
    }
  });

  for (const scheme of ["light", "dark"] as const) {
    for (const lang of ["uk", "en"] as const) {
      test(`axe: no serious violations on dashboard, new task and run page (${scheme}, ${lang})`, async ({
        page,
      }) => {
        await page.emulateMedia({ colorScheme: scheme });
        await page.addInitScript(
          (prefs) => {
            localStorage.setItem("ams.lang", prefs.lang);
            localStorage.setItem("ams.theme", prefs.scheme);
          },
          { lang, scheme },
        );
        const check = async (route: string, ready: () => Promise<void>) => {
          await page.goto(route);
          await ready();
          const results = await new AxeBuilder({ page })
            .withTags(["wcag2a", "wcag2aa", "wcag21aa"])
            .analyze();
          const serious = results.violations.filter(
            (v) => v.impact === "serious" || v.impact === "critical",
          );
          expect(
            serious.map((v) => `${route}: ${v.id} (${v.nodes.length}) ${v.help}`),
            `axe violations on ${route}`,
          ).toEqual([]);
        };
        await check(`/?run=${p1Run}`, () =>
          expect(page.getByTestId("chart-dynamics-plot")).toHaveAttribute("data-ready", "true"),
        );
        await check("/new", () => expect(page.getByTestId("preview-method")).toBeVisible());
        await check(`/runs/${p5Run}`, () =>
          expect(page.getByTestId("chart-dynamics-plot")).toHaveAttribute("data-ready", "true"),
        );
        await page.getByTestId("tab-decomposition").click();
        await expect(page.getByTestId("chart-decomposition-plot")).toHaveAttribute(
          "data-ready",
          "true",
        );
        const results = await new AxeBuilder({ page })
          .withTags(["wcag2a", "wcag2aa", "wcag21aa"])
          .analyze();
        expect(
          results.violations
            .filter((v) => v.impact === "serious" || v.impact === "critical")
            .map((v) => `${v.id}: ${v.help}`),
        ).toEqual([]);
      });
    }
  }
});
