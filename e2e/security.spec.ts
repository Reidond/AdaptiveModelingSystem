import { expect, type Page, test } from "@playwright/test";
import { isLocalBase, latestRunId } from "./run-helpers.ts";

/**
 * Security headers on the Worker's responses (the SPA and `/api`) and what the page CSP must still allow:
 * ECharts (SVG/canvas, tooltips), the module Web Workers, `fetch` and WebSockets of the same origin.
 * Black-box and read-only (GETs and page views), so it also runs against the production URL — where it
 * passes once a build with these headers is deployed.
 */

interface Health {
  mode: string;
}

/**
 * The only third-party sources of the page CSP: Cloudflare's Web Analytics beacon script and the origin it reports
 * to (docs/PRODUCTION.md).
 */
const ANALYTICS_BEACON_SCRIPT = "https://static.cloudflareinsights.com/beacon.min.js";
const ANALYTICS_REPORT_ORIGIN = "https://cloudflareinsights.com";
const ANALYTICS_SOURCES: Record<string, string> = {
  "script-src": ANALYTICS_BEACON_SCRIPT,
  "connect-src": ANALYTICS_REPORT_ORIGIN,
};

const permissions = (v: string | undefined): string[] => (v ?? "").split(",").map((s) => s.trim());

/** Directive map of a CSP header: `{ "script-src": ["'self'"], … }`. */
function parseCsp(header: string | undefined): Record<string, string[]> {
  const out: Record<string, string[]> = {};
  for (const part of (header ?? "").split(";")) {
    const [name, ...values] = part.trim().split(/\s+/);
    if (name) out[name] = values;
  }
  return out;
}

test.describe("response headers", () => {
  let mode = "production";

  test.beforeAll(async ({ request }) => {
    mode = ((await (await request.get("/api/health")).json()) as Health).mode;
  });

  const baseline = (headers: Record<string, string>) => {
    expect(headers["x-content-type-options"]).toBe("nosniff");
    expect(headers["referrer-policy"]).toBe("strict-origin-when-cross-origin");
    const policy = permissions(headers["permissions-policy"]);
    for (const feature of ["camera", "microphone", "geolocation", "payment", "usb"]) {
      expect(policy, "permissions-policy").toContain(`${feature}=()`);
    }
  };

  for (const path of ["/", "/new", "/ml-rl", "/runs/00000000-0000-0000-0000-000000000000"]) {
    test(`the SPA document ${path} carries the baseline headers and a strict CSP`, async ({
      request,
    }) => {
      const res = await request.get(path);
      expect(res.status()).toBe(200);
      expect(res.headers()["content-type"]).toContain("text/html");
      baseline(res.headers());

      const csp = parseCsp(res.headers()["content-security-policy"]);
      expect(csp["default-src"]).toEqual(["'self'"]);
      expect(csp["object-src"]).toEqual(["'none'"]);
      expect(csp["base-uri"]).toEqual(["'self'"]);
      expect(csp["frame-ancestors"]).toEqual(["'none'"]);
      expect(csp["form-action"]).toEqual(["'self'"]);
      expect(csp["worker-src"]).toEqual(["'self'"]);
      for (const directive of ["script-src", "worker-src", "connect-src", "img-src"]) {
        // No wildcard and no remote origin, except the analytics beacon: its script and its report endpoint.
        const sources = (csp[directive] ?? []).filter((s) => s !== ANALYTICS_SOURCES[directive]);
        expect(sources.join(" "), directive).not.toMatch(/\*|https?:/);
      }
      expect(csp["script-src"]).toContain("'self'");
      expect(csp["script-src"]).not.toContain("'unsafe-eval'");
      if (mode === "production") {
        // The production policy: no inline script at all (the theme bootstrap is /theme-init.js), no inline
        // <style> element; only style *attributes* are allowed (ECharts' SVG). The one remote script is the Web
        // Analytics beacon (this exact URL), and the page may connect to its report origin besides its own.
        expect(csp["script-src"]).toEqual(["'self'", ANALYTICS_BEACON_SCRIPT, "'report-sample'"]);
        expect(csp["connect-src"]).toEqual(["'self'", ANALYTICS_REPORT_ORIGIN]);
        expect(csp["style-src"]).toEqual(["'self'", "'report-sample'"]);
        expect(csp["style-src-attr"]).toEqual(["'unsafe-inline'"]);
        expect(csp["style-src-elem"], "style elements fall back to style-src").toBeUndefined();
      }
    });
  }

  for (const path of ["/api/health", "/api/meta", "/api/models", "/api/no-such-route"]) {
    test(`the API response ${path} carries the baseline headers and a locked-down CSP`, async ({
      request,
    }) => {
      const res = await request.get(path);
      expect(res.headers()["content-type"]).toContain("application/json");
      baseline(res.headers());
      expect(parseCsp(res.headers()["content-security-policy"])).toEqual({
        "default-src": ["'none'"],
        "frame-ancestors": ["'none'"],
      });
    });
  }

  test("static assets are not sniffed and the theme bootstrap is a same-origin script", async ({
    request,
  }) => {
    test.skip(
      mode === "development",
      "the Vite dev server injects an inline preamble: production builds only",
    );
    const html = await (await request.get("/")).text();
    expect(html, "no inline script in the document").not.toMatch(/<script(?![^>]*\bsrc=)[^>]*>/);
    const scripts = [...html.matchAll(/<script[^>]*\bsrc="([^"]+)"/g)].map((m) => m[1] as string);
    expect(scripts).toContain("/theme-init.js");
    expect(scripts).toContain("/analytics.js");
    expect(
      scripts.filter((s) => !s.startsWith("/")),
      "the document itself references no remote script",
    ).toEqual([]);
    for (const src of scripts.filter((s) => s.startsWith("/"))) {
      const res = await request.get(src);
      expect(res.status(), src).toBe(200);
      expect(res.headers()["x-content-type-options"], src).toBe("nosniff");
    }
  });
});

