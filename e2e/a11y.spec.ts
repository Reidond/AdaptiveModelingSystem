import AxeBuilder from "@axe-core/playwright";
import { type APIRequestContext, expect, type Locator, type Page, test } from "@playwright/test";
import { createRun, isLocalBase, latestRunId, waitForRun } from "./run-helpers.ts";

/**
 * Accessibility: axe (WCAG 2.0/2.1 A + AA) on the main pages in both languages and colour schemes — no serious or
 * critical violation — and keyboard-only journeys through the navigation, the New-task form and the run tabs.
 * Read-only, so it also runs against the production URL (`E2E_BASE_URL=https://ams.sands.red pnpm e2e`).
 */

const ROUTES = ["/", "/new", "/experiments", "/knowledge-base", "/ml-rl", "/about"];
const TAGS = ["wcag2a", "wcag2aa", "wcag21a", "wcag21aa"];

type Lang = "uk" | "en";
type Scheme = "light" | "dark";

/** A run to look at: the newest of the deployment; a fresh local database gets one small P1 run. */
async function someRun(request: APIRequestContext): Promise<string | undefined> {
  const existing = await latestRunId(request);
  if (existing || !isLocalBase) return existing;
  const id = await createRun(request, { spec: { problem: "P1", tolerance: 0.02 } });
  await waitForRun(request, id);
  return id;
}

async function someKbRecord(request: APIRequestContext): Promise<string | undefined> {
  const res = await request.get("/api/kb?limit=1");
  if (!res.ok()) return undefined;
  return ((await res.json()) as { records?: { id: string }[] }).records?.[0]?.id;
}

async function prefer(page: Page, lang: Lang, scheme: Scheme) {
  await page.emulateMedia({ colorScheme: scheme });
  await page.addInitScript(
    (prefs) => {
      localStorage.setItem("ams.lang", prefs.lang);
      localStorage.setItem("ams.theme", prefs.scheme);
    },
    { lang, scheme },
  );
}

/** Waits for finite animations (route fade-in, tab indicator): axe must not read colours mid-transition. */
async function settle(page: Page) {
  await page.evaluate(() =>
    Promise.all(
      document
        .getAnimations()
        .filter((a) => a.effect?.getComputedTiming().iterations !== Number.POSITIVE_INFINITY)
        .map((a) => a.finished.catch(() => undefined)),
    ),
  );
}

async function expectNoSeriousViolations(page: Page, where: string) {
  await settle(page);
  const results = await new AxeBuilder({ page }).withTags(TAGS).analyze();
  const serious = results.violations.filter(
    (v) => v.impact === "serious" || v.impact === "critical",
  );
  expect(
    serious.map(
      (v) =>
        `${where}: ${v.id} [${v.impact}] (${v.nodes.length}) ${v.help} — ${v.nodes
          .slice(0, 3)
          .map((n) => n.target.join(" "))
          .join(", ")}`,
    ),
    `axe violations on ${where}`,
  ).toEqual([]);
}

/** A keyboard focus indicator is drawn: an outline or a ring (box-shadow) on the focused element. */
async function hasFocusIndicator(el: Locator): Promise<boolean> {
  return el.evaluate((node) => {
    // The visible control may be the element itself or the label/wrapper that reacts to :has(:focus-visible).
    for (let n: Element | null = node; n && n !== document.body; n = n.parentElement) {
      const s = getComputedStyle(n);
      const outline = s.outlineStyle !== "none" && Number.parseFloat(s.outlineWidth) > 0;
      const ring = s.boxShadow !== "none";
      if (outline || ring) return true;
      if (n.parentElement && !n.parentElement.matches("label, [role=radiogroup], fieldset")) break;
    }
    return false;
  });
}

