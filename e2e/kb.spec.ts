import AxeBuilder from "@axe-core/playwright";
import { type APIRequestContext, expect, type Page, test } from "@playwright/test";
import { HEAVY, isLocalBase } from "./run-helpers.ts";

// Heavy / dev-only: skipped unless the base URL is a local dev server (production runs the smoke suite).
test.skip(!isLocalBase, HEAVY);

/**
 * Knowledge base pages. A record is seeded through the public API (a real P1 run on the edge, real
 * solver); everything else is asserted through the UI. Tests wait on states (run status, rows, charts),
 * never on timings.
 */
test.describe.configure({ mode: "serial" });

interface Seed {
  runId: string;
  recordId: string;
}

let seeded: Promise<Seed> | undefined;

async function createSeed(request: APIRequestContext): Promise<Seed> {
  // A fake client address keeps this run out of the per-client limits shared with other specs.
  const ip = `10.77.${Math.floor(Math.random() * 250)}.${1 + Math.floor(Math.random() * 250)}`;
  const created = await request.post("/api/runs", {
    headers: { "cf-connecting-ip": ip },
    data: {
      // A unique nonlinearity makes the record's features unique: it is its own nearest neighbour
      // (distance 0) however many identical-looking records other runs have left in the KB.
      spec: {
        problem: "P1",
        tolerance: 0.02,
        featureOverrides: { nu: Number((0.05 + Math.random() * 0.9).toFixed(6)) },
      },
      options: { execution: "edge", maxIterations: 3 },
    },
  });
  expect(created.status()).toBe(202);
  const { id } = (await created.json()) as { id: string };
  await expect
    .poll(
      async () =>
        ((await (await request.get(`/api/runs/${id}`)).json()) as { status: string }).status,
      {
        timeout: 120_000,
        intervals: [500, 1000, 2000],
      },
    )
    .toMatch(/^(succeeded|failed|cancelled)$/);
  const run = (await (await request.get(`/api/runs/${id}`)).json()) as { status: string };
  expect(run.status).toBe("succeeded");
  return { runId: id, recordId: `kb-${id}` };
}

const getSeed = (request: APIRequestContext): Promise<Seed> => {
  seeded ??= createSeed(request);
  return seeded;
};

const uk = (v: number, digits: number) => v.toFixed(digits).replace(".", ",");

test("the list shows the seeded record with its strategy, outcome and provenance", async ({
  page,
  request,
}) => {
  const seed = await getSeed(request);
  await page.goto("/knowledge-base");
  await expect(page.getByRole("heading", { level: 1 })).toHaveText("База знань");

  const table = page.getByTestId("kb-table");
  await expect(table).toBeVisible();
  const row = page.getByTestId("kb-row").filter({ hasText: seed.recordId });
  await expect(row).toHaveCount(1);
  await expect(row.getByRole("link", { name: seed.recordId })).toHaveAttribute(
    "href",
    `/knowledge-base/${seed.recordId}`,
  );
  await expect(row).toContainText("P1");
  await expect(row.getByTestId("tier-badge")).toBeVisible();
  // models provenance (predictor / cost model / controller) is printed per record
  await expect(row).toContainText("предиктор");
  await expect(row).toContainText("контролер");

  for (const header of ["Запис", "Задача", "C(X)", "Похибка", "Допустимо", "Створено"]) {
    await expect(table.getByRole("columnheader", { name: header })).toBeVisible();
  }
  await expect(page.getByTestId("kb-range")).toContainText(/\d+–\d+ з \d+/);
});

test("the list says that the time of edge runs is not measurable", async ({ page, request }) => {
  await getSeed(request);
  await page.goto("/knowledge-base");
  await expect(page.getByTestId("kb-table")).toBeVisible();
  await expect(page.getByTestId("kb-time-note")).toContainText("не вимірюється");
});

