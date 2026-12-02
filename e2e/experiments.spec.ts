import AxeBuilder from "@axe-core/playwright";
import { type APIRequestContext, expect, type Page, test } from "@playwright/test";
import { HEAVY, isLocalBase } from "./run-helpers.ts";

// Heavy / dev-only: skipped unless the base URL is a local dev server (production runs the smoke suite).
test.skip(!isLocalBase, HEAVY);

/**
 * Experiments pages (`/experiments`, `/experiments/:id`): black-box UI tests against the running app.
 * Deterministic: they wait on states (charts initialised, rows rendered), never on timings, and never
 * assert values or speed-ups. Cache misses are rate limited (12/min per client), so the cache is warmed
 * first and the whole file runs serially in one worker.
 */
const IDS = ["t4.1", "t4.2", "t4.3", "t4.4", "t4.6", "optics", "scaling"] as const;
const SLOW = 90_000;

type Lang = "uk" | "en";
type Scheme = "light" | "dark";

/** The page requests `?full=1` for optics only (spectra), a different cache key from the others. */
const apiPath = (id: string) => `/api/experiments/${id}${id === "optics" ? "?full=1" : ""}`;

async function warm(request: APIRequestContext, id: string): Promise<void> {
  for (let attempt = 0; attempt < 4; attempt++) {
    const res = await request.get(apiPath(id));
    if (res.status() === 429) {
      // Over the cache-miss budget: wait out the limiter window the server announces.
      const wait = Math.min(65, Number(res.headers()["retry-after"] ?? 60));
      await new Promise((r) => setTimeout(r, wait * 1000));
      continue;
    }
    expect(res.status(), `GET ${apiPath(id)}`).toBe(200);
    return;
  }
  throw new Error(`experiment ${id} stayed rate limited`);
}

async function open(
  page: Page,
  path: string,
  { lang = "uk", scheme = "light" }: { lang?: Lang; scheme?: Scheme } = {},
): Promise<void> {
  await page.emulateMedia({ colorScheme: scheme });
  await page.addInitScript(
    (prefs) => {
      localStorage.setItem("ams.lang", prefs.lang);
      localStorage.setItem("ams.theme", prefs.scheme);
    },
    { lang, scheme },
  );
  await page.goto(path);
}

/** An experiment page is ready when the heading, the stats and every chart are rendered. */
async function ready(page: Page): Promise<void> {
  await expect(page.getByRole("heading", { level: 1 })).toBeVisible();
  await expect(page.getByTestId("exp-stats")).toBeVisible({ timeout: SLOW });
  // No shimmer left: payload loaded, profiles computed in the Web Worker, ECharts initialised.
  await expect(page.locator(".ams-skeleton")).toHaveCount(0, { timeout: SLOW });
  await expect(page.locator('[data-ready="false"]')).toHaveCount(0, { timeout: SLOW });
}

test.describe.configure({ mode: "serial" });

test("warms the experiment cache (first computations may take seconds)", async ({ request }) => {
  test.setTimeout(5 * 60_000);
  for (const id of IDS) await warm(request, id);
});

test.describe("index", () => {
  test("lists the seven experiments and links the two ML experiments", async ({ page }) => {
    await open(page, "/experiments");
    await expect(page.getByRole("heading", { level: 1 })).toHaveText("Експерименти");
    const cards = page.getByTestId("exp-card");
    await expect(cards).toHaveCount(IDS.length, { timeout: SLOW });
    expect(await cards.evaluateAll((els) => els.map((e) => e.getAttribute("data-id")))).toEqual([
      ...IDS,
    ]);
    for (const id of IDS) {
      const link = page.locator(`[data-testid="exp-card"][data-id="${id}"]`).getByRole("link");
      await expect(link).toHaveAttribute("href", `/experiments/${id}`);
    }

    const ml = page.getByTestId("exp-ml-card");
    await expect(ml).toHaveCount(2);
    await expect(ml.nth(0).getByRole("link")).toHaveAttribute("href", "/ml-rl#depth-sweep");
    await expect(ml.nth(1).getByRole("link")).toHaveAttribute("href", "/ml-rl#rl-dynamics");
  });

  test("a card opens its experiment page", async ({ page }) => {
    await open(page, "/experiments");
    await page.locator('[data-testid="exp-card"][data-id="t4.4"]').getByRole("link").click();
    await expect(page).toHaveURL(/\/experiments\/t4\.4$/);
    await expect(page.getByRole("heading", { level: 1 })).toContainText("4.4");
  });

  test("an unknown experiment shows a friendly not-found state", async ({ page }) => {
    await open(page, "/experiments/no-such-experiment");
    await expect(page.getByRole("heading", { level: 1 })).toHaveText("Експеримент не знайдено");
    await page.getByRole("link", { name: "До списку експериментів" }).click();
    await expect(page).toHaveURL(/\/experiments$/);
  });
});

