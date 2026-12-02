import { expect, test } from "@playwright/test";
import { HEAVY, isLocalBase, seedRun } from "./run-helpers.ts";

// Heavy / dev-only: skipped unless the base URL is a local dev server (production runs the smoke suite).
test.skip(!isLocalBase, HEAVY);

/**
 * Regression journeys found in review, exercised through the UI only:
 *  - "Run again" (`/new?from=<run>`) of a P2–P6 run keeps the source run's problem, parameters and options, whichever of
 *    the run and the problem catalog arrives first;
 *  - the P4 field map has the solver's orientation (rectangular grid, unequal mode numbers).
 * No assertion depends on timing: the delays below only force the order in which two responses arrive.
 */
test.describe.configure({ mode: "default" });
test.setTimeout(180_000);

const P3_PARAMS = { profile: "B", contrast: 7, steps: 200 };
const P4_PARAMS = { Lx: 2, Ly: 1, mode: { m: 3, n: 1 }, grid: 48 };

let p3Run = "";
let p4Run = "";

test.beforeAll(async ({ request }) => {
  test.setTimeout(300_000);
  p3Run = await seedRun(request, {
    spec: { problem: "P3", tolerance: 0.05, params: P3_PARAMS },
    options: { maxIterations: 2, execution: "edge", solver: "real" },
    title: "seed P3 (non-default parameters)",
  });
  p4Run = await seedRun(request, {
    spec: { problem: "P4", tolerance: 0.05, params: P4_PARAMS },
    options: { maxIterations: 2 },
    title: "seed P4 (rectangular, unequal modes)",
  });
});

for (const slow of ["catalog", "run"] as const) {
  test(`"Run again" of a P3 run keeps its non-default parameters (the ${slow} arrives last)`, async ({
    page,
  }) => {
    const delayed = slow === "catalog" ? "**/api/meta/problems" : `**/api/runs/${p3Run}`;
    await page.route(delayed, async (route) => {
      await new Promise((r) => setTimeout(r, 1500));
      await route.continue();
    });
    // The preview must be requested for the source run's spec — never for a default P1 draft's replacement.
    const preview = page.waitForRequest((r) => {
      if (r.method() !== "POST" || !r.url().includes("/api/analyze")) return false;
      const spec = r.postDataJSON() as { problem?: string; params?: { contrast?: number } };
      return spec.problem === "P3" && spec.params?.contrast === P3_PARAMS.contrast;
    });

    await page.goto(`/new?from=${p3Run}`);

    await expect(
      page.getByTestId("problem-picker").getByRole("radio", { name: /P3/ }),
    ).toBeChecked();
    await expect(page.getByTestId("param-contrast")).toHaveValue(String(P3_PARAMS.contrast));
    await expect(page.getByTestId("param-steps")).toHaveValue(String(P3_PARAMS.steps));
    await expect(page.getByTestId("max-iterations")).toHaveValue("2");
    await preview;
    // The default draft of another problem must not have replaced it afterwards.
    await expect(page.getByTestId("preview-method")).toBeVisible();
    await expect(page.getByTestId("param-contrast")).toHaveValue(String(P3_PARAMS.contrast));
  });
}

