import AxeBuilder from "@axe-core/playwright";
import { expect, test } from "@playwright/test";
import { HEAVY, isLocalBase } from "./run-helpers.ts";

// Heavy / dev-only: skipped unless the base URL is a local dev server (production runs the smoke suite).
test.skip(!isLocalBase, HEAVY);

const REPO = "https://github.com/Reidond/AdaptiveModelingSystem";
const MODULES = [
  "Problem Analyzer",
  "Complexity Estimator",
  "ML Predictor",
  "Decision Engine",
  "RL Controller",
  "Scheduler",
  "Execution Engine",
  "Resource Manager",
  "Result Aggregator",
  "System Monitor",
  "Knowledge Base",
];

test("the architecture diagram is an accessible SVG with the layers, modules and feedback arrows", async ({
  page,
}) => {
  await page.goto("/about");
  const diagram = page.getByRole("img", { name: "Діаграма багатошарової архітектури системи" });
  await expect(diagram).toBeVisible();
  await expect(diagram).toHaveAttribute("aria-labelledby", "arch-title arch-desc");
  await expect(page.locator("#arch-desc")).toContainText("E → S′");
  await expect(page.locator("#arch-desc")).toContainText("E → U′");

  // the picture itself carries the module names (split over two lines in the boxes) and both feedback arrows
  const drawn = ((await diagram.textContent()) ?? "").replace(/\s+/g, "");
  for (const name of MODULES) expect(drawn, name).toContain(name.replace(/\s+/g, ""));
  expect(drawn).toContain("E→S′");
  expect(drawn).toContain("E→U′");
  for (const layer of ["UI", "Core", "AI", "Compute", "Storage"]) expect(drawn).toContain(layer);

  // the same facts as text (screen readers, small screens)
  const text = page.getByTestId("architecture-text");
  for (const name of MODULES) await expect(text).toContainText(name);
  await expect(text).toContainText("E → S′");
  await expect(text).toContainText("E → U′");

  // the diagram is not a fixed picture: it follows the theme tokens
  const fills = await diagram.evaluate((svg) =>
    Array.from(svg.querySelectorAll("rect"))
      .slice(0, 3)
      .map((r) => getComputedStyle(r).fill),
  );
  expect(new Set(fills).size).toBeGreaterThan(0);
  await page.getByRole("button", { name: "Темна тема" }).click();
  const darkFill = await diagram.evaluate(
    (svg) => getComputedStyle(svg.querySelector("rect") as Element).fill,
  );
  expect(darkFill).not.toBe(fills[0]);
});

test("the Cloudflare mapping table lists the thesis components and their implementation", async ({
  page,
}) => {
  await page.goto("/about");
  const rows = page.getByTestId("mapping-row");
  await expect(rows).toHaveCount(8);
  const table = page.getByTestId("mapping-table");
  await expect(table.getByRole("columnheader")).toHaveText(["Компонент дисертації", "Реалізація"]);
  await expect(rows.filter({ hasText: "L_UI (Streamlit)" })).toContainText("React SPA");
  await expect(rows.filter({ hasText: "L_Storage (SQLite)" })).toContainText("D1");
  await expect(rows.filter({ hasText: "L_Storage (SQLite)" })).toContainText("R2");
  await expect(rows.filter({ hasText: "«Кластер»" })).toContainText("Durable Object");
  await expect(rows.filter({ hasText: "«GPU»" })).toContainText("н/д");

  await page
    .getByRole("group", { name: "Мова інтерфейсу" })
    .getByRole("button", { name: "English" })
    .click();
  await expect(table.getByRole("columnheader")).toHaveText(["Thesis component", "Implementation"]);
  await expect(rows.filter({ hasText: "L_UI (Streamlit)" })).toContainText(
    "React SPA served by the Worker",
  );
  await expect(rows.filter({ hasText: "“GPU”" })).toContainText("no numbers are made up");
});