test("the problem filter and the text search narrow the list", async ({ page, request }) => {
  const seed = await getSeed(request);
  await page.goto("/knowledge-base");
  const seedLink = page.getByRole("link", { name: seed.recordId });
  await expect(seedLink).toBeVisible();

  // problem filter: only P1 rows, then a problem the seed does not belong to
  const pick = async (id: string) => {
    await page.getByTestId("kb-problem").click();
    await page.getByRole("option", { name: new RegExp(`^${id}`) }).click();
  };
  await pick("P1");
  await expect(seedLink).toBeVisible();
  const problems = page.getByTestId("kb-row").locator("td:nth-child(2)");
  await expect(problems.first()).toBeVisible();
  expect(new Set(await problems.allTextContents())).toEqual(new Set(["P1"]));

  await pick("P4");
  await expect(seedLink).toHaveCount(0);
  for (const text of await problems.allTextContents()) expect(text).toBe("P4");

  await pick("P1");
  await page.getByTestId("kb-problem").click();
  await page.getByRole("option", { name: /Усі задачі/ }).click();

  // text search by id (the whole KB is searched, not just the visible page)
  const search = page.getByTestId("kb-search");
  await search.fill(seed.recordId);
  await expect(page.getByTestId("kb-row")).toHaveCount(1);
  await expect(seedLink).toBeVisible();
  await expect(page.getByTestId("kb-range")).toContainText("збігів");

  await search.fill("no-such-record-anywhere");
  await expect(page.getByTestId("kb-row")).toHaveCount(0);
  await expect(page.getByTestId("kb-table")).toContainText("За цими умовами записів не знайдено.");

  // search by method
  await search.fill("fdm");
  await expect(page.getByTestId("kb-row").first()).toBeVisible();
  await page.getByRole("button", { name: "Очистити пошук" }).click();
  await expect(search).toHaveValue("");
  await expect(seedLink).toBeVisible();
});

test("the record page shows X, C(X), S, Z, E, provenance and links to its run", async ({
  page,
  request,
}) => {
  const seed = await getSeed(request);
  const api = (await (await request.get(`/api/kb/${seed.recordId}`)).json()) as {
    record: {
      complexity: number;
      strategy: { method: string };
      efficiency: { error: number };
      result: { scalars: Record<string, number> };
    };
    runId: string;
    vector: number[];
  };
  expect(api.runId).toBe(seed.runId);

  await page.goto("/knowledge-base");
  await page.getByRole("link", { name: seed.recordId }).click();
  await expect(page).toHaveURL(new RegExp(`/knowledge-base/${seed.recordId}$`));
  await expect(page.getByRole("heading", { level: 1 })).toHaveText("Запис бази знань");
  await expect(page.getByTestId("record-id")).toHaveText(seed.recordId);

  // X: raw features and the normalized vector (8 components)
  const x = page.getByTestId("record-x");
  await expect(x).toContainText("N — розмірність дискретної моделі");
  await expect(page.getByTestId("record-vector").locator("dt")).toHaveCount(8);

  // C(X): value, gauge with the default thresholds, tier
  await expect(page.getByTestId("record-complexity")).toHaveText(uk(api.record.complexity, 3));
  await expect(page.getByTestId("record-gauge").getByRole("img")).toHaveAccessibleName(
    new RegExp(`C\\(X\\) = ${uk(api.record.complexity, 3)}.*C₁ = 0,35, C₂ = 0,65`),
  );
  await expect(page.getByTestId("record-c")).toContainText("налаштування за замовчуванням");
  await expect(page.getByTestId("record-c").getByTestId("tier-badge")).toBeVisible();

  // S, Z, E, models
  await expect(page.getByTestId("record-s")).toContainText(api.record.strategy.method);
  await expect(page.getByTestId("record-resources").getByRole("listitem")).not.toHaveCount(0);
  const scalars = page.getByTestId("record-scalars");
  for (const key of Object.keys(api.record.result.scalars))
    await expect(scalars).toContainText(key);
  await expect(page.getByTestId("record-criteria")).toContainText("Похибка ≤ ε");
  await expect(page.getByTestId("record-utilization").getByRole("meter")).not.toHaveCount(0);
  await expect(page.getByTestId("record-models")).toContainText("контролер");

  // the run behind the record
  const link = page.getByTestId("record-run");
  await expect(link).toHaveAttribute("href", `/runs/${seed.runId}`);
  await link.click();
  await expect(page).toHaveURL(new RegExp(`/runs/${seed.runId}$`));
});