test.describe("web analytics", () => {
  /**
   * The page's requests to Cloudflare's Web Analytics hosts. They are answered here with an empty script, so no
   * test reports a page view and nothing leaves for Cloudflare.
   */
  async function watchAnalytics(page: Page): Promise<string[]> {
    const remote: string[] = [];
    await page.route(
      (url) => url.hostname.endsWith("cloudflareinsights.com"),
      (route) => {
        remote.push(route.request().url());
        return route.fulfill({
          status: 200,
          contentType: "text/javascript",
          headers: { "access-control-allow-origin": "*" },
          body: "",
        });
      },
    );
    return remote;
  }

  test("an automated browser is not measured, on any host", async ({ page }) => {
    const remote = await watchAnalytics(page);
    await page.goto("/");
    await expect(page.getByRole("heading", { level: 1 })).toBeVisible();
    await expect(page.locator('script[src="/analytics.js"]')).toHaveCount(1);

    // Playwright's browser reports `navigator.webdriver`: no tag and not one request to Cloudflare.
    await page.waitForLoadState("networkidle");
    await expect(page.locator("script[data-cf-beacon]")).toHaveCount(0);
    expect(remote).toEqual([]);
  });

  test("a visitor's browser gets the beacon on the production host only", async ({ page }) => {
    // What a browser nobody drives reports.
    await page.addInitScript(() => {
      Object.defineProperty(Navigator.prototype, "webdriver", { get: () => false });
    });
    const remote = await watchAnalytics(page);
    await page.goto("/");
    await expect(page.getByRole("heading", { level: 1 })).toBeVisible();

    // The same-origin loader carries the configuration; the beacon tag is what it adds (or does not).
    const loader = page.locator('script[src="/analytics.js"]');
    await expect(loader).toHaveCount(1);
    const host = await loader.getAttribute("data-host");
    const token = await loader.getAttribute("data-token");
    expect(host, "data-host").toMatch(/^[a-z0-9.-]+$/);
    expect(token, "data-token").toMatch(/^[0-9a-f]{32}$/);

    const beacon = page.locator("script[data-cf-beacon]");
    if (new URL(page.url()).hostname === host) {
      await expect(beacon).toHaveCount(1);
      await expect(beacon).toHaveAttribute("src", ANALYTICS_BEACON_SCRIPT);
      expect(JSON.parse((await beacon.getAttribute("data-cf-beacon")) ?? "{}")).toEqual({ token });
      // The page CSP lets the script through: the browser asks for it.
      await expect.poll(() => remote).toEqual([ANALYTICS_BEACON_SCRIPT]);
    } else {
      // Any other host (the dev server, `vite preview`, CI): no tag and not one request to Cloudflare.
      await page.waitForLoadState("networkidle");
      await expect(beacon).toHaveCount(0);
      expect(remote).toEqual([]);
    }
  });
});

