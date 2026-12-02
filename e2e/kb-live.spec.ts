import AxeBuilder from "@axe-core/playwright";
import { type APIRequestContext, expect, type Page, test } from "@playwright/test";
import { HEAVY, isLocalBase, seedRun } from "./run-helpers.ts";

// Writes data (real runs) and drives the page with a fake KB backend: runs against a local dev server only
// (production runs the read-only smoke suite).
test.skip(!isLocalBase, HEAVY);

/**
 * The knowledge base page is live: a record stored while it is open shows up without a reload, within
 * the poll interval of the run finishing — in place when that moves nothing the user works with, behind
 * an "N new records" control otherwise. The first two tests finish real runs through the public API;
 * the rest drive the page against a fake `/api/kb` (a list and the `after` probe over an in-memory
 * store) to pin the rules deterministically: plural forms, in-place apply, pointer and paging guards,
 * polling only while the tab is visible. Tests wait on states, never on timings (the one absence check,
 * "no probe while hidden", waits longer than the poll interval).
 */
test.describe.configure({ mode: "serial" });

const RUN = {
  spec: { problem: "P1", tolerance: 0.05, params: { uniform: { h: 0.02, dt: 0.002 } } },
  options: { execution: "edge", maxIterations: 2 },
};

/** The total of "1–15 з 130" / "1–15 of 130". */
async function totalOf(page: Page): Promise<number> {
  const text = (await page.getByTestId("kb-range").textContent()) ?? "";
  return Number(/(\d+)\s*$/.exec(text.split("·")[0] ?? "")?.[1] ?? Number.NaN);
}

/** What a background tab is to the page: `document.visibilityState` flips and `visibilitychange` fires. */
async function setVisibility(page: Page, state: "hidden" | "visible"): Promise<void> {
  await page.evaluate((s) => {
    const w = window as unknown as { __visibility?: string };
    if (w.__visibility === undefined) {
      Object.defineProperty(document, "visibilityState", {
        configurable: true,
        get: () => w.__visibility ?? "visible",
      });
      Object.defineProperty(document, "hidden", {
        configurable: true,
        get: () => w.__visibility === "hidden",
      });
    }
    w.__visibility = s;
    document.dispatchEvent(new Event("visibilitychange", { bubbles: true }));
  }, state);
}

/** Leaves the tab and comes back: the page probes at once (as a user returning to the tab). */
async function nudge(page: Page): Promise<void> {
  await setVisibility(page, "hidden");
  await setVisibility(page, "visible");
}

type Rec = Record<string, unknown> & { id: string; createdAt: number };

/** A real record to clone for the fake backend (the first one of the KB, a run is finished when it is empty). */
async function template(request: APIRequestContext): Promise<Rec> {
  const read = async () =>
    ((await (await request.get("/api/kb?limit=1")).json()) as { records: Rec[] }).records[0];
  const existing = await read();
  if (existing) return existing;
  await seedRun(request, RUN);
  const created = await read();
  if (!created) throw new Error("the knowledge base is empty after a finished run");
  return created;
}

const newer = (a: Rec, b: { createdAt: number; id: string }) =>
  a.createdAt > b.createdAt || (a.createdAt === b.createdAt && a.id > b.id);

/** An in-memory `/api/kb`: the list and the `after` probe, newest first, like the Worker. */
async function fakeKb(page: Page, base: Rec, size = 20) {
  const T0 = 1_800_000_000_000;
  const store: Rec[] = Array.from({ length: size }, (_, i) => ({
    ...base,
    id: `kb-fake-${String(i).padStart(3, "0")}`,
    createdAt: T0 - i * 1000,
  }));
  let seq = 1;
  const state = {
    lists: 0,
    probes: 0,
    /** A run finishes: `n` records are stored (newest first in the store). */
    finish(n: number): void {
      for (let k = 0; k < n; k++) {
        const head = store[0] as Rec;
        store.unshift({ ...base, id: `kb-fresh-${seq++}`, createdAt: head.createdAt + 1000 });
      }
    },
  };
  await page.route(
    (url) => url.pathname === "/api/kb",
    (route) => {
      const url = new URL(route.request().url());
      const limit = Number(url.searchParams.get("limit") ?? 25);
      const after = url.searchParams.get("after");
      if (after !== null) {
        state.probes++;
        const sep = after.indexOf(":");
        const cursor = { createdAt: Number(after.slice(0, sep)), id: after.slice(sep + 1) };
        const records = store.filter((r) => newer(r, cursor)).slice(0, limit);
        return route.fulfill({ json: { records, total: store.length, nextCursor: null } });
      }
      state.lists++;
      return route.fulfill({
        json: { records: store.slice(0, limit), total: store.length, nextCursor: null },
      });
    },
  );
  return state;
}

