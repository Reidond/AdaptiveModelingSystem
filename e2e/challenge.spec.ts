import { expect, type Page, test } from "@playwright/test";
import { createRun, isDeployed, isLocalBase } from "./run-helpers.ts";

/**
 * Expired Cloudflare WAF Managed Challenge (docs/PRODUCTION.md): the clearance lasts ~30 minutes; after that
 * Cloudflare answers API calls with a 403 HTML page and `cf-mitigated: challenge`. The page must reload (that is
 * how a visitor passes the challenge and comes back to the same URL) — at most once a minute, then tell the user to
 * reload by hand. The challenge is simulated with `page.route`, so these specs need no Cloudflare and are read-only.
 */

const CHALLENGE = {
  status: 403,
  headers: { "cf-mitigated": "challenge", "content-type": "text/html; charset=UTF-8" },
  body: "<!doctype html><title>Just a moment...</title><p>Checking your browser</p>",
} as const;

const STAMP = "ams.challenge.reloadAt";
const TOAST_TITLE = "Перевірку безпеки потрібно пройти знову";
const LOAD_ERROR = "Не вдалося завантажити дані."; // the title of the error state

/** Counts the document loads of the page (the first one and every reload). */
function countLoads(page: Page): { readonly n: number } {
  const state = { n: 0 };
  page.on("load", () => {
    state.n++;
  });
  return {
    get n() {
      return state.n;
    },
  };
}

test.describe("expired challenge", () => {
  test("an API call that is challenged reloads the page once and lands on the same URL", async ({
    page,
  }) => {
    let challenged = 0;
    await page.route("**/api/meta/problems", (route) => {
      // Cloudflare challenges the first call (clearance expired); after the reload the visitor holds a fresh clearance.
      if (challenged++ === 0) return route.fulfill(CHALLENGE);
      return route.continue();
    });
    const loads = countLoads(page);
    await page.goto("/new?problem=P2");
    await expect.poll(() => loads.n, { timeout: 20_000 }).toBe(2); // the first load + exactly one reload
    await expect(page).toHaveURL(/\/new\?problem=P2$/);
    await expect(page.getByTestId("problem-info")).toBeVisible(); // the form works again
    await expect(page.getByText(LOAD_ERROR)).toHaveCount(0);
    expect(loads.n).toBe(2);
  });

  test("a second challenge within a minute does not reload again: the user is told to reload by hand", async ({
    page,
  }) => {
    await page.route("**/api/meta/problems", (route) => route.fulfill(CHALLENGE));
    const loads = countLoads(page);
    await page.goto("/new");
    // load 1 → challenged → reload → load 2 → challenged again → the guard says no
    const failed = page.getByText(LOAD_ERROR);
    await expect(failed).toBeVisible({ timeout: 30_000 });
    await expect(page.getByText("Оновіть її вручну").first()).toBeVisible();
    expect(loads.n).toBe(2);
    // The toast carries the same instruction (and is announced to screen readers).
    await expect(page.locator(".ams-toast-title", { hasText: TOAST_TITLE })).toBeVisible();

    // Nothing reloads the page again while the window is open, however often calls are retried.
    await page.getByRole("button", { name: "Повторити" }).click();
    await expect(failed).toBeVisible();
    await expect.poll(() => loads.n).toBe(2);
    expect(Number(await page.evaluate((k) => sessionStorage.getItem(k), STAMP))).toBeGreaterThan(0);

    // The message follows the language.
    await page.evaluate(() => localStorage.setItem("ams.lang", "en"));
    await page.reload();
    await expect(page.getByText("Reload it manually").first()).toBeVisible();
    await expect(page.getByText("Could not load the data.")).toBeVisible();
  });

  test("after the one-minute window the page may reload again", async ({ page }) => {
    await page.route("**/api/meta/problems", (route) => route.fulfill(CHALLENGE));
    const loads = countLoads(page);
    await page.goto("/new");
    await expect(page.getByText(LOAD_ERROR)).toBeVisible({ timeout: 30_000 });
    expect(loads.n).toBe(2);

    // Pretend the last automatic reload was 61 s ago, then retry.
    await page.evaluate((k) => sessionStorage.setItem(k, String(Date.now() - 61_000)), STAMP);
    await page.getByRole("button", { name: "Повторити" }).click();
    await expect.poll(() => loads.n, { timeout: 20_000 }).toBe(3);
    await expect(page.getByText(LOAD_ERROR)).toBeVisible({ timeout: 30_000 }); // challenged again → guarded again
    expect(loads.n).toBe(3);
  });

  test("a POST (the start button) that is challenged is not retried blindly: the page reloads, nothing is created", async ({
    page,
  }) => {
    let posts = 0;
    await page.route("**/api/runs", (route) => {
      if (route.request().method() !== "POST") return route.continue();
      posts++;
      return route.fulfill(CHALLENGE);
    });
    const loads = countLoads(page);
    await page.goto("/new");
    const start = page.getByTestId("start-run");
    await expect(start).toBeEnabled();
    await start.click();
    await expect.poll(() => loads.n, { timeout: 20_000 }).toBe(2);
    expect(posts).toBe(1); // the challenged request itself was the only attempt
    await expect(page).toHaveURL(/\/new$/);
  });
});

