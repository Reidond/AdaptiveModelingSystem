import path from "node:path";
import { expect, type Page, test } from "@playwright/test";
import { seedRun } from "./run-helpers.ts";

/**
 * Screenshots of every screen for the PR description. Opt-in (`SCREENS=1 pnpm e2e e2e/screens.spec.ts`);
 * images go to `screenshots/` (git-ignored, attached to the PR with `gh pr edit --attach`, never committed).
 */
test.skip(!process.env.SCREENS, "set SCREENS=1 to capture screenshots");
test.describe.configure({ mode: "default" });
test.setTimeout(480_000);

const OUT = process.env.SCREENS_DIR ?? path.join(import.meta.dirname, "..", "screenshots");

let p1 = "";
let p5 = "";
let demo = "";

test.beforeAll(async ({ request }) => {
  p1 = await seedRun(request, {
    spec: { problem: "P1", tolerance: 0.02 },
    options: { maxIterations: 5 },
  });
  p5 = await seedRun(request, {
    spec: { problem: "P5", tolerance: 0.01 },
    options: { maxIterations: 3 },
  });
  const fixtures = (await (await request.get("/api/meta/fixtures")).json()) as Record<
    string,
    Record<string, unknown>
  >;
  demo = await seedRun(request, {
    spec: fixtures["thesis-dashboard-example"] as Record<string, unknown>,
    options: { solver: "demo", maxIterations: 6 },
    title: "Thesis dashboard example (Д1)",
  });
});

/** Waits until the page has stopped loading data and every chart has rendered. */
async function settle(page: Page) {
  await expect(page.getByRole("heading", { level: 1 })).toBeVisible();
  await page.waitForLoadState("load");
  await expect(page.locator('[data-ready="false"]')).toHaveCount(0, { timeout: 60_000 });
  await expect(page.locator(".ams-skeleton")).toHaveCount(0, { timeout: 60_000 });
}

async function shot(page: Page, name: string) {
  await settle(page);
  await page.screenshot({ path: path.join(OUT, `${name}.png`), fullPage: true });
}

async function desktopLightUk(page: Page) {
  await page.setViewportSize({ width: 1280, height: 900 });
  await page.emulateMedia({ colorScheme: "light", reducedMotion: "reduce" });
  await page.addInitScript(() => {
    localStorage.setItem("ams.lang", "uk");
    localStorage.setItem("ams.theme", "light");
  });
}

test("desktop, light, Ukrainian: dashboard, new task, run", async ({ page }) => {
  await desktopLightUk(page);

  await page.goto(`/?run=${demo}`);
  await shot(page, "01-dashboard");

  await page.goto("/new");
  await expect(page.getByTestId("preview-method")).toBeVisible();
  await page.getByTestId("candidates-disclosure").getByRole("button").click();
  await shot(page, "02-new-task-p1");
  await page.getByRole("radio", { name: /P5/ }).check();
  await expect(page.getByTestId("preview-method")).toHaveText(/TMM/);
  await shot(page, "03-new-task-p5");

  await page.goto(`/runs/${demo}`);
  await shot(page, "04-run-monitoring");
  // An edge run: its time is not measurable in a Worker, so the card and the Д3 chart show the work.
  await page.goto(`/runs/${p1}`);
  await shot(page, "04b-run-edge-work");
  await page.goto(`/runs/${demo}`);
  await page.getByTestId("tab-decomposition").click();
  await shot(page, "05-run-decomposition");
  await page.getByTestId("tab-history").click();
  await shot(page, "06-run-history");
  await page.getByTestId("tab-events").click();
  await shot(page, "07-run-events");
  await page.goto(`/runs/${p1}`);
  await page.getByTestId("tab-result").click();
  await expect(page.getByTestId("viz-note")).toBeVisible({ timeout: 60_000 });
  await shot(page, "08-run-result-p1");
  await page.goto(`/runs/${p5}`);
  await page.getByTestId("tab-result").click();
  await expect(page.getByTestId("viz-note")).toBeVisible({ timeout: 60_000 });
  await shot(page, "09-run-result-p5");
});

test("desktop, light, Ukrainian: experiments", async ({ page }) => {
  await desktopLightUk(page);
  await page.goto("/experiments");
  await shot(page, "10-experiments");
  for (const id of ["t4.1", "t4.3", "t4.4", "t4.6", "optics", "scaling"]) {
    await page.goto(`/experiments/${id}`);
    await shot(page, `11-experiment-${id}`);
  }
});

test("desktop, light, Ukrainian: knowledge base, ML/RL, about", async ({ page }) => {
  await desktopLightUk(page);
  await page.goto("/knowledge-base");
  await shot(page, "12-knowledge-base");
  await page.getByRole("link", { name: /kb-/ }).first().click();
  await shot(page, "13-kb-record");
  await page.goto("/ml-rl");
  await shot(page, "14-ml-rl");
  await page.goto("/about");
  await shot(page, "15-about");
});

test("dark, English", async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 900 });
  await page.emulateMedia({ colorScheme: "dark", reducedMotion: "reduce" });
  await page.addInitScript(() => {
    localStorage.setItem("ams.lang", "en");
    localStorage.setItem("ams.theme", "dark");
  });
  await page.goto(`/?run=${p5}`);
  await shot(page, "20-dashboard-dark-en");
  await page.goto(`/runs/${demo}`);
  await page.getByTestId("tab-decomposition").click();
  await shot(page, "21-run-decomposition-dark-en");
  await page.goto("/new");
  await expect(page.getByTestId("preview-method")).toBeVisible();
  await shot(page, "22-new-task-dark-en");
});

test("phone, 375 px", async ({ page }) => {
  await page.setViewportSize({ width: 375, height: 800 });
  await page.emulateMedia({ colorScheme: "light", reducedMotion: "reduce" });
  await page.addInitScript(() => localStorage.setItem("ams.lang", "uk"));
  await page.goto(`/?run=${p1}`);
  await shot(page, "30-dashboard-375");
  await page.goto("/new");
  await expect(page.getByTestId("preview-method")).toBeVisible();
  await shot(page, "31-new-task-375");
  await page.goto(`/runs/${demo}`);
  await shot(page, "32-run-375");
});
