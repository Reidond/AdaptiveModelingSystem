import AxeBuilder from "@axe-core/playwright";
import { expect, test } from "@playwright/test";

const ROUTES = ["/", "/new", "/experiments", "/knowledge-base", "/ml-rl", "/about"];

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
      for (const route of ROUTES) {
        await page.goto(route);
        await expect(page.getByRole("heading", { level: 1 })).toBeVisible();
        await expect(page.getByTestId("binding-db")).not.toHaveAttribute("data-status", "loading");
        const results = await new AxeBuilder({ page })
          .withTags(["wcag2a", "wcag2aa", "wcag21aa"])
          .analyze();
        const serious = results.violations.filter(
          (v) => v.impact === "serious" || v.impact === "critical",
        );
        expect(
          serious.map((v) => `${route}: ${v.id} (${v.nodes.length}) ${v.help}`),
          `axe violations on ${route}`,
        ).toEqual([]);
      }
    });
  }
}

test("keyboard: skip link moves focus to the main content", async ({ page }) => {
  await page.goto("/about");
  await expect(page.getByRole("heading", { level: 1 })).toBeVisible(); // app has hydrated
  await page.keyboard.press("Tab");
  const skip = page.getByRole("link", { name: "Перейти до основного вмісту" });
  await expect(skip).toBeFocused();
  await page.keyboard.press("Enter");
  await expect(page.locator("main#main")).toBeFocused();
});