/** Everything that signals a blocked resource: CSP violation events and console errors. */
async function watchCsp(page: Page) {
  const consoleErrors: string[] = [];
  page.on("console", (m) => {
    if (m.type() === "error") consoleErrors.push(m.text());
  });
  page.on("pageerror", (e) => consoleErrors.push(`pageerror: ${e.message}`));
  await page.addInitScript(() => {
    const seen: string[] = [];
    (window as unknown as { __csp: string[] }).__csp = seen;
    document.addEventListener("securitypolicyviolation", (e) => {
      seen.push(`${e.violatedDirective}: ${e.blockedURI || "inline"} (${e.sample})`);
    });
  });
  return {
    async violations(): Promise<string[]> {
      return [
        ...(await page.evaluate(() => (window as unknown as { __csp: string[] }).__csp ?? [])),
        ...consoleErrors,
      ];
    },
  };
}

/**
 * Scrolls every visible chart into view (some load their library only when they near the viewport), waits until it
 * is drawn and moves the mouse across it so ECharts shows its tooltips (HTML with inline styles).
 */
async function hoverCharts(page: Page) {
  const plots = page.locator('[data-testid$="-plot"]').filter({ visible: true });
  const n = await plots.count();
  let drawn = 0;
  for (let i = 0; i < n; i++) {
    const plot = plots.nth(i);
    try {
      // A chart can leave the page while we look (a live run re-renders): skip it instead of failing the page.
      await plot.scrollIntoViewIfNeeded({ timeout: 5_000 });
      await expect(plot).toHaveAttribute("data-ready", "true", { timeout: 30_000 });
      const box = await plot.boundingBox();
      if (!box) continue;
      for (const f of [0.2, 0.5, 0.8]) {
        await page.mouse.move(box.x + box.width * f, box.y + box.height * 0.5, { steps: 4 });
      }
      drawn++;
    } catch {
      // not drawn (or gone): CSP violations are asserted separately, through the page's event listener
    }
  }
  return drawn;
}