test('"Find similar" on a record returns neighbours including the record itself', async ({
  page,
  request,
}) => {
  const seed = await getSeed(request);
  await page.goto(`/knowledge-base/${seed.recordId}`);
  await page.getByTestId("record-search").click();
  const table = page.getByTestId("record-neighbours");
  await expect(table).toBeVisible();
  expect(await table.getByTestId("neighbour-row").count()).toBeGreaterThanOrEqual(1);
  const self = table.getByTestId("neighbour-row").filter({ hasText: seed.recordId });
  await expect(self).toHaveCount(1);
  await expect(self).toContainText("цей запис");
  await expect(self.locator("td").nth(1)).toHaveText("0"); // distance to itself
  await expect(page.getByTestId("record-metric")).toContainText("euclidean");

  // a larger k is accepted and the table follows
  await page.getByTestId("record-k").getByRole("radio", { name: "10" }).click({ force: true });
  await expect(page.getByTestId("record-neighbours")).toHaveCount(0);
  await page.getByTestId("record-search").click();
  await expect(page.getByTestId("record-neighbours")).toBeVisible();
});

test("a draft task finds neighbours in the knowledge base", async ({ page, request }) => {
  const seed = await getSeed(request);
  await page.goto("/knowledge-base");
  await expect(page.getByTestId("draft-problem")).toBeVisible();
  await page.getByTestId("draft-search").click();
  const result = page.getByTestId("draft-result");
  await expect(result).toBeVisible();
  await expect(
    page.getByTestId("draft-neighbours").getByTestId("neighbour-row").first(),
  ).toBeVisible();
  await expect(page.getByTestId("draft-metric")).toContainText(
    "euclidean on the normalized feature vector",
  );
  await expect(page.getByTestId("draft-features")).toContainText("N =");
  // the P1 default spec is nearest to a P1 record: the seeded record is among the (≤ 5) neighbours or the KB holds closer P1 ones
  await expect(page.getByTestId("draft-neighbours").locator("td:nth-child(4)").first()).toHaveText(
    "P1",
  );
  expect(seed.recordId).toBeTruthy();

  // browser execution mode and k = 3 go through the same endpoint
  await page
    .getByTestId("draft-execution")
    .getByRole("radio", { name: /Браузер/ })
    .click({ force: true });
  await page.getByTestId("draft-k").getByRole("radio", { name: "3" }).click({ force: true });
  await page.getByTestId("draft-search").click();
  const rows = page.getByTestId("draft-neighbours").getByTestId("neighbour-row");
  await expect(rows.first()).toBeVisible();
  expect(await rows.count()).toBeLessThanOrEqual(3);
});

test("an unknown record shows a friendly not-found state", async ({ page }) => {
  await page.goto("/knowledge-base/kb-does-not-exist");
  await expect(page.getByRole("heading", { level: 1 })).toHaveText("Запис не знайдено");
  await page.getByTestId("record-back").click();
  await expect(page).toHaveURL(/\/knowledge-base$/);
});

test("an empty knowledge base offers to run a task", async ({ page }) => {
  await page.route(
    (url) => url.pathname === "/api/kb",
    (route) => route.fulfill({ json: { records: [], total: 0, nextCursor: null } }),
  );
  await page.goto("/knowledge-base");
  await expect(page.getByText("База знань порожня")).toBeVisible();
  await page.getByTestId("kb-empty-new").click();
  await expect(page).toHaveURL(/\/new$/);
});