test("the P4 field map matches the solver's grid: extrema sit at the mode's antinodes", async ({
  page,
}) => {
  const { Lx, Ly, mode, grid } = P4_PARAMS;
  await page.goto(`/runs/${p4Run}`);
  await expect(page.getByTestId("run-page")).toHaveAttribute("data-run-status", "succeeded");
  await page.getByTestId("tab-result").click();
  await expect(page.getByTestId("viz-note")).toBeVisible({ timeout: 60_000 });
  const plot = page.getByTestId("viz-field-plot");
  await expect(plot).toHaveAttribute("data-ready", "true");
  await page.getByTestId("viz-field-data").getByRole("button").click();
  const table = page.getByTestId("viz-field-table");
  const statValue = async (name: RegExp): Promise<string> =>
    (await table.getByRole("row", { name }).getByRole("cell").last().textContent())?.trim() ?? "";

  // Grid of the drawn field: (nx + 1)·(ny + 1) cells with ny = round(nx·Ly/Lx) — nx is the adaptive final grid.
  const cells = Number((await statValue(/Комірок|Cells/)).replace(/\D/g, ""));
  let nx = 0;
  for (let n = 8; n <= 4096 && nx === 0; n++) {
    if ((n + 1) * (Math.max(2, Math.round((n * Ly) / Lx)) + 1) === cells) nx = n;
  }
  expect(nx, `no grid has ${cells} cells`).toBeGreaterThanOrEqual(grid / 2);
  const ny = Math.max(2, Math.round((nx * Ly) / Lx));

  // sin(mπx/Lx)·sin(nπy/Ly) has its extrema (of either sign) at x = (2k+1)/(2m)·Lx and y = (2l+1)/(2n)·Ly, and the
  // discrete mode is an exact eigenvector, so a correctly oriented map peaks within one cell of such a point. A transposed
  // or scrambled map reports positions that are not antinodes (x would be read along y's 24 cells, and so on).
  const xs = Array.from({ length: mode.m }, (_, k) => ((2 * k + 1) / (2 * mode.m)) * Lx);
  const ys = Array.from({ length: mode.n }, (_, l) => ((2 * l + 1) / (2 * mode.n)) * Ly);
  const near = (v: number, set: number[], tol: number) => set.some((a) => Math.abs(a - v) <= tol);
  for (const name of [
    /Положення максимуму|Position of the maximum/,
    /Положення мінімуму|Position of the minimum/,
  ]) {
    const [x, y] = (await statValue(name))
      .split(";")
      .map((s) => Number(s.trim().replace(",", ".")));
    expect(near(x as number, xs, (1.01 * Lx) / nx), `x = ${x} of "${name}"`).toBe(true);
    expect(near(y as number, ys, (1.01 * Ly) / ny), `y = ${y} of "${name}"`).toBe(true);
  }
});

test("an invalid number list blocks starting and is never submitted as the old valid value (P4 report times)", async ({
  page,
}) => {
  await page.goto("/new?problem=P4");
  const times = page.getByTestId("param-times");
  const start = page.getByTestId("start-run");
  await expect(times).toBeVisible();
  await expect(start).toBeEnabled();
  const hint = page.getByTestId("start-hint");

  for (const bad of ["0.1, typo", "", " , ", "0.1; 1e999"]) {
    await times.fill(bad);
    await expect(start, JSON.stringify(bad)).toBeDisabled();
    await expect(hint).toContainText("Виправте підсвічене поле");
    await expect(times).toHaveAttribute("aria-invalid", "true");
  }

  // Fixing the text re-enables the button, and exactly what is shown is what is sent.
  await times.fill("0.05, 0.1");
  await expect(start).toBeEnabled();
  await expect(hint).not.toContainText("Виправте підсвічене поле");
  const posted = page.waitForRequest((r) => r.url().endsWith("/api/runs") && r.method() === "POST");
  await start.click();
  const body = (await (await posted).postDataJSON()) as { spec: { params: { times: number[] } } };
  expect(body.spec.params.times).toEqual([0.05, 0.1]);
  await expect(page).toHaveURL(/\/runs\/[0-9a-f-]{36}$/);
});

test("switching problem clears the invalid-field block", async ({ page }) => {
  await page.goto("/new?problem=P4");
  await page.getByTestId("param-times").fill("typo");
  await expect(page.getByTestId("start-run")).toBeDisabled();
  await page.getByRole("radio", { name: /P1/ }).check();
  await expect(page.getByTestId("preview-method")).toBeVisible();
  await expect(page.getByTestId("start-run")).toBeEnabled();
});