test.describe("experiment pages", () => {
  for (const id of IDS) {
    test(`${id}: computed table, thesis reference column, chart and its data table`, async ({
      page,
    }) => {
      test.setTimeout(3 * 60_000);
      await open(page, `/experiments/${id}`, { lang: "en" });
      await ready(page);

      await expect(page.getByRole("heading", { level: 1 })).not.toBeEmpty();
      await expect(page.getByTestId("exp-cache-badge")).toBeVisible();
      await expect(page.getByTestId("exp-honesty")).toBeVisible();

      // Computed table(s) with rows, and the separately labelled thesis column.
      expect(await page.getByTestId("exp-row").count()).toBeGreaterThan(0);
      const thesis = page.getByTestId("thesis-column").first();
      await expect(thesis).toBeVisible();
      await expect(thesis).toContainText("Reported in thesis (reference only)");

      // At least one chart is initialised and drawn.
      const plots = page.locator(
        '[data-testid^="exp-chart-"][data-testid$="-plot"][data-ready="true"]',
      );
      expect(await plots.count()).toBeGreaterThan(0);
      const plot = plots.first();
      await expect(plot.locator("svg, canvas").first()).toBeAttached();

      // Its data-table fallback opens and has rows (their values are not asserted).
      const card = ((await plot.getAttribute("data-testid")) ?? "").replace(/-plot$/, "");
      await page.getByTestId(`${card}-data`).getByRole("button").click();
      await expect(page.getByTestId(`${card}-table`).locator("tbody tr").first()).toBeVisible();
      expect(await page.getByTestId(`${card}-table`).locator("tbody tr").count()).toBeGreaterThan(
        0,
      );

      if (id === "scaling") await expect(page.getByTestId("simulated-badge").first()).toBeVisible();
    });
  }

  test("t4.3: the k(x) profile selector re-draws the profile charts", async ({ page }) => {
    await open(page, "/experiments/t4.3", { lang: "en" });
    await ready(page);
    const select = page.getByTestId("exp-profile-select");
    await expect(page.getByTestId("exp-chart-field")).toContainText("profile A");
    await select.getByText("C", { exact: true }).click();
    await expect(page.getByTestId("exp-chart-field")).toContainText("profile C");
    await expect(page.locator('[data-ready="false"]')).toHaveCount(0);
  });

  test("scaling: the scenario selector switches the simulated charts", async ({ page }) => {
    await open(page, "/experiments/scaling", { lang: "en" });
    await ready(page);
    await expect(page.getByTestId("exp-chart-speedup")).toContainText("hot spots");
    await page.getByTestId("exp-scenario-select").getByText("Multilayer", { exact: false }).click();
    await expect(page.getByTestId("exp-chart-speedup")).toContainText("Multilayer");
  });
});

test.describe("recompute", () => {
  test("recomputes the experiment and reports that it was computed now", async ({ page }) => {
    test.setTimeout(3 * 60_000);
    await open(page, "/experiments/t4.2", { lang: "en" });
    await ready(page);
    await expect(page.getByTestId("exp-cache-badge")).toHaveText(/cached/);
    await page.getByTestId("exp-recompute").click();
    await expect(page.getByTestId("exp-cache-badge")).toHaveText(/computed now/, {
      timeout: SLOW,
    });
    await expect(page.getByTestId("exp-compute-time")).toContainText("Server compute time");
    await expect(page.getByTestId("exp-stats")).toBeVisible();
  });

  test("a 429 rate_limited answer shows a friendly message and keeps the result", async ({
    page,
  }) => {
    await page.route(
      (url) => url.pathname === "/api/experiments/t4.1" && url.searchParams.has("refresh"),
      (route) =>
        route.fulfill({
          status: 429,
          headers: { "retry-after": "60" },
          json: {
            error: {
              code: "rate_limited",
              message: "Too many run requests from this client; retry in a minute",
            },
          },
        }),
    );
    await open(page, "/experiments/t4.1", { lang: "en" });
    await ready(page);
    await page.getByTestId("exp-recompute").click();
    const message = page.getByTestId("exp-rate-limited");
    await expect(message).toBeVisible();
    await expect(message).toContainText("temporarily limited");
    await expect(page.getByTestId("exp-recompute")).toBeDisabled();
    // The stored result stays on screen.
    await expect(page.getByTestId("exp-stats")).toBeVisible();
    expect(await page.getByTestId("exp-row").count()).toBeGreaterThan(0);
  });
});