test("a record stored by a run that finishes while the page is open appears without a reload", async ({
  page,
  request,
}) => {
  await page.goto("/knowledge-base");
  await expect(page.getByTestId("kb-row").first()).toBeVisible();
  // a reload would lose this
  await page.evaluate(() => {
    (window as unknown as { __kept?: boolean }).__kept = true;
  });
  const before = await totalOf(page);

  const runId = await seedRun(request, RUN);

  const record = page.getByRole("link", { name: `kb-${runId}`, exact: true });
  await expect(record).toBeVisible({ timeout: 30_000 });
  await expect.poll(() => totalOf(page)).toBeGreaterThan(before);
  // it went straight in: nothing to apply, the page was not reloaded
  await expect(page.getByTestId("kb-new")).toHaveCount(0);
  expect(await page.evaluate(() => (window as unknown as { __kept?: boolean }).__kept)).toBe(true);
});

test("with a search active the new records wait behind an N-new control until it is pressed", async ({
  page,
  request,
}) => {
  await page.goto("/knowledge-base");
  await expect(page.getByTestId("kb-row").first()).toBeVisible();
  await page.getByTestId("kb-search").fill("kb-"); // every record id matches: a search is active
  await expect(page.getByTestId("kb-range")).toContainText("збігів");

  const runId = await seedRun(request, RUN);

  const control = page.getByTestId("kb-new");
  await expect(control).toBeVisible({ timeout: 30_000 });
  await expect(page.getByTestId("kb-new-count")).toHaveText(/^\d+ нов/);
  // the list did not move under the user
  const record = page.getByRole("link", { name: `kb-${runId}`, exact: true });
  await expect(record).toHaveCount(0);

  await control.click();
  await expect(record).toBeVisible();
  await expect(control).toHaveCount(0);
});

test("the control counts with the plural form of the language", async ({ page, request }) => {
  const kb = await fakeKb(page, await template(request));
  await page.goto("/knowledge-base");
  await expect(page.getByTestId("kb-row").first()).toBeVisible();
  await page.getByTestId("kb-search").fill("kb-");
  const count = page.getByTestId("kb-new-count");

  // cumulative: each step adds to the news the page has not applied yet
  const steps: [number, string][] = [
    [1, "1 новий запис"],
    [1, "2 нові записи"],
    [3, "5 нових записів"],
    [6, "11 нових записів"],
    [10, "21 новий запис"],
    [1, "22 нові записи"],
  ];
  for (const [added, label] of steps) {
    kb.finish(added);
    await nudge(page);
    await expect(count).toHaveText(label);
  }
});

test("the control is translated", async ({ page, request }) => {
  await page.addInitScript(() => localStorage.setItem("ams.lang", "en"));
  const kb = await fakeKb(page, await template(request));
  await page.goto("/knowledge-base");
  await expect(page.getByTestId("kb-row").first()).toBeVisible();
  await page.getByTestId("kb-search").fill("kb-");
  kb.finish(1);
  await nudge(page);
  await expect(page.getByTestId("kb-new-count")).toHaveText("1 new record");
  await expect(page.getByTestId("kb-new")).toContainText("show");
  kb.finish(1);
  await nudge(page);
  await expect(page.getByTestId("kb-new-count")).toHaveText("2 new records");
});

test("pressing the control puts the records in place at once, without refetching the list", async ({
  page,
  request,
}) => {
  const kb = await fakeKb(page, await template(request));
  await page.goto("/knowledge-base");
  await expect(page.getByTestId("kb-range")).toHaveText("1–15 з 20");
  await page.getByTestId("kb-search").fill("kb-");
  kb.finish(2);
  await nudge(page);
  await expect(page.getByTestId("kb-new")).toBeVisible();

  const lists = kb.lists;
  await page.getByTestId("kb-new").click();
  await expect(page.getByTestId("kb-new")).toHaveCount(0);
  const first = page.getByTestId("kb-row").first();
  await expect(first).toContainText("kb-fresh-2");
  await expect(page.getByTestId("kb-range")).toContainText("усього 22"); // the total follows
  await expect(first).toHaveClass(/bg-accent-soft/); // the arrival is marked …
  await expect(first).not.toHaveClass(/bg-accent-soft/); // … and the mark fades
  expect(kb.lists, "list requests made by pressing the control").toBe(lists);
});

test("news that waited behind a search are applied by themselves when the search is cleared", async ({
  page,
  request,
}) => {
  const kb = await fakeKb(page, await template(request));
  await page.goto("/knowledge-base");
  await expect(page.getByTestId("kb-range")).toHaveText("1–15 з 20");
  await page.getByTestId("kb-search").fill("kb-fake");
  kb.finish(1);
  await nudge(page);
  await expect(page.getByTestId("kb-new")).toBeVisible();
  await expect(page.getByRole("link", { name: "kb-fresh-1", exact: true })).toHaveCount(0);

  await page.getByTestId("kb-search").fill("");
  await expect(page.getByTestId("kb-new")).toHaveCount(0);
  await expect(page.getByTestId("kb-row").first()).toContainText("kb-fresh-1");
  await expect(page.getByTestId("kb-range")).toHaveText("1–15 з 21");
});