test("cursor paging fetches the next server page and shows x–y of total", async ({
  page,
  request,
}) => {
  const seed = await getSeed(request);
  const base = (
    (await (await request.get(`/api/kb/${seed.recordId}`)).json()) as {
      record: Record<string, unknown>;
    }
  ).record;
  const TOTAL = 130;
  const make = (i: number) => ({
    ...base,
    id: `kb-paging-${String(i).padStart(3, "0")}`,
    createdAt: 1_700_000_000_000 - i,
  });
  const cursors: (string | null)[] = [];
  await page.route(
    (url) => url.pathname === "/api/kb",
    (route) => {
      const url = new URL(route.request().url());
      // the page's live probe (`?after=`): nothing new, and not a page request of this test
      if (url.searchParams.has("after")) {
        return route.fulfill({ json: { records: [], total: TOTAL, nextCursor: null } });
      }
      const cursor = url.searchParams.get("cursor");
      cursors.push(cursor);
      const from = cursor ? Number(cursor) : 0;
      const limit = Number(url.searchParams.get("limit") ?? 25);
      const end = Math.min(from + limit, TOTAL);
      return route.fulfill({
        json: {
          records: Array.from({ length: end - from }, (_, k) => make(from + k)),
          total: TOTAL,
          nextCursor: end < TOTAL ? String(end) : null,
        },
      });
    },
  );
  await page.goto("/knowledge-base");
  await expect(page.getByTestId("kb-range")).toHaveText("1–15 з 130");
  await expect(page.getByTestId("kb-row")).toHaveCount(15);
  expect(cursors).toEqual([null]); // only the first server page so far

  const nav = page.getByRole("navigation", { name: "Сторінки" });
  await nav.getByRole("button", { name: "9", exact: true }).click();
  await expect(page.getByTestId("kb-range")).toHaveText("121–130 з 130");
  await expect(page.getByTestId("kb-row")).toHaveCount(10);
  await expect(page.getByRole("link", { name: "kb-paging-129" })).toBeVisible();
  expect(cursors).toEqual([null, "100"]); // the second server page was requested through the cursor

  await nav.getByRole("button", { name: "1", exact: true }).click();
  await expect(page.getByTestId("kb-range")).toHaveText("1–15 з 130");
});

test("no console errors on the list and the record (missing translation keys)", async ({
  page,
  request,
}) => {
  const seed = await getSeed(request);
  const errors: string[] = [];
  page.on("console", (m) => {
    if (m.type() === "error") errors.push(m.text());
  });
  page.on("pageerror", (e) => errors.push(e.message));
  for (const lang of ["uk", "en"]) {
    await page.addInitScript((l) => localStorage.setItem("ams.lang", l), lang);
    await page.goto("/knowledge-base");
    await expect(page.getByRole("link", { name: seed.recordId })).toBeVisible();
    await page.getByTestId("draft-search").click();
    await expect(page.getByTestId("draft-result")).toBeVisible();
    await page.goto(`/knowledge-base/${seed.recordId}`);
    await page.getByTestId("record-search").click();
    await expect(page.getByTestId("record-neighbours")).toBeVisible();
  }
  expect(errors).toEqual([]);
});

test("a very long models provenance (trained model versions) wraps instead of widening the page", async ({
  page,
  request,
}) => {
  const seed = await getSeed(request);
  // `kind@version` of a trained model is one long unbreakable word (the integration tests leave such
  // versions behind): patch the real responses so every record carries one.
  const longRef = `mlp-predictor@smoke-20261202T005037-train-${"0123456789abcdef".repeat(4)}-predictor`;
  const patch = (record: { result: { models?: Record<string, string> } }) => {
    record.result.models = { predictor: longRef, costModel: longRef, controller: longRef };
  };
  await page.route(
    (url) => url.pathname === "/api/kb",
    async (route) => {
      const res = await route.fetch();
      const body = await res.json();
      for (const r of body.records) patch(r);
      await route.fulfill({ response: res, json: body });
    },
  );
  await page.route(
    (url) => url.pathname === `/api/kb/${seed.recordId}`,
    async (route) => {
      const res = await route.fetch();
      const body = await res.json();
      patch(body.record);
      await route.fulfill({ response: res, json: body });
    },
  );
  await page.setViewportSize({ width: 375, height: 800 });
  const overflow = () =>
    page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);

  await page.goto("/knowledge-base");
  await expect(page.getByTestId("kb-row").first()).toContainText(longRef.slice(0, 20));
  expect(await overflow(), "overflow on the list").toBeLessThanOrEqual(0);

  await page.goto(`/knowledge-base/${seed.recordId}`);
  await expect(page.getByTestId("record-models")).toContainText(longRef.slice(0, 20));
  expect(await overflow(), "overflow on the record").toBeLessThanOrEqual(0);
});

