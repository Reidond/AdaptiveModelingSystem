import { expect, type Page, test } from "@playwright/test";
import { HEAVY, isLocalBase } from "./run-helpers.ts";

// Heavy / dev-only: skipped unless the base URL is a local dev server (production runs the smoke suite).
test.skip(!isLocalBase, HEAVY);

/**
 * Every form uses one field anatomy (label · control · message). In a field grid the controls of one row of
 * fields share their top edge — whatever the labels wrap to and whichever field has a hint — and every
 * single-line control has the same height.
 */

type Lang = "uk" | "en";

const useLang = (page: Page, lang: Lang) =>
  page.addInitScript((l) => localStorage.setItem("ams.lang", l), lang);

interface Row {
  grid: string;
  fields: string[];
  tops: number[];
  heights: number[];
}

/** The visible rows of fields of every field grid on the page, with their controls' top edges and heights. */
function fieldRows(page: Page): Promise<Row[]> {
  return page.evaluate(() => {
    const out: Row[] = [];
    for (const grid of Array.from(document.querySelectorAll<HTMLElement>("[data-field-grid]"))) {
      const rows = new Map<number, HTMLElement[]>();
      for (const field of Array.from(grid.children) as HTMLElement[]) {
        if (!field.hasAttribute("data-field")) continue;
        const r = field.getBoundingClientRect();
        if (r.height === 0 || r.width === 0) continue;
        const top = Math.round(r.top);
        rows.set(top, [...(rows.get(top) ?? []), field]);
      }
      for (const fields of rows.values()) {
        const controls = fields.map((f) => f.querySelector<HTMLElement>("[data-control]"));
        out.push({
          grid: grid.dataset.testid ?? "",
          fields: fields.map((f) => (f.textContent ?? "").trim().slice(0, 40)),
          tops: controls.map((c) => (c ? Math.round(c.getBoundingClientRect().top) : Number.NaN)),
          heights: controls.map((c) =>
            c && c.tagName !== "TEXTAREA" ? Math.round(c.getBoundingClientRect().height) : 36,
          ),
        });
      }
    }
    return out;
  });
}

function expectAligned(rows: Row[], where: string) {
  expect(rows.length, `${where}: no field rows found`).toBeGreaterThan(0);
  for (const row of rows) {
    const what = `${where} · ${row.grid} · ${row.fields.join(" | ")}`;
    expect(row.tops.every(Number.isFinite), `${what}: a field without a control`).toBe(true);
    expect(
      Math.max(...row.tops) - Math.min(...row.tops),
      `${what}: control tops`,
    ).toBeLessThanOrEqual(1);
    for (const h of row.heights) expect(h, `${what}: control height`).toBe(36);
  }
}

/** Opens every collapsed parameter group of the new-task form. */
async function openGroups(page: Page) {
  const groups = page.getByTestId("params-form").locator('[data-testid^="group-"]');
  for (const group of await groups.all()) {
    const trigger = group.getByRole("button").first();
    if ((await trigger.getAttribute("aria-expanded")) !== "true") await trigger.click();
  }
  // Let the height animation finish (200 ms) before measuring.
  await page.waitForTimeout(300);
}

for (const lang of ["uk", "en"] as const) {
  test(`new task: the controls of every row line up, P1–P6 (${lang})`, async ({ page }) => {
    await page.setViewportSize({ width: 1280, height: 900 });
    await useLang(page, lang);
    for (const p of ["P1", "P2", "P3", "P4", "P5", "P6"]) {
      await page.goto(`/new?problem=${p}`);
      await expect(page.getByTestId("fields-root")).toBeVisible();
      await openGroups(page);
      expectAligned(await fieldRows(page), `${p} ${lang}`);
    }
  });
}