test("nothing is inserted under the pointer, and a user on another page keeps the page they read", async ({
  page,
  request,
}) => {
  const kb = await fakeKb(page, await template(request));
  await page.goto("/knowledge-base");
  const rows = page.getByTestId("kb-row");
  await expect(rows.first()).toContainText("kb-fake-000");

  // the pointer is over a row: the news wait behind the control …
  await rows.first().hover();
  kb.finish(1);
  await nudge(page);
  await expect(page.getByTestId("kb-new")).toBeVisible();
  await expect(rows.first()).toContainText("kb-fake-000");
  // … and go in when it leaves
  await page.mouse.move(2, 2);
  await expect(page.getByTestId("kb-new")).toHaveCount(0);
  await expect(rows.first()).toContainText("kb-fresh-1");

  // page 2: the rows stay, the control offers the news
  await page
    .getByRole("navigation", { name: "Сторінки" })
    .getByRole("button", { name: "2", exact: true })
    .click();
  const second = await rows.first().textContent();
  kb.finish(1);
  await nudge(page);
  await expect(page.getByTestId("kb-new")).toBeVisible();
  await expect(rows.first()).toHaveText(second ?? "");
  // back on the first page they are applied by themselves
  await page
    .getByRole("navigation", { name: "Сторінки" })
    .getByRole("button", { name: "1", exact: true })
    .click();
  await expect(page.getByTestId("kb-new")).toHaveCount(0);
  await expect(rows.first()).toContainText("kb-fresh-2");
});

test("keyboard focus and the pointer each hold the news back, whichever of them leaves first", async ({
  page,
  request,
}) => {
  const kb = await fakeKb(page, await template(request));
  await page.goto("/knowledge-base");
  const rows = page.getByTestId("kb-row");
  await expect(rows.first()).toContainText("kb-fake-000");
  const control = page.getByTestId("kb-new");

  // focus in the table, the pointer elsewhere
  await rows.first().getByRole("link").focus();
  kb.finish(1);
  await nudge(page);
  await expect(control).toBeVisible();
  await expect(rows.first()).toContainText("kb-fake-000");

  // the pointer comes in, then focus leaves: the pointer alone still holds them
  await rows.first().hover();
  await page.getByTestId("kb-search").focus();
  await expect(control).toBeVisible();
  await expect(rows.first()).toContainText("kb-fake-000");

  // nothing is left in the table: they go in
  await page.mouse.move(2, 2);
  await expect(control).toHaveCount(0);
  await expect(rows.first()).toContainText("kb-fresh-1");
});

test("it polls while the tab is visible, modestly, and not while it is hidden", async ({
  page,
}) => {
  let probes = 0;
  page.on("request", (r) => {
    const url = new URL(r.url());
    if (url.pathname === "/api/kb" && url.searchParams.has("after")) probes++;
  });
  await page.goto("/knowledge-base");
  await expect(page.getByTestId("kb-row").first()).toBeVisible();
  await expect.poll(() => probes).toBeGreaterThanOrEqual(1);

  await setVisibility(page, "hidden");
  const hiddenAt = probes;
  await page.waitForTimeout(7_000); // longer than the 5 s poll interval
  expect(probes, "probes while the tab was hidden").toBe(hiddenAt);

  // back: it probes at once, then keeps to its interval
  await setVisibility(page, "visible");
  await expect.poll(() => probes).toBeGreaterThan(hiddenAt);
  const visibleAt = probes;
  await page.waitForTimeout(7_000);
  expect(probes - visibleAt, "probes in 7 s of a visible tab").toBeLessThanOrEqual(3);
});

for (const scheme of ["light", "dark"] as const) {
  test(`the control has no serious accessibility violations (${scheme})`, async ({
    page,
    request,
  }) => {
    await page.emulateMedia({ colorScheme: scheme });
    await page.addInitScript((s) => localStorage.setItem("ams.theme", s), scheme);
    const kb = await fakeKb(page, await template(request));
    await page.goto("/knowledge-base");
    await expect(page.getByTestId("kb-row").first()).toBeVisible();
    await page.getByTestId("kb-search").fill("kb-");
    kb.finish(3);
    await nudge(page);
    await expect(page.getByTestId("kb-new")).toBeVisible();
    const results = await new AxeBuilder({ page })
      .withTags(["wcag2a", "wcag2aa", "wcag21aa"])
      .analyze();
    const serious = results.violations.filter(
      (v) => v.impact === "serious" || v.impact === "critical",
    );
    expect(serious.map((v) => `${v.id} (${v.nodes.length}) ${v.help}`)).toEqual([]);
  });
}