test("source links point at the repository and its documents and open in a new tab", async ({
  page,
}) => {
  await page.goto("/about");
  const expected: Record<string, string> = {
    repo: REPO,
    spec: `${REPO}/blob/main/docs/SPEC.md`,
    plan: `${REPO}/blob/main/docs/PLAN.md`,
    platform: `${REPO}/blob/main/docs/PLATFORM.md`,
    ml: `${REPO}/blob/main/docs/ML.md`,
    deviations: `${REPO}/blob/main/docs/DEVIATIONS.md`,
  };
  for (const [id, href] of Object.entries(expected)) {
    const link = page.getByTestId(`src-${id}`);
    await expect(link, id).toHaveAttribute("href", href);
    await expect(link, id).toHaveAttribute("target", "_blank");
    await expect(link, id).toHaveAttribute("rel", /noreferrer/);
  }
});

test("the page names the product in both languages and keeps the summary, pipeline and honesty note", async ({
  page,
}) => {
  await page.goto("/about");
  const name = page.getByTestId("about-name");
  await expect(name).toContainText("Інтелектуальна система адаптивного чисельного моделювання");
  await expect(name).toContainText("Intelligent Adaptive Numerical Modeling System");
  await expect(page.getByTestId("about-summary")).toContainText("C(X)");
  await expect(page.getByTestId("pipeline").getByRole("listitem")).toHaveCount(7);
  await expect(page.getByText("Усі числа в системі обчислюються")).toBeVisible();
});

test("language and theme persist, and a phone viewport has no horizontal page scroll", async ({
  page,
}) => {
  await page.emulateMedia({ colorScheme: "light" });
  await page.goto("/about");
  await page
    .getByRole("group", { name: "Мова інтерфейсу" })
    .getByRole("button", { name: "English" })
    .click();
  await expect(
    page.getByRole("heading", { level: 2, name: "Architecture: layers and modules" }),
  ).toBeVisible();
  await page.getByRole("button", { name: "Dark theme" }).click();
  await page.reload();
  await expect(page.locator("html")).toHaveClass(/dark/);
  await expect(page.getByRole("heading", { level: 1 })).toHaveText("About");
  await expect(
    page.getByRole("img", { name: "Diagram of the layered architecture of the system" }),
  ).toBeVisible();

  await page.setViewportSize({ width: 375, height: 800 });
  await page.goto("/about");
  await expect(page.getByTestId("architecture")).toBeVisible();
  const overflow = await page.evaluate(
    () => document.documentElement.scrollWidth - window.innerWidth,
  );
  expect(overflow, "horizontal overflow on /about").toBeLessThanOrEqual(0);
  // the diagram keeps a readable minimum size and scrolls inside its own container instead
  const scroller = page.getByRole("region", { name: "Architecture diagram (scrollable)" });
  expect(await scroller.evaluate((el) => el.scrollWidth - el.clientWidth)).toBeGreaterThan(0);
  const svgWidth = await page
    .getByTestId("architecture")
    .evaluate((el) => el.getBoundingClientRect().width);
  expect(svgWidth).toBeGreaterThanOrEqual(560);
});

test("no console errors on the page (missing translation keys)", async ({ page }) => {
  const errors: string[] = [];
  page.on("console", (m) => {
    if (m.type() === "error") errors.push(m.text());
  });
  page.on("pageerror", (e) => errors.push(e.message));
  for (const lang of ["uk", "en"]) {
    await page.addInitScript((l) => localStorage.setItem("ams.lang", l), lang);
    await page.goto("/about");
    await expect(page.getByTestId("architecture")).toBeVisible();
    await expect(page.getByTestId("mapping-row")).toHaveCount(8);
  }
  expect(errors).toEqual([]);
});

for (const scheme of ["light", "dark"] as const) {
  for (const lang of ["uk", "en"] as const) {
    test(`no serious accessibility violations (${scheme}, ${lang})`, async ({ page }) => {
      await page.emulateMedia({ colorScheme: scheme });
      await page.addInitScript(
        (prefs) => {
          localStorage.setItem("ams.lang", prefs.lang);
          localStorage.setItem("ams.theme", prefs.scheme);
        },
        { lang, scheme },
      );
      await page.goto("/about");
      await expect(page.getByTestId("architecture")).toBeVisible();
      const results = await new AxeBuilder({ page })
        .withTags(["wcag2a", "wcag2aa", "wcag21aa"])
        .analyze();
      const serious = results.violations.filter(
        (v) => v.impact === "serious" || v.impact === "critical",
      );
      expect(
        serious.map((v) => `/about: ${v.id} (${v.nodes.length}) ${v.help}`),
        "axe violations on /about",
      ).toEqual([]);
    });
  }
}
