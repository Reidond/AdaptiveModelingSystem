import zlib from "node:zlib";
import { expect, type Page, test } from "@playwright/test";
import { latestRunId } from "./run-helpers.ts";

/**
 * Bundle budgets, measured black-box in a real browser with a cold cache: the JS and CSS a first visit downloads,
 * as a compressing server would send it (gzip of each response body). Read-only, so it also runs against the
 * production URL.
 *
 * What it protects: every page is a lazy chunk; ECharts (≈ 220 kB gzipped, half of the dashboard's first load) is a
 * lazy chunk that only chart pages request — never `/new`, `/about`, the experiments index or the knowledge base —
 * and a phone-sized dashboard (chart below the fold) does not fetch it either.
 */

const KB = 1000;

interface Load {
  files: Map<string, number>; // path → gzipped bytes
  gz: number;
  echarts: boolean;
}

async function coldLoad(page: Page, path: string): Promise<Load> {
  const files = new Map<string, number>();
  const jobs: Promise<void>[] = [];
  page.on("response", (res) => {
    const url = new URL(res.url());
    if (!/\.(js|css)$/.test(url.pathname)) return;
    jobs.push(
      res
        .body()
        .then((body) => {
          files.set(url.pathname, zlib.gzipSync(body, { level: 9 }).length);
        })
        .catch(() => {}),
    );
  });
  await page.goto(path);
  await expect(page.getByRole("heading", { level: 1 })).toBeVisible();
  await page.waitForLoadState("networkidle");
  await page.waitForTimeout(500); // lazy chunks requested after the first content
  await Promise.all(jobs);
  const gz = [...files.values()].reduce((a, b) => a + b, 0);
  return { files, gz, echarts: [...files.keys()].some((p) => p.includes("echarts")) };
}

test.describe("first-load budgets (cold cache)", () => {
  // The dev server serves unbundled modules: budgets only mean something for a production build.
  test.beforeAll(async ({ request }) => {
    const { mode } = (await (await request.get("/api/health")).json()) as { mode: string };
    test.skip(
      mode === "development",
      "bundle budgets apply to production builds (`pnpm e2e:build`)",
    );
  });

  test("the document references only the app shell: no chart library, no page chunk", async ({
    request,
  }) => {
    const html = await (await request.get("/")).text();
    expect(html).not.toMatch(/echarts/i);
    const refs = [...html.matchAll(/(?:src|href)="(\/[^"]+\.(?:js|css))"/g)].map(
      (m) => m[1] as string,
    );
    // theme bootstrap + the entry module + (the runtime chunk) + one stylesheet
    expect(refs.length).toBeGreaterThanOrEqual(3);
    expect(refs.length).toBeLessThanOrEqual(6);
    let entry = 0;
    for (const ref of refs) {
      const body = await (await request.get(ref)).body();
      entry += zlib.gzipSync(body, { level: 9 }).length;
    }
    expect(entry / KB, `entry chunks: ${entry} B gz`).toBeLessThan(190);
  });

  for (const path of ["/new", "/experiments", "/knowledge-base", "/about"]) {
    test(`${path} does not download the chart library`, async ({ page }) => {
      const load = await coldLoad(page, path);
      expect(load.echarts, [...load.files.keys()].join(" ")).toBe(false);
      expect(load.gz / KB, `${path}: ${load.gz} B gz`).toBeLessThan(300);
    });
  }

  test("the dashboard on a phone (chart below the fold) stays under 260 kB gzipped and skips the chart library", async ({
    page,
  }) => {
    await page.setViewportSize({ width: 375, height: 667 });
    const load = await coldLoad(page, "/");
    expect(load.echarts, [...load.files.keys()].join(" ")).toBe(false);
    expect(load.gz / KB, `/: ${load.gz} B gz`).toBeLessThan(260);
  });

  test("the dashboard on a desktop stays under 480 kB gzipped; the chart library is its biggest lazy part", async ({
    page,
  }) => {
    const load = await coldLoad(page, "/");
    expect(load.gz / KB, `/: ${load.gz} B gz`).toBeLessThan(480);
  });

  test("a run page loads its chart library lazily and stays under 520 kB gzipped", async ({
    page,
    request,
  }) => {
    const run = await latestRunId(request);
    test.skip(!run, "the deployment has no run yet");
    const load = await coldLoad(page, `/runs/${run}`);
    expect(load.echarts, "the run page draws charts").toBe(true);
    expect(load.gz / KB, `run page: ${load.gz} B gz`).toBeLessThan(520);
  });
});