test.describe("page chrome", () => {
  test("language and theme persist, and a phone viewport has no horizontal page scroll", async ({
    page,
    request,
  }) => {
    const seed = await getSeed(request);
    await page.emulateMedia({ colorScheme: "light" });
    await page.goto("/knowledge-base");
    await page
      .getByRole("group", { name: "Мова інтерфейсу" })
      .getByRole("button", { name: "English" })
      .click();
    await expect(page.getByRole("heading", { level: 1 })).toHaveText("Knowledge base");
    await page.getByRole("button", { name: "Dark theme" }).click();
    await expect(page.locator("html")).toHaveClass(/dark/);
    await page.reload();
    await expect(page.getByRole("heading", { level: 1 })).toHaveText("Knowledge base");
    await expect(page.locator("html")).toHaveClass(/dark/);
    await expect(page.getByRole("link", { name: seed.recordId })).toBeVisible();
    await expect(page.getByTestId("draft-search")).toHaveText("Find similar");

    await page.setViewportSize({ width: 375, height: 800 });
    for (const [route, loaded] of [
      ["/knowledge-base", "kb-table"],
      [`/knowledge-base/${seed.recordId}`, "record-e"],
    ] as const) {
      await page.goto(route);
      await expect(page.getByRole("heading", { level: 1 })).toBeVisible();
      await expect(page.getByTestId(loaded)).toBeVisible();
      if (route.endsWith(seed.recordId)) {
        await page.getByTestId("record-search").click();
        await expect(page.getByTestId("record-neighbours")).toBeVisible();
      } else {
        await page.getByTestId("draft-search").click();
        await expect(page.getByTestId("draft-neighbours")).toBeVisible();
      }
      const overflow = await page.evaluate(
        () => document.documentElement.scrollWidth - window.innerWidth,
      );
      expect(overflow, `horizontal overflow on ${route}`).toBeLessThanOrEqual(0);
    }
  });
});

async function expectNoSeriousViolations(page: Page, label: string) {
  const results = await new AxeBuilder({ page })
    .withTags(["wcag2a", "wcag2aa", "wcag21aa"])
    .analyze();
  const serious = results.violations.filter(
    (v) => v.impact === "serious" || v.impact === "critical",
  );
  expect(
    serious.map((v) => `${label}: ${v.id} (${v.nodes.length}) ${v.help}`),
    `axe violations on ${label}`,
  ).toEqual([]);
}

for (const scheme of ["light", "dark"] as const) {
  for (const lang of ["uk", "en"] as const) {
    test(`no serious accessibility violations on the list and a record (${scheme}, ${lang})`, async ({
      page,
      request,
    }) => {
      const seed = await getSeed(request);
      await page.emulateMedia({ colorScheme: scheme });
      await page.addInitScript(
        (prefs) => {
          localStorage.setItem("ams.lang", prefs.lang);
          localStorage.setItem("ams.theme", prefs.scheme);
        },
        { lang, scheme },
      );
      await page.goto("/knowledge-base");
      await expect(page.getByRole("link", { name: seed.recordId })).toBeVisible();
      await page.getByTestId("draft-search").click();
      await expect(page.getByTestId("draft-result")).toBeVisible();
      await expectNoSeriousViolations(page, "/knowledge-base");

      await page.goto(`/knowledge-base/${seed.recordId}`);
      await page.getByTestId("record-search").click();
      await expect(page.getByTestId("record-neighbours")).toBeVisible();
      await expectNoSeriousViolations(page, `/knowledge-base/${seed.recordId}`);
    });
  }
}
