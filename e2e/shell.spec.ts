import { expect, type Page, test } from "@playwright/test";
import { HEAVY, isLocalBase } from "./run-helpers.ts";

// Heavy / dev-only: skipped unless the base URL is a local dev server (production runs the smoke suite).
test.skip(!isLocalBase, HEAVY);

const PRODUCT_UK = "Інтелектуальна система адаптивного чисельного моделювання";
const PRODUCT_EN = "Intelligent Adaptive Numerical Modeling System";

const NAV_UK = ["Панель", "Нова задача", "Експерименти", "База знань", "ML/RL", "Про систему"];
const NAV_EN = ["Dashboard", "New task", "Experiments", "Knowledge base", "ML/RL", "About"];

test.describe("shell", () => {
  test("loads in Ukrainian with the product name, nav and status control", async ({ page }) => {
    await page.goto("/");
    await expect(page).toHaveTitle(/AMS/);
    await expect(page.locator("html")).toHaveAttribute("lang", "uk");
    await expect(page.getByRole("banner").getByText(PRODUCT_UK)).toBeVisible();

    const nav = page.getByRole("navigation", { name: "Головна навігація" });
    await expect(nav.getByRole("link")).toHaveText(NAV_UK);
    await expect(nav.getByRole("link", { name: "Панель" })).toHaveAttribute("aria-current", "page");

    await expect(
      page.getByRole("banner").getByRole("button", { name: /Стан системи/ }),
    ).toBeVisible();
    // The version/status footer is gone: its information lives in the header's status card.
    await expect(page.getByRole("contentinfo")).toHaveCount(0);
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
    await page.getByRole("button", { name: /System status/ }).click();
    await expect(page.getByRole("dialog", { name: "System status" })).toContainText("Version");
    await page.keyboard.press("Escape");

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

type Health = {
  version: string;
  gitSha: string;
  mode: string;
  bindings: Record<string, { status: string; latencyMs?: number; error?: string }>;
};

const apiDown = { status: 500, json: { error: { code: "x", message: "down" } } };

/** The header's status trigger (its accessible name is "Стан системи: <state>"). */
const statusTrigger = (page: Page) => page.getByTestId("status-trigger");

/** Opens the status card and returns it (a dialog named by its title). */
async function openStatus(page: Page) {
  await statusTrigger(page).click();
  const card = page.getByRole("dialog", { name: "Стан системи" });
  await expect(card).toBeVisible();
  return card;
}

test.describe("system status popover", () => {
  for (const width of [375, 1024, 1440]) {
    test(`the trigger and the opened card fit the viewport at ${width} px`, async ({ page }) => {
      await page.setViewportSize({ width, height: 800 });
      await page.goto("/");
      const trigger = page.getByRole("banner").getByRole("button", { name: /Стан системи/ });
      await expect(trigger).toBeVisible();
      await expect(trigger).toHaveAttribute("data-status", "ok");

      const inside = async (locator: ReturnType<Page["locator"]>, what: string) => {
        const box = await locator.boundingBox();
        expect(box, what).not.toBeNull();
        expect(box?.x ?? -1, `${what} left edge`).toBeGreaterThanOrEqual(0);
        expect((box?.x ?? 0) + (box?.width ?? 0), `${what} right edge`).toBeLessThanOrEqual(width);
      };
      await inside(trigger, "trigger");

      await trigger.click();
      const card = page.getByRole("dialog", { name: "Стан системи" });
      await expect(card).toBeVisible();
      await inside(card, "card");

      const overflow = await page.evaluate(
        () => document.documentElement.scrollWidth - window.innerWidth,
      );
      expect(overflow, "horizontal page overflow").toBeLessThanOrEqual(0);
    });
  }

  test("shows version, git sha, mode and the three live bindings from /api/health", async ({
    page,
  }) => {
    await page.goto("/");
    const health = (await (await page.request.get("/api/health")).json()) as Health;
    await expect(statusTrigger(page)).toHaveAttribute("data-status", "ok");

    const card = await openStatus(page);
    await expect(card.getByTestId("app-version")).toHaveText(health.version);
    await expect(card.getByTestId("git-sha")).toHaveText(health.gitSha);
    await expect(card.getByTestId("app-mode")).toHaveText(health.mode);
    for (const id of ["db", "blobs", "runs"]) {
      const row = card.getByTestId(`binding-${id}`);
      await expect(row).toHaveAttribute("data-status", "ok");
      await expect(row).toContainText("ок");
      await expect(row.getByTestId(`binding-${id}-latency`)).toHaveText(/·\s*\d+ мс/);
    }
    await expect(card.getByTestId("status-summary")).toContainText("Усі сервіси працюють");
    await expect(card.getByText("D1", { exact: true })).toBeVisible();
    await expect(card.getByText("R2", { exact: true })).toBeVisible();
    await expect(card.getByText("Durable Object", { exact: true })).toBeVisible();
  });

  test("reports an error state when the API is unavailable", async ({ page }) => {
    await page.route("**/api/health", (route) => route.fulfill(apiDown));
    await page.goto("/");
    await expect(statusTrigger(page)).toHaveAttribute("data-status", "error");
    await expect(statusTrigger(page)).toHaveAccessibleName("Стан системи: помилка");

    const card = await openStatus(page);
    await expect(card.getByTestId("status-summary")).toContainText("API недоступне");
    for (const id of ["db", "blobs", "runs"]) {
      await expect(card.getByTestId(`binding-${id}`)).toHaveAttribute("data-status", "error");
    }
    await expect(card.getByTestId("app-version")).toHaveText("—");
  });

  test("shows the error text of one failed binding while the others stay ok", async ({ page }) => {
    const real = (await (await page.request.get("/api/health")).json()) as Health;
    await page.route("**/api/health", (route) =>
      route.fulfill({
        json: {
          ...real,
          ok: false,
          bindings: {
            ...real.bindings,
            blobs: { status: "error", error: "R2 bucket unreachable" },
          },
        },
      }),
    );
    await page.goto("/");
    await expect(statusTrigger(page)).toHaveAttribute("data-status", "error");

    const card = await openStatus(page);
    await expect(card.getByTestId("status-summary")).toContainText("Є несправні сервіси");
    await expect(card.getByTestId("binding-blobs")).toHaveAttribute("data-status", "error");
    await expect(card.getByTestId("binding-blobs-error")).toHaveText("R2 bucket unreachable");
    await expect(card.getByTestId("binding-db")).toHaveAttribute("data-status", "ok");
    await expect(card.getByTestId("binding-runs")).toHaveAttribute("data-status", "ok");
    // The API itself answered, so the version is still known.
    await expect(card.getByTestId("app-version")).toHaveText(real.version);
  });

  test("Esc closes the card and returns focus to the trigger (keyboard open)", async ({ page }) => {
    await page.goto("/");
    await expect(statusTrigger(page)).toHaveAttribute("data-status", "ok");
    await statusTrigger(page).focus();
    await page.keyboard.press("Enter");
    const card = page.getByRole("dialog", { name: "Стан системи" });
    await expect(card).toBeVisible();

    await page.keyboard.press("Escape");
    await expect(card).toBeHidden();
    await expect(statusTrigger(page)).toBeFocused();
  });

  test("Esc after a pointer open also restores focus; a press outside closes it too", async ({
    page,
  }) => {
    await page.goto("/");
    const card = await openStatus(page);
    await page.keyboard.press("Escape");
    await expect(card).toBeHidden();
    await expect(statusTrigger(page)).toBeFocused();

    await openStatus(page);
    await page.getByRole("heading", { level: 1 }).click();
    await expect(card).toBeHidden();
  });

  test("refetches /api/health every time it opens", async ({ page }) => {
    let calls = 0;
    page.on("request", (r) => {
      if (new URL(r.url()).pathname === "/api/health") calls++;
    });
    await page.goto("/");
    await expect(statusTrigger(page)).toHaveAttribute("data-status", "ok");
    for (let i = 1; i <= 2; i++) {
      const before = calls;
      await openStatus(page);
      await expect.poll(() => calls, `request on open #${i}`).toBeGreaterThan(before);
      await page.keyboard.press("Escape");
      await expect(page.getByRole("dialog", { name: "Стан системи" })).toBeHidden();
    }
  });

  test("announces a failure that appears while the card is open (30 s poll)", async ({ page }) => {
    await page.clock.install();
    await page.goto("/");
    await expect(statusTrigger(page)).toHaveAttribute("data-status", "ok");
    const card = await openStatus(page);
    const summary = card.getByTestId("status-summary");
    // A polite live region: its text changing is what assistive technology announces.
    await expect(summary).toHaveAttribute("role", "status");
    await expect(summary).toHaveAttribute("aria-live", "polite");
    await expect(summary).toContainText("Усі сервіси працюють");

    await page.route("**/api/health", (route) => route.fulfill(apiDown));
    await page.clock.fastForward(31_000);
    await expect
      .poll(async () => {
        await page.clock.fastForward(1_500); // the failed request is retried once after a delay
        return summary.textContent();
      })
      .toContain("API недоступне");
    await expect(statusTrigger(page)).toHaveAttribute("data-status", "error");
  });

  test("with reduced motion the card's transitions are effectively instant", async ({ page }) => {
    await page.emulateMedia({ reducedMotion: "reduce" });
    await page.goto("/");
    await expect(statusTrigger(page)).toHaveAttribute("data-status", "ok");
    const card = await openStatus(page);
    const seconds = await card.evaluate((el) =>
      Number.parseFloat(getComputedStyle(el).transitionDuration.split(",")[0] ?? "1"),
    );
    expect(seconds).toBeLessThan(0.001);
  });

  test.describe("touch", () => {
    test.use({ hasTouch: true, viewport: { width: 375, height: 800 } });

    test("a tap opens the card and a tap outside closes it", async ({ page }) => {
      await page.goto("/");
      await expect(statusTrigger(page)).toHaveAttribute("data-status", "ok");
      await statusTrigger(page).tap();
      const card = page.getByRole("dialog", { name: "Стан системи" });
      await expect(card).toBeVisible();
      await expect(card.getByTestId("binding-db")).toHaveAttribute("data-status", "ok");

      // On a phone the card covers the page heading: tap on the empty page area below it.
      await page.touchscreen.tap(187, 780);
      await expect(card).toBeHidden();
    });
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