test.describe("axe: no serious or critical violations", () => {
  test.setTimeout(180_000);

  for (const scheme of ["light", "dark"] as const) {
    for (const lang of ["uk", "en"] as const) {
      test(`main pages (${scheme}, ${lang})`, async ({ page, request }) => {
        await prefer(page, lang, scheme);
        const routes = [...ROUTES];
        const run = await someRun(request);
        if (run) routes.push(`/runs/${run}`);
        const record = await someKbRecord(request);
        if (record) routes.push(`/knowledge-base/${record}`);

        for (const route of routes) {
          await page.goto(route);
          await expect(page.getByRole("heading", { level: 1 })).toBeVisible();
          await expect(page.getByTestId("status-trigger")).not.toHaveAttribute(
            "data-status",
            "loading",
          );
          // Charts are lazy chunks: audit the page with its charts drawn.
          await page.waitForLoadState("networkidle");
          // The New-task preview is requested after a debounce: its Start button turns from disabled to enabled
          // (a colour transition) when the server's answer arrives — audit the settled state.
          if (route === "/new") await expect(page.getByTestId("start-run")).toBeEnabled();
          await expectNoSeriousViolations(page, route);
        }
      });
    }
  }

  for (const scheme of ["light", "dark"] as const) {
    for (const lang of ["uk", "en"] as const) {
      test(`system status card open (${scheme}, ${lang})`, async ({ page }) => {
        await prefer(page, lang, scheme);
        await page.goto("/about");
        const trigger = page.getByTestId("status-trigger");
        await expect(trigger).not.toHaveAttribute("data-status", "loading");
        await trigger.click();
        await expect(page.getByTestId("status-popover")).toBeVisible();
        await expect(page.getByRole("dialog")).toBeVisible();
        await expectNoSeriousViolations(page, `status card (${scheme}, ${lang})`);
      });
    }

    test(`system status card open with a failing API (${scheme}, uk)`, async ({ page }) => {
      await prefer(page, "uk", scheme);
      // The error state has its own colours (red dots, error text): audit them too. Read-only, nothing is changed.
      await page.route("**/api/health", (route) =>
        route.fulfill({ status: 500, json: { error: { code: "x", message: "down" } } }),
      );
      await page.goto("/about");
      const trigger = page.getByTestId("status-trigger");
      await expect(trigger).toHaveAttribute("data-status", "error");
      await trigger.click();
      await expect(page.getByTestId("status-summary")).toContainText("API недоступне");
      await expectNoSeriousViolations(page, `status card, API down (${scheme})`);
    });
  }

  test("every tab of the run page (uk)", async ({ page, request }) => {
    const run = await someRun(request);
    test.skip(!run, "the deployment has no run yet");
    await prefer(page, "uk", "light");
    await page.goto(`/runs/${run}`);
    await expect(page.getByTestId("run-page")).toBeVisible();
    for (const tab of ["monitoring", "decomposition", "history", "result", "events"]) {
      await page.getByTestId(`tab-${tab}`).click();
      await page.waitForLoadState("networkidle");
      await expectNoSeriousViolations(page, `run tab ${tab}`);
    }
  });
});

