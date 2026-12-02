import path from "node:path";
import { defineConfig, devices } from "@playwright/test";
import { isLocalBase } from "./run-helpers.ts";

/**
 * UI tests in a real browser. Against a local dev server by default (`cf dev`, started here after
 * applying local D1 migrations) or against any deployed URL via `E2E_BASE_URL`.
 *
 * Production: `E2E_BASE_URL=https://ams.sands.red pnpm e2e` (everything that is safe there: `smoke`, `a11y`,
 * `security`; the heavy and dev-only specs skip themselves unless the host is local, see `run-helpers.ts`) or just
 * `pnpm e2e:smoke`.
 */
const external = process.env.E2E_BASE_URL?.replace(/\/+$/, "");
const port = Number(process.env.AMS_E2E_PORT ?? 5192);
const baseURL = external ?? `http://127.0.0.1:${port}`;
const root = path.resolve(import.meta.dirname, "..");
// `AMS_E2E_PREVIEW=1`: serve the *production build* (`pnpm build` first) with `vite preview` instead of `cf dev`, so the
// strict CSP, the real chunks and the bundle budgets are what the specs see (`pnpm e2e:build`).
const preview = process.env.AMS_E2E_PREVIEW === "1";
// Production sits behind a Cloudflare WAF Managed Challenge with a bypass rule (docs/PRODUCTION.md): when
// AMS_WAF_BYPASS is set every request of the browser contexts and of the `request` fixture carries `x-ams-bypass`.
// The value is never logged; traces (which record request headers) are switched off while it is in use.
const bypass = process.env.AMS_WAF_BYPASS;
const serve = preview
  ? `vite preview --host 127.0.0.1 --port ${port} --strictPort`
  : `cf dev -- --host 127.0.0.1 --port ${port} --strictPort`;

export default defineConfig({
  testDir: import.meta.dirname,
  testMatch: "**/*.spec.ts",
  outputDir: path.join(root, "test-results"),
  fullyParallel: true,
  // A deployment that is not ours to load-test (production): few parallel browsers.
  ...(isLocalBase ? {} : { workers: 2 }),
  // The dev server (one workerd) shares its CPU with runs, experiments and page loads of parallel
  // specs: waits are generous (conditions, never timing assertions).
  timeout: 90_000,
  expect: { timeout: 20_000 },
  forbidOnly: !!process.env.CI,
  retries: process.env.CI ? 1 : 0,
  reporter: process.env.CI
    ? [["list"], ["html", { open: "never", outputFolder: path.join(root, "playwright-report") }]]
    : "list",
  use: {
    baseURL,
    trace: bypass ? "off" : "retain-on-failure",
    ...(bypass ? { extraHTTPHeaders: { "x-ams-bypass": bypass } } : {}),
    screenshot: "only-on-failure",
  },
  projects: [{ name: "chromium", use: { ...devices["Desktop Chrome"] } }],
  webServer: external
    ? undefined
    : {
        command: `pnpm --filter @ams/web db:migrate:local && pnpm --filter @ams/web exec ${serve}`,
        cwd: root,
        url: `${baseURL}/api/health`,
        reuseExistingServer: !process.env.CI,
        timeout: 180_000,
        // Stop the whole dev stack (pnpm → vite → workerd) so Playwright can exit.
        gracefulShutdown: { signal: "SIGTERM", timeout: 10_000 },
        stdout: "pipe",
        stderr: "pipe",
      },
});
