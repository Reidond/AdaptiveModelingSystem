import { type APIRequestContext, expect, type Page, test } from "@playwright/test";
import { HEAVY, isLocalBase, seedRun } from "./run-helpers.ts";

// Heavy / dev-only: seeds runs and computes experiments, so it needs a local dev server.
test.skip(!isLocalBase, HEAVY);

/**
 * Where a time comes from is stated next to it (M3d, SPEC §9): the UI shows the `timing` label of the API instead of
 * hiding edge times. `cf dev` has a continuous clock, so an edge run has real, positive round-trip times here (the
 * frozen production clock cannot be reproduced locally). Black-box and deterministic: only labels and "positive" are
 * asserted, never a duration, never a speed-up.
 */
test.describe.configure({ mode: "default" });
test.setTimeout(180_000);

let edgeRun = "";
let demoRun = "";

test.beforeAll(async ({ request }) => {
  test.setTimeout(300_000);
  edgeRun = await seedRun(request, {
    spec: { problem: "P1", tolerance: 0.02 },
    options: { maxIterations: 3 },
    title: "timing: edge run",
  });
  const fixtures = (await (await request.get("/api/meta/fixtures")).json()) as Record<
    string,
    Record<string, unknown>
  >;
  demoRun = await seedRun(request, {
    spec: fixtures["thesis-dashboard-example"] as Record<string, unknown>,
    options: { solver: "demo", maxIterations: 3 },
    title: "timing: demo run",
  });
});

/** The leading number of a formatted duration (“12,3 мс”, “1,2 с”, “4.5”). */
const num = (text: string): number => Number.parseFloat(text.trim().replace(",", "."));

async function openChartData(page: Page, testId: string) {
  const plot = page.getByTestId(`${testId}-plot`);
  await plot.scrollIntoViewIfNeeded();
  await expect(plot).toHaveAttribute("data-ready", "true");
  await page.getByTestId(`${testId}-data`).getByRole("button").click();
  await expect(page.getByTestId(`${testId}-table`).locator("tbody tr").first()).toBeVisible();
}

async function openAllEvents(page: Page) {
  await page.getByTestId("tab-events").click();
  await page
    .getByTestId("event-filter")
    .getByText(/Усі|All/)
    .click();
  await expect(page.getByTestId("event-log")).toBeVisible();
}

