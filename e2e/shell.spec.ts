import { expect, test } from "@playwright/test";
import { HEAVY, isLocalBase } from "./run-helpers.ts";

// Heavy / dev-only: skipped unless the base URL is a local dev server (production runs the smoke suite).
test.skip(!isLocalBase, HEAVY);

const PRODUCT_UK = "Інтелектуальна система адаптивного чисельного моделювання";
const PRODUCT_EN = "Intelligent Adaptive Numerical Modeling System";

const NAV_UK = ["Панель", "Нова задача", "Експерименти", "База знань", "ML/RL", "Про систему"];
const NAV_EN = ["Dashboard", "New task", "Experiments", "Knowledge base", "ML/RL", "About"];

test.describe("shell", () => {
  test("loads in Ukrainian with the product name, nav and footer", async ({ page }) => {
    await page.goto("/");
    await expect(page).toHaveTitle(/AMS/);
    await expect(page.locator("html")).toHaveAttribute("lang", "uk");
    await expect(page.getByRole("banner").getByText(PRODUCT_UK)).toBeVisible();

    const nav = page.getByRole("navigation", { name: "Головна навігація" });
    await expect(nav.getByRole("link")).toHaveText(NAV_UK);
    await expect(nav.getByRole("link", { name: "Панель" })).toHaveAttribute("aria-current", "page");

    await expect(page.getByRole("contentinfo")).toBeVisible();
  });

  test("navigation switches pages and keeps the URL in sync", async ({ page }) => {
    await page.goto("/");
    const nav = page.getByRole("navigation", { name: "Головна навігація" });
    const pages: [string, string, string][] = [
      ["Нова задача", "/new", "Нова задача"],
      ["Експерименти", "/experiments", "Експерименти"],
      ["База знань", "/knowledge-base", "База знань"],
      ["ML/RL", "/ml-rl", "ML/RL"],
      ["Про систему", "/about", "Про систему"],
      ["Панель", "/", "Панель"],
    ];
    for (const [link, url, heading] of pages) {
      await nav.getByRole("link", { name: link }).click();
      await expect(page).toHaveURL(new RegExp(`${url === "/" ? "/$" : url}$`));
      await expect(page.getByRole("heading", { level: 1 })).toHaveText(heading);
      await expect(nav.getByRole("link", { name: link })).toHaveAttribute("aria-current", "page");
    }
  });

  test("deep links work (SPA fallback) and unknown routes return to the dashboard", async ({
    page,
  }) => {
    await page.goto("/about");
    await expect(page.getByRole("heading", { level: 1 })).toHaveText("Про систему");
    await page.goto("/no/such/page");
    await expect(page).toHaveURL(/\/$/);
    await expect(page.getByRole("heading", { level: 1 })).toHaveText("Панель");
  });

  test("About page shows the summary and the pipeline X → C(X) → S → U → Z → E → K", async ({
    page,
  }) => {
    await page.goto("/about");
    await expect(page.getByTestId("about-summary")).toContainText("C(X)");
    const steps = page.getByTestId("pipeline").getByRole("listitem");
    await expect(steps).toHaveCount(7);
    const text = (await steps.allTextContents()).map((s) => s.trim());
    const symbols = ["X", "C(X)", "S", "U", "Z", "E", "K"];
    for (const [i, sym] of symbols.entries()) {
      expect(text[i]?.startsWith(sym), `step ${i}: ${text[i]}`).toBe(true);
    }
  });
});