test.describe("keyboard", () => {
  test("the skip link moves focus to the main content", async ({ page }) => {
    await page.goto("/about");
    await expect(page.getByRole("heading", { level: 1 })).toBeVisible(); // the app has hydrated
    await page.keyboard.press("Tab");
    const skip = page.getByRole("link", { name: "Перейти до основного вмісту" });
    await expect(skip).toBeFocused();
    await page.keyboard.press("Enter");
    await expect(page.locator("main#main")).toBeFocused();
  });

  test("status card: Tab reaches the trigger (with a focus ring), Enter opens it, Esc closes it and focus returns", async ({
    page,
  }) => {
    await page.goto("/about");
    await expect(page.getByRole("heading", { level: 1 })).toBeVisible();
    const trigger = page.getByTestId("status-trigger");
    await expect(trigger).not.toHaveAttribute("data-status", "loading");

    let reached = false;
    for (let i = 0; i < 8 && !reached; i++) {
      await page.keyboard.press("Tab");
      reached = await trigger.evaluate((n) => n === document.activeElement);
    }
    expect(reached, "the status trigger is reachable by Tab").toBe(true);
    expect(await hasFocusIndicator(trigger), "focus ring on the status trigger").toBe(true);
    await expect(trigger).toHaveAttribute("aria-expanded", "false");

    await page.keyboard.press("Enter");
    const card = page.getByTestId("status-popover");
    await expect(card).toBeVisible();
    await expect(trigger).toHaveAttribute("aria-expanded", "true");
    await expect(page.getByRole("dialog")).toBeVisible();

    await page.keyboard.press("Escape");
    await expect(card).toBeHidden();
    await expect(trigger).toBeFocused();
    await expect(trigger).toHaveAttribute("aria-expanded", "false");
  });

  test("navigation: Tab walks the links in reading order, each with a focus ring; Enter follows a link", async ({
    page,
  }) => {
    await page.goto("/");
    await expect(page.getByRole("heading", { level: 1 })).toBeVisible();
    const nav = page.getByRole("navigation", { name: "Головна навігація" });
    const names = await nav.getByRole("link").allTextContents();
    expect(names).toEqual([
      "Панель",
      "Нова задача",
      "Експерименти",
      "База знань",
      "ML/RL",
      "Про систему",
    ]);

    // Forward: skip link → … → the six nav links, in order.
    const focusedName = () =>
      page.evaluate(() => document.activeElement?.textContent?.trim() ?? "");
    let reached = -1;
    for (let i = 0; i < 12 && reached < 0; i++) {
      await page.keyboard.press("Tab");
      reached = names.indexOf(await focusedName());
    }
    expect(reached, "the first nav link is reachable within a few Tab presses").toBe(0);
    for (const [i, name] of names.entries()) {
      const link = nav.getByRole("link", { name, exact: true });
      await expect(link, name).toBeFocused();
      expect(await hasFocusIndicator(link), `focus ring on "${name}"`).toBe(true);
      if (i < names.length - 1) await page.keyboard.press("Tab");
    }
    // Backward: Shift+Tab returns to the previous link.
    await page.keyboard.press("Shift+Tab");
    await expect(nav.getByRole("link", { name: "ML/RL", exact: true })).toBeFocused();
    // Enter follows the focused link and marks it as the current page.
    await page.keyboard.press("Shift+Tab");
    await page.keyboard.press("Shift+Tab");
    await expect(nav.getByRole("link", { name: "Експерименти", exact: true })).toBeFocused();
    await page.keyboard.press("Enter");
    await expect(page).toHaveURL(/\/experiments$/);
    await expect(nav.getByRole("link", { name: "Експерименти", exact: true })).toHaveAttribute(
      "aria-current",
      "page",
    );
    // Focus is not lost to <body> after a client-side navigation.
    expect(await page.evaluate(() => document.activeElement === document.body)).toBe(false);
  });

  test("new task: the whole form is operable from the keyboard and the Start button is reachable (no trap)", async ({
    page,
  }) => {
    await page.goto("/new");
    await expect(page.getByTestId("preview-method")).toBeVisible();
    const start = page.getByTestId("start-run");
    await expect(start).toBeEnabled();

    // Problem picker: a radio group — arrows move the selection (Tab stops once, on the checked radio).
    const p1 = page.getByRole("radio", { name: /P1/ });
    await p1.focus();
    await expect(p1).toBeChecked();
    const infoOfP1 = (await page.getByTestId("problem-info").textContent()) ?? "";
    expect(await hasFocusIndicator(p1), "focus ring on the problem radio").toBe(true);
    await page.keyboard.press("ArrowDown");
    const p2 = page.getByRole("radio", { name: /P2/ });
    await expect(p2).toBeFocused();
    await expect(p2).toBeChecked();
    await expect(page.getByTestId("problem-info")).not.toHaveText(infoOfP1);
    await page.keyboard.press("ArrowUp");
    await expect(p1).toBeChecked();
    await expect(page.getByTestId("preview-method")).toBeVisible();

    // A slider: ←/→ change the value by one step, Home/End jump to the ends.
    const alpha = page.getByRole("slider", { name: /.+/ }).first();
    await alpha.focus();
    const alphaValue = page.getByTestId("weight-alpha-value");
    const before = await alphaValue.textContent();
    await page.keyboard.press("End");
    const atEnd = await alphaValue.textContent();
    expect(atEnd).not.toBe(before);
    await page.keyboard.press("Home");
    expect(await alphaValue.textContent()).not.toBe(atEnd);

    // A number field: ↑/↓ step the value, and the stepper buttons are labelled.
    const budget = page.getByTestId("time-budget");
    await budget.focus();
    const was = await budget.inputValue();
    await page.keyboard.press("ArrowUp");
    expect(await budget.inputValue()).not.toBe(was);
    await expect(page.getByRole("button", { name: /Збільшити|Increase/ }).first()).toBeVisible();

    // The segmented controls are radio groups too.
    const edge = page.getByTestId("execution-mode").getByRole("radio").first();
    await edge.focus();
    await page.keyboard.press("ArrowRight");
    await expect(page.getByTestId("execution-mode").getByRole("radio").nth(1)).toBeChecked();
    await page.keyboard.press("ArrowLeft");
    await expect(edge).toBeChecked();

    // From the top of the page, Tab reaches the Start button in a bounded number of steps and never gets stuck.
    await page.locator("body").click({ position: { x: 1, y: 1 } });
    await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());
    const seen = new Set<string>();
    let reached = false;
    for (let i = 0; i < 120 && !reached; i++) {
      await page.keyboard.press("Tab");
      const id = await page.evaluate(() => {
        const el = document.activeElement as HTMLElement | null;
        return el
          ? `${el.tagName}|${el.getAttribute("data-testid") ?? el.textContent?.slice(0, 24) ?? ""}|${Array.from(document.querySelectorAll("*")).indexOf(el)}`
          : "";
      });
      seen.add(id);
      reached = await start.evaluate((n) => n === document.activeElement);
    }
    expect(reached, "Tab reaches the Start button").toBe(true);
    expect(seen.size, "focus visited many distinct controls (no trap)").toBeGreaterThan(15);
    expect(await hasFocusIndicator(start), "focus ring on the Start button").toBe(true);
  });

  test("run tabs: arrow keys, Home and End move between the tabs and show the matching panel", async ({
    page,
    request,
  }) => {
    const run = await someRun(request);
    test.skip(!run, "the deployment has no run yet");
    await page.goto(`/runs/${run}`);
    await expect(page.getByTestId("run-page")).toBeVisible();

    const order = ["monitoring", "decomposition", "history", "result", "events"];
    const tab = (id: string) => page.getByTestId(`tab-${id}`);
    await expect(page.getByRole("tablist")).toHaveAttribute("aria-label", /.+/);
    for (const id of order) await expect(tab(id)).toHaveAttribute("role", "tab");

    // Roving tabindex: only the selected tab is in the Tab order.
    await expect(tab("monitoring")).toHaveAttribute("aria-selected", "true");
    await tab("monitoring").focus();
    expect(await hasFocusIndicator(tab("monitoring")), "focus ring on the selected tab").toBe(true);

    for (const next of order.slice(1)) {
      await page.keyboard.press("ArrowRight");
      await expect(tab(next)).toBeFocused();
      await expect(tab(next)).toHaveAttribute("aria-selected", "true");
      // The leaving panel stays in the DOM (inert) for its exit transition: pick the panel this tab labels.
      const tabId = (await tab(next).getAttribute("id")) ?? "";
      const panel = page.locator(`[role="tabpanel"][aria-labelledby="${tabId}"]`);
      await expect(panel).toBeVisible();
      await expect(panel).not.toHaveAttribute("inert");
    }
    // At the end ArrowRight wraps to the first tab; ArrowLeft wraps back; Home/End jump.
    await page.keyboard.press("ArrowRight");
    await expect(tab("monitoring")).toBeFocused();
    await page.keyboard.press("ArrowLeft");
    await expect(tab("events")).toBeFocused();
    await page.keyboard.press("Home");
    await expect(tab("monitoring")).toBeFocused();
    await expect(tab("monitoring")).toHaveAttribute("aria-selected", "true");
    await page.keyboard.press("End");
    await expect(tab("events")).toBeFocused();
    await expect(tab("events")).toHaveAttribute("aria-selected", "true");

    // Tab leaves the tab list for the panel's content (the selected tab is the only stop of the list).
    await page.keyboard.press("Tab");
    expect(await tab("events").evaluate((n) => n === document.activeElement)).toBe(false);
  });
});