test.describe("language and theme", () => {
  test("toggles persist on an experiment page", async ({ page }) => {
    test.setTimeout(3 * 60_000);
    await page.emulateMedia({ colorScheme: "light" });
    await page.goto("/experiments/t4.3");
    await ready(page);
    await expect(page.getByRole("heading", { level: 1 })).toContainText("Таблиця 4.3");

    await page
      .getByRole("group", { name: "Мова інтерфейсу" })
      .getByRole("button", { name: "English" })
      .click();
    await expect(page.locator("html")).toHaveAttribute("lang", "en");
    await expect(page.getByRole("heading", { level: 1 })).toContainText("Table 4.3");
    await expect(page.getByTestId("thesis-column").first()).toContainText(
      "Reported in thesis (reference only)",
    );

    await page.getByRole("button", { name: "Dark theme" }).click();
    await expect(page.locator("html")).toHaveClass(/dark/);

    await page.reload();
    await ready(page);
    await expect(page.locator("html")).toHaveAttribute("lang", "en");
    await expect(page.locator("html")).toHaveClass(/dark/);
    await expect(page.getByRole("heading", { level: 1 })).toContainText("Table 4.3");
  });
});

test.describe("responsive", () => {
  test("the index and every experiment fit a 375 px phone without horizontal page scroll", async ({
    page,
  }) => {
    test.setTimeout(5 * 60_000);
    await page.setViewportSize({ width: 375, height: 812 });
    const overflow = () =>
      page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);

    await open(page, "/experiments");
    await expect(page.getByTestId("exp-card")).toHaveCount(IDS.length, { timeout: SLOW });
    expect(await overflow(), "horizontal overflow on /experiments").toBeLessThanOrEqual(0);

    for (const id of IDS) {
      await page.goto(`/experiments/${id}`);
      await ready(page);
      expect(await overflow(), `horizontal overflow on /experiments/${id}`).toBeLessThanOrEqual(0);
    }
  });
});

test.describe("accessibility", () => {
  const ROUTES = [
    "/experiments",
    "/experiments/t4.1",
    "/experiments/t4.3",
    "/experiments/optics",
    "/experiments/scaling",
  ];
  for (const scheme of ["light", "dark"] as const) {
    for (const lang of ["uk", "en"] as const) {
      test(`no serious axe violations (${scheme}, ${lang})`, async ({ page }) => {
        test.setTimeout(5 * 60_000);
        await open(page, "/experiments", { scheme, lang });
        for (const route of ROUTES) {
          await page.goto(route);
          if (route === "/experiments") {
            await expect(page.getByTestId("exp-card")).toHaveCount(IDS.length, { timeout: SLOW });
          } else {
            await ready(page);
          }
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
        }
      });
    }
  }
});

test("t4.3: the thesis reference is a compact control that opens a dialog, not a block that sizes the rows", async ({
  page,
}) => {
  test.setTimeout(3 * 60_000);
  await open(page, "/experiments/t4.3", { lang: "en" });
  await ready(page);
  const control = page.getByTestId("thesis-ref-open").first();
  await expect(control).toBeVisible();
  // The collapsed cell is one small control: it cannot reserve several lines of row height.
  const box = await control.boundingBox();
  expect(box?.height ?? Number.POSITIVE_INFINITY).toBeLessThanOrEqual(32);
  await control.click();
  const dialog = page.getByTestId("thesis-ref-dialog");
  await expect(dialog).toBeVisible();
  await expect(dialog).toContainText("Reported in thesis (reference only)");
  expect(await dialog.locator("dd").count()).toBeGreaterThan(2);
  await page.keyboard.press("Escape");
  await expect(dialog).toBeHidden();
});