test.describe("edge run: a measured round trip, labelled as such", () => {
  test("the results card shows a positive duration with the round-trip label", async ({ page }) => {
    await page.goto(`/?run=${edgeRun}`);
    await expect(page.getByTestId("dashboard-run")).toHaveAttribute("data-run-status", "succeeded");
    const results = page.getByTestId("card-results");
    const value = results.getByTestId("time-value");
    await expect(value).toBeVisible();
    expect(num((await value.textContent()) ?? "")).toBeGreaterThan(0);

    const badge = results.getByTestId("timing-badge");
    await expect(badge).toHaveAttribute("data-state", "edge-roundtrip");
    await expect(badge).toContainText("повний цикл");
    // The tooltip says what the number includes.
    await expect(badge).toHaveAttribute("title", /накладні витрати/);
    // Nothing here is "not measurable" any more.
    await expect(results).not.toContainText("не вимірюється у Worker");
    await expect(results.getByTestId("time-untimed")).toHaveCount(0);
  });

  test("the run page plots time per iteration and explains its source", async ({ page }) => {
    await page.goto(`/runs/${edgeRun}`);
    await expect(page.getByTestId("run-page")).toHaveAttribute("data-run-status", "succeeded");
    const chart = page.getByTestId("chart-error-time");
    await expect(chart).toContainText("Похибка та час");
    await expect(chart).not.toContainText("обсяг роботи");
    await expect(chart.getByTestId("chart-timing-badge")).toHaveAttribute(
      "data-state",
      "edge-roundtrip",
    );
    await expect(chart).toContainText("накладні витрати");

    await openChartData(page, "chart-error-time");
    const table = page.getByTestId("chart-error-time-table");
    await expect(table.getByRole("columnheader", { name: /Фактичний час/ })).toBeVisible();
    const times = await table.locator("tbody tr td:nth-child(3)").allInnerTexts();
    expect(times.length).toBeGreaterThan(0);
    for (const cell of times) expect(num(cell)).toBeGreaterThan(0);
  });

  test("the event log gives every subtask a duration labelled as a round trip", async ({
    page,
  }) => {
    await page.goto(`/runs/${edgeRun}`);
    await expect(page.getByTestId("run-page")).toHaveAttribute("data-run-status", "succeeded");
    await openAllEvents(page);
    const log = page.getByTestId("event-log");
    await expect(log).toContainText(/виконана \([\w-]+, [\d.,]+ мс — повний цикл виклику/);
    await expect(log).not.toContainText("час не вимірюється у Worker");
  });

  test("English: the label and the tooltip say that dispatch overhead is included", async ({
    page,
  }) => {
    await page.addInitScript(() => localStorage.setItem("ams.lang", "en"));
    await page.goto(`/?run=${edgeRun}`);
    const badge = page.getByTestId("card-results").getByTestId("timing-badge");
    await expect(badge).toHaveAttribute("data-state", "edge-roundtrip");
    await expect(badge).toContainText("round-trip");
    await expect(badge).toHaveAttribute("title", /dispatch overhead/);
  });
});

test.describe("demo run: simulated numbers are labelled simulated", () => {
  test("the results card and the time chart carry the simulated label", async ({ page }) => {
    await page.goto(`/?run=${demoRun}`);
    await expect(page.getByTestId("dashboard-run")).toHaveAttribute("data-run-status", "succeeded");
    const results = page.getByTestId("card-results");
    await expect(results.getByTestId("timing-badge")).toHaveAttribute("data-state", "simulated");
    await expect(results.getByTestId("timing-badge")).toContainText("змодельовано");
    await expect(results).toContainText("демо-розв'язувач");

    await page.goto(`/runs/${demoRun}`);
    const chart = page.getByTestId("chart-error-time");
    await expect(chart.getByTestId("chart-timing-badge")).toHaveAttribute(
      "data-state",
      "simulated",
    );
    await expect(chart).toContainText("не є вимірюванням");
  });

  test("subtask durations in the event log say they are simulated", async ({ page }) => {
    await page.goto(`/runs/${demoRun}`);
    await expect(page.getByTestId("run-page")).toHaveAttribute("data-run-status", "succeeded");
    await openAllEvents(page);
    const log = page.getByTestId("event-log");
    await expect(log).toContainText(/виконана \([\w-]+, [\d.,]+ мс — змодельовано\)/);
  });
});

test.describe("experiments: modelled times are labelled", () => {
  async function warm(request: APIRequestContext, id: string): Promise<void> {
    for (let attempt = 0; attempt < 4; attempt++) {
      const res = await request.get(`/api/experiments/${id}`);
      if (res.status() === 429) {
        const wait = Math.min(65, Number(res.headers()["retry-after"] ?? 60));
        await new Promise((r) => setTimeout(r, wait * 1000));
        continue;
      }
      expect(res.status(), `GET /api/experiments/${id}`).toBe(200);
      return;
    }
    throw new Error(`experiment ${id} stayed rate limited`);
  }

  test("t4.3: time and speedup columns carry the work-model label", async ({ page, request }) => {
    test.setTimeout(4 * 60_000);
    await warm(request, "t4.3");
    await page.addInitScript(() => localStorage.setItem("ams.lang", "en"));
    await page.goto("/experiments/t4.3");
    await expect(page.getByTestId("exp-compute-time")).toBeVisible({ timeout: 90_000 });

    const card = page.locator('[data-testid^="exp-table-card-"]').first();
    const badges = card.locator('[data-testid="timing-badge"][data-state="work-model"]');
    // Server time and speedup by time.
    expect(await badges.count()).toBeGreaterThanOrEqual(2);
    await expect(badges.first()).toContainText("work model");
    await expect(badges.first()).toHaveAttribute("title", /not a clock reading/i);
    // Only time-derived columns are labelled: the thesis column and the error columns are not.
    const thesis = card.getByTestId("thesis-column").first();
    await expect(thesis.locator('[data-testid="timing-badge"]')).toHaveCount(0);
    // The note under the table says that the ratios are ratios of modelled work.
    await expect(card).toContainText("ratios of modelled work");
    // The compute time of the page itself is the round trip of the call that computed it.
    await expect(page.getByTestId("exp-compute-timing")).toHaveAttribute(
      "data-state",
      "edge-roundtrip",
    );
  });
});

test.describe("data without a timing label stays honest", () => {
  test("one unlabelled iteration keeps the whole time series untimed", async ({ page }) => {
    // A legacy run whose first iteration carries no `timing` while the others do: the frozen-clock reading must
    // not be plotted (nor labelled) next to measured ones — the chart falls back to the work.
    await page.route(`**/api/runs/${edgeRun}/iterations*`, async (route) => {
      const res = await route.fetch();
      const body = (await res.json()) as {
        iterations: { execution?: { timing?: string } }[];
      };
      const first = body.iterations[0]?.execution;
      if (first) delete first.timing;
      await route.fulfill({ response: res, json: body });
    });
    await page.goto(`/runs/${edgeRun}`);
    await expect(page.getByTestId("run-page")).toHaveAttribute("data-run-status", "succeeded");
    const chart = page.getByTestId("chart-error-time");
    await expect(chart).toContainText("обсяг роботи");
    await expect(chart.getByTestId("chart-timing-badge")).toHaveCount(0);
  });

  test("a run stored before M3c still reads “not measurable” and shows the work", async ({
    page,
  }) => {
    // Old rows and events carry no `timing`: strip it from the live payloads.
    await page.route(`**/api/runs/${edgeRun}/iterations*`, async (route) => {
      const res = await route.fetch();
      const body = (await res.json()) as {
        iterations: { execution?: { timing?: string } }[];
      };
      for (const r of body.iterations) if (r.execution) delete r.execution.timing;
      await route.fulfill({ response: res, json: body });
    });
    await page.route(`**/api/runs/${edgeRun}/events*`, async (route) => {
      const res = await route.fetch();
      const body = (await res.json()) as { events: { timing?: string }[] };
      for (const e of body.events) delete e.timing;
      await route.fulfill({ response: res, json: body });
    });

    await page.goto(`/runs/${edgeRun}`);
    await expect(page.getByTestId("run-page")).toHaveAttribute("data-run-status", "succeeded");
    const results = page.getByTestId("card-results");
    await expect(results.getByTestId("time-untimed")).toHaveText("не вимірюється у Worker");
    await expect(results.getByTestId("timing-badge")).toHaveCount(0);
    await expect(page.getByTestId("chart-error-time")).toContainText("обсяг роботи");
    await openAllEvents(page);
    await expect(page.getByTestId("event-log")).toContainText("час не вимірюється у Worker");
  });
});