test.describe("the CSP does not break the pages", () => {
  test.setTimeout(120_000);

  for (const lang of ["uk", "en"] as const) {
    test(`no CSP violations or console errors on any page (${lang})`, async ({ page, request }) => {
      await page.addInitScript((l) => localStorage.setItem("ams.lang", l), lang);
      const csp = await watchCsp(page);

      const paths = ["/", "/new", "/experiments", "/knowledge-base", "/ml-rl", "/about"];
      const run = await latestRunId(request);
      if (run) paths.push(`/runs/${run}`);
      const kb = (await (await request.get("/api/kb?limit=1")).json()) as {
        records?: { id: string }[];
      };
      const record = kb.records?.[0]?.id;
      if (record) paths.push(`/knowledge-base/${record}`);

      let charts = 0;
      for (const path of paths) {
        await page.goto(path);
        await expect(page.getByRole("heading", { level: 1 }), path).toBeVisible();
        await expect(page.getByTestId("status-trigger"), path).not.toHaveAttribute(
          "data-status",
          "loading",
        );
        // Let lazily loaded chunks (ECharts) and their charts settle, then provoke the tooltips.
        await page.waitForLoadState("networkidle");
        charts += await hoverCharts(page);
        expect(await csp.violations(), `violations on ${path}`).toEqual([]);
      }
      // The ML/RL page draws charts from the registry and runs a Web Worker (mesh dynamics) in the browser.
      expect(charts, "the pages drew at least one chart").toBeGreaterThan(0);

      // The theme toggle flips a class (no injected <style>), the language toggle re-renders everything.
      await page.goto("/");
      await page
        .getByRole("button", { name: /Темна тема|Dark theme|Світла тема|Light theme/ })
        .click();
      await page.waitForTimeout(150);
      expect(await csp.violations(), "after toggling the theme").toEqual([]);
    });
  }

  test("dedicated Web Workers start: the ML/RL mesh dynamics are computed in the browser", async ({
    page,
  }) => {
    const csp = await watchCsp(page);
    await page.goto("/ml-rl#rl-dynamics");
    await expect(page.getByRole("heading", { level: 1 })).toBeVisible();
    // fig 4.6 is computed by `dynamics.worker.ts`; its charts only become ready once the worker answered.
    for (const id of ["dyn-nodes", "dyn-dx", "dyn-u"]) {
      await expect(page.getByTestId(`${id}-plot`)).toHaveAttribute("data-ready", "true", {
        timeout: 90_000,
      });
    }
    await expect(page.getByTestId("dyn-error")).toHaveCount(0);
    await hoverCharts(page);
    expect(await csp.violations()).toEqual([]);
  });

  test("the run page, its charts and its live WebSocket work under the policy", async ({
    page,
    request,
  }) => {
    const run = await latestRunId(request);
    test.skip(!run, "the deployment has no run yet");
    const csp = await watchCsp(page);
    const sockets: string[] = [];
    page.on("websocket", (ws) => sockets.push(ws.url()));
    await page.goto(`/runs/${run}`);
    await expect(page.getByTestId("run-page")).toBeVisible();
    for (const tab of ["decomposition", "history", "result", "events"]) {
      await page.getByTestId(`tab-${tab}`).click();
      await page.waitForLoadState("networkidle");
      await hoverCharts(page);
    }
    expect(await csp.violations()).toEqual([]);
  });
});

test.describe("local only: heavy paths under the policy", () => {
  test.skip(!isLocalBase, "starts runs and computes an experiment: local dev server only");
  test.setTimeout(240_000);

  test("a browser-mode run (the Web Worker pool) completes under the policy", async ({ page }) => {
    const csp = await watchCsp(page);
    await page.goto("/new");
    await expect(page.getByTestId("preview-method")).toBeVisible();
    await page.getByTestId("execution-mode").getByText("Браузер").click();
    await page.getByTestId("max-iterations").fill("2");
    await page.getByTestId("start-run").click();
    await expect(page).toHaveURL(/\/runs\/[0-9a-f-]{36}$/);
    await expect(page.getByTestId("run-page")).toHaveAttribute("data-run-status", "succeeded", {
      timeout: 170_000,
    });
    expect(await csp.violations()).toEqual([]);
  });

  test("an experiment page (profile Web Worker, charts, tooltips) raises no violations", async ({
    page,
  }) => {
    const csp = await watchCsp(page);
    await page.goto("/experiments/t4.3");
    // The first drawn chart (the page computes its experiment on first visit: seconds).
    await expect(page.locator('[data-testid$="-plot"][data-ready="true"]').first()).toBeVisible({
      timeout: 150_000,
    });
    await page.waitForLoadState("networkidle");
    await hoverCharts(page);
    expect(await csp.violations()).toEqual([]);
  });
});