test("new task: an interval is one field with one label", async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 900 });
  await useLang(page, "uk");
  await page.goto("/new?problem=P1");
  const domain = page.getByRole("group", { name: "Область моделювання" });
  await expect(domain).toBeVisible();
  await expect(domain.getByTestId("param-domain-0")).toHaveAccessibleName(
    "Область моделювання, від",
  );
  await expect(domain.getByTestId("param-domain-1")).toHaveAccessibleName(
    "Область моделювання, до",
  );
  // It sits in the same row as the field next to it (D), controls at the same height.
  const [a, b] = await Promise.all([
    page.getByTestId("param-D").boundingBox(),
    page.getByTestId("param-domain-0").boundingBox(),
  ]);
  expect(Math.abs((a?.y ?? 0) - (b?.y ?? 1))).toBeLessThanOrEqual(1);
});

test("number lists use the locale's decimal separator and follow a language switch", async ({
  page,
}) => {
  await useLang(page, "uk");
  await page.goto("/new?problem=P1");
  const times = page.getByTestId("param-times");
  await expect(times).toHaveValue("0,01; 0,05; 0,1");
  // The number fields show the same decimal comma.
  await expect(page.getByTestId("param-D")).toHaveValue("0,01");

  // A list typed in the Ukrainian format is valid and is what the preview analyses.
  const analysed = page.waitForRequest((r) => {
    if (!r.url().includes("/api/analyze") || r.method() !== "POST") return false;
    const body = r.postDataJSON() as { params?: { times?: number[] } };
    return JSON.stringify(body.params?.times) === JSON.stringify([0.02, 0.2]);
  });
  await times.fill("0,02; 0,2");
  await expect(times).not.toHaveAttribute("aria-invalid", "true");
  await analysed;
  await expect(page.getByTestId("start-run")).toBeEnabled();

  // A dot-decimal list separated by ", " is still read the same way; a mixed item is rejected.
  await times.fill("0.02, 0.2");
  await expect(times).not.toHaveAttribute("aria-invalid", "true");
  await times.fill("0.02,0.2");
  await expect(times).toHaveAttribute("aria-invalid", "true");
  await expect(page.getByTestId("start-run")).toBeDisabled();
  await times.fill("0,02; 0,2");
  await expect(page.getByTestId("start-run")).toBeEnabled();

  // Switching to English re-writes the list in the English format.
  await page.getByRole("button", { name: /^EN/ }).click();
  await expect(times).toHaveValue("0.02, 0.2");
  await expect(page.getByTestId("param-D")).toHaveValue("0.01");
});

test("the hint under one field does not push the controls of its row down", async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 900 });
  await useLang(page, "uk");
  await page.goto("/new?problem=P1");
  // t₀ (no hint) and the report times (hint) share a row: their controls start at the same height.
  const [t0, times] = await Promise.all([
    page.getByTestId("param-t0").boundingBox(),
    page.getByTestId("param-times").boundingBox(),
  ]);
  expect(Math.abs((t0?.y ?? 0) - (times?.y ?? 1))).toBeLessThanOrEqual(1);
});

test("phone width: the forms stack in one column without horizontal overflow", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await useLang(page, "uk");
  for (const p of ["P1", "P5"]) {
    await page.goto(`/new?problem=${p}`);
    await expect(page.getByTestId("fields-root")).toBeVisible();
    await openGroups(page);
    expectAligned(await fieldRows(page), `${p} phone`);
    const overflow = await page.evaluate(
      () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
    );
    expect(overflow, `${p}: horizontal overflow`).toBeLessThanOrEqual(0);
  }
});

test("knowledge base filters and the debug form use the same fields", async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 900 });
  await useLang(page, "uk");
  await page.goto("/knowledge-base");
  await expect(page.getByTestId("kb-search")).toBeVisible();
  expectAligned(await fieldRows(page), "knowledge base");

  await page.goto("/debug/run");
  await expect(page.getByTestId("debug-execution")).toBeVisible();
  expectAligned(await fieldRows(page), "debug run");
  // No segmented control is cut off by its column (each fits its options without scrolling).
  for (const id of ["debug-execution", "debug-solver"]) {
    const clipped = await page.getByTestId(id).evaluate((el) => el.scrollWidth - el.clientWidth);
    expect(clipped, `${id} is cut off`).toBeLessThanOrEqual(0);
  }
});