test.describe("language", () => {
  test("toggle switches every shell string and persists across reload", async ({ page }) => {
    await page.goto("/");
    const toggle = page.getByRole("group", { name: "Мова інтерфейсу" });
    await expect(toggle.getByRole("button", { name: "Українська" })).toHaveAttribute(
      "aria-pressed",
      "true",
    );

    await toggle.getByRole("button", { name: "English" }).click();
    await expect(page.locator("html")).toHaveAttribute("lang", "en");
    await expect(page.getByRole("banner").getByText(PRODUCT_EN)).toBeVisible();
    const nav = page.getByRole("navigation", { name: "Main navigation" });
    await expect(nav.getByRole("link")).toHaveText(NAV_EN);
    await expect(page.getByRole("heading", { level: 1 })).toHaveText("Dashboard");
    await expect(page.getByRole("contentinfo")).toContainText("Version");

    await page.reload();
    await expect(page.locator("html")).toHaveAttribute("lang", "en");
    await expect(page.getByRole("banner").getByText(PRODUCT_EN)).toBeVisible();
    await expect(
      page.getByRole("navigation", { name: "Main navigation" }).getByRole("link"),
    ).toHaveText(NAV_EN);

    // The choice also survives client-side navigation and a fresh deep link.
    await page.goto("/about");
    await expect(page.getByRole("heading", { level: 1 })).toHaveText("About");

    await page
      .getByRole("group", { name: "Interface language" })
      .getByRole("button", { name: "Українська" })
      .click();
    await expect(page.locator("html")).toHaveAttribute("lang", "uk");
    await page.reload();
    await expect(page.getByRole("heading", { level: 1 })).toHaveText("Про систему");
  });
});

test.describe("footer", () => {
  test("shows version, git sha and live binding status from /api/health", async ({ page }) => {
    await page.goto("/");
    const health = await (await page.request.get("/api/health")).json();

    await expect(page.getByTestId("app-version")).toHaveText(health.version);
    await expect(page.getByTestId("git-sha")).toHaveText(health.gitSha);
    for (const id of ["db", "blobs", "runs"]) {
      const chip = page.getByTestId(`binding-${id}`);
      await expect(chip).toHaveAttribute("data-status", "ok");
      await expect(chip).toContainText("ок");
    }
  });

  test("reports an error state when the API is unavailable", async ({ page }) => {
    await page.route("**/api/health", (route) =>
      route.fulfill({ status: 500, json: { error: { code: "x", message: "down" } } }),
    );
    await page.goto("/");
    await expect(page.getByTestId("binding-db")).toHaveAttribute("data-status", "error");
    await expect(page.getByRole("contentinfo")).toContainText("API недоступне");
  });
});

test.describe("new task", () => {
  test("lists the catalog and previews a default spec validated on the server", async ({
    page,
  }) => {
    await page.goto("/new");
    const radios = page.getByTestId("problem-picker").getByRole("radio");
    await expect(radios).toHaveCount(6);
    await page.getByRole("radio", { name: /P4/ }).check();
    await expect(page.getByTestId("problem-info")).toContainText("Вимірність: 2D");
    // The server analysed the normalized default spec: complexity, tier and the chosen method.
    await expect(page.getByTestId("preview-c")).toHaveText(/0[,.]\d{3}/);
    await expect(page.getByTestId("preview-method")).toHaveText(/FDTD|FDM/);
  });
});

test.describe("theme", () => {
  test("toggle switches between light and dark and persists", async ({ page }) => {
    await page.emulateMedia({ colorScheme: "light" });
    await page.goto("/");
    const html = page.locator("html");
    await expect(html).not.toHaveClass(/dark/);
    await page.getByRole("button", { name: "Темна тема" }).click();
    await expect(html).toHaveClass(/dark/);
    await page.reload();
    await expect(html).toHaveClass(/dark/);
    await page.getByRole("button", { name: "Світла тема" }).click();
    await expect(html).not.toHaveClass(/dark/);
  });
});

test.describe("responsive", () => {
  test("fits a phone viewport without horizontal page scroll", async ({ page }) => {
    await page.setViewportSize({ width: 375, height: 800 });
    for (const route of ["/", "/new", "/about"]) {
      await page.goto(route);
      await expect(page.getByRole("heading", { level: 1 })).toBeVisible();
      const overflow = await page.evaluate(
        () => document.documentElement.scrollWidth - window.innerWidth,
      );
      expect(overflow, `horizontal overflow on ${route}`).toBeLessThanOrEqual(0);
    }
  });
});