test.describe("lost run WebSocket", () => {
  test.skip(
    !isLocalBase || isDeployed,
    "needs a live run (development hook debug.iterationDelayMs)",
  );
  test.setTimeout(120_000);

  test("an abnormally closed socket probes /api/health, and a challenge there reloads the page", async ({
    page,
    request,
  }) => {
    const id = await createRun(request, {
      spec: { problem: "P1", tolerance: 1e-6 },
      options: { maxIterations: 8 },
      debug: { iterationDelayMs: 4000 },
    });
    let probes = 0;
    await page.route("**/api/health", (route) => {
      probes++;
      return route.fulfill(CHALLENGE);
    });
    // The handshake is refused the way an expired challenge refuses it: the page just sees the socket close.
    await page.routeWebSocket(/\/api\/runs\/[^/]+\/ws/, (ws) => ws.close({ code: 1011 }));
    const loads = countLoads(page);
    await page.goto(`/runs/${id}`);
    await expect.poll(() => loads.n, { timeout: 30_000 }).toBe(2);
    expect(probes).toBeGreaterThanOrEqual(1);
    await expect(page).toHaveURL(new RegExp(`/runs/${id}$`));
    // after the reload the socket is lost again, the probe is challenged again, and the guard holds
    await expect(page.locator(".ams-toast-title", { hasText: TOAST_TITLE })).toBeVisible({
      timeout: 30_000,
    });
    await expect.poll(() => loads.n).toBe(2);

    await request.post(`/api/runs/${id}/cancel`);
  });
});

test.describe("WAF bypass header (AMS_WAF_BYPASS)", () => {
  test.skip(!process.env.AMS_WAF_BYPASS, "AMS_WAF_BYPASS is not set (local runs, CI)");

  test("every request of the page carries x-ams-bypass", async ({ page, baseURL }) => {
    const secret = process.env.AMS_WAF_BYPASS;
    const host = new URL(baseURL as string).host;
    const carried: boolean[] = [];
    page.on("request", (r) => {
      const url = new URL(r.url());
      if (url.host === host) carried.push(r.headers()["x-ams-bypass"] === secret);
    });
    await page.goto("/new");
    await expect(page.getByTestId("preview-method")).toBeVisible(); // document, assets, API calls, workers
    expect(carried.length).toBeGreaterThan(5);
    expect(
      carried.every(Boolean),
      "the document, the assets and every fetch carry the header",
    ).toBe(true);
  });

  test("the request fixture (API calls of the specs) carries it too", async ({ request }) => {
    // The deployment answers 200 only through the bypass rule; a header that is missing would meet the challenge.
    const res = await request.get("/api/health");
    expect(res.status()).toBe(200);
    expect(res.headers()["cf-mitigated"]).toBeUndefined();
  });
});
