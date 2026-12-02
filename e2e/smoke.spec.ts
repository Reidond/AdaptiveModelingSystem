import { expect, type Page, test } from "@playwright/test";
import { waitForRun } from "./run-helpers.ts";

/**
 * Smoke suite: light and safe against the production deployment —
 *   `E2E_BASE_URL=https://ams.sands.red pnpm e2e:smoke`
 * (and against any local server, where it is part of `pnpm e2e`).
 *
 * What it does to a deployment: reads (health, pages, the experiments list, the model registry) and starts
 * exactly two small runs, one after the other (a real P1 run through the form, the thesis demo run through the
 * dashboard button). It never starts training, never recomputes an experiment and never opens the admin
 * dialogs. Rate limits (RL_COMPUTE 60/min, RL_HEAVY 12/min per IP) stay far away: the whole file makes
 * ≈ 30 compute calls (the New-task preview) and 2 run creations.
 */

test.describe.configure({ mode: "serial" });
test.setTimeout(120_000);

const PAGES = [
  { path: "/", uk: "Панель", en: "Dashboard" },
  { path: "/new", uk: "Нова задача", en: "New task" },
  { path: "/experiments", uk: "Експерименти", en: "Experiments" },
  { path: "/knowledge-base", uk: "База знань", en: "Knowledge base" },
  { path: "/ml-rl", uk: "ML/RL", en: "ML/RL" },
  { path: "/about", uk: "Про систему", en: "About" },
] as const;

/** Language is stored by the app in localStorage; set it before the first script runs. */
async function useLanguage(page: Page, lang: "uk" | "en") {
  await page.addInitScript((l) => localStorage.setItem("ams.lang", l), lang);
}

/** Collects what a healthy page never produces: console errors, uncaught exceptions, failed API calls. */
function watchProblems(page: Page): string[] {
  const problems: string[] = [];
  page.on("console", (m) => {
    if (m.type() === "error") problems.push(`console: ${m.text()}`);
  });
  page.on("pageerror", (e) => problems.push(`pageerror: ${e.message}`));
  page.on("response", (r) => {
    const url = new URL(r.url());
    if (url.pathname.startsWith("/api/") && r.status() >= 500) {
      problems.push(`${r.status()} ${r.request().method()} ${url.pathname}`);
    }
  });
  return problems;
}

test("health: the Worker, D1, R2 and the Durable Object answer", async ({ request }) => {
  const res = await request.get("/api/health");
  expect(res.status()).toBe(200);
  const h = (await res.json()) as {
    ok: boolean;
    name: string;
    version: string;
    bindings: Record<string, { status: string }>;
  };
  expect(h.ok).toBe(true);
  expect(h.name).toBe("ams");
  expect(h.bindings.db?.status).toBe("ok");
  expect(h.bindings.blobs?.status).toBe("ok");
  expect(h.bindings.runs?.status).toBe("ok");
});

for (const lang of ["uk", "en"] as const) {
  test(`every page renders in ${lang === "uk" ? "Ukrainian" : "English"}`, async ({ page }) => {
    await useLanguage(page, lang);
    const problems = watchProblems(page);
    for (const p of PAGES) {
      await page.goto(p.path);
      await expect(page.locator("html"), p.path).toHaveAttribute("lang", lang);
      await expect(page.getByRole("heading", { level: 1 }), p.path).toHaveText(p[lang]);
      await expect(page.getByRole("banner"), p.path).toBeVisible();
      await expect(page.getByTestId("status-trigger"), p.path).toHaveAttribute("data-status", "ok");
    }
    expect(problems).toEqual([]);
  });
}

test("a real P1 run started from the form runs to completion", async ({ page, request }) => {
  await page.goto("/new");
  const start = page.getByTestId("start-run");
  await expect(start).toBeEnabled(); // the preview of the default P1 spec was validated by the server
  await start.click();
  await page.waitForURL(/\/runs\/[0-9a-f-]{36}$/);
  const id = page.url().split("/").pop() as string;

  const run = await waitForRun(request, id);
  expect(run.status).toBe("succeeded");
  const detail = (await (await request.get(`/api/runs/${id}`)).json()) as {
    problem: string;
    solver: string;
    simulated: boolean;
    currentIteration: number;
  };
  expect(detail.problem).toBe("P1");
  expect(detail.solver).toBe("real");
  expect(detail.simulated).toBe(false);
  expect(detail.currentIteration).toBeGreaterThan(0);

  await expect(page.getByTestId("run-page")).toHaveAttribute("data-run-status", "succeeded");
  await expect(page.getByTestId("status-badge").first()).toBeVisible();
  await expect(page.getByTestId("simulated-badge")).toHaveCount(0);
});

test("the thesis demo run (simulated) runs to completion from the dashboard", async ({
  page,
  request,
}) => {
  await page.goto("/");
  await page.getByTestId("demo-run").click();
  await page.waitForURL(/[?&]run=[0-9a-f-]{36}/);
  const id = new URL(page.url()).searchParams.get("run") as string;

  const run = await waitForRun(request, id);
  expect(run.status).toBe("succeeded");
  const detail = (await (await request.get(`/api/runs/${id}`)).json()) as {
    solver: string;
    simulated: boolean;
  };
  expect(detail.solver).toBe("demo");
  expect(detail.simulated).toBe(true);

  await page.goto(`/runs/${id}`);
  await expect(page.getByTestId("run-page")).toHaveAttribute("data-run-status", "succeeded");
  // Numbers of the demo solver are always labelled as simulated (SPEC §9).
  await expect(page.getByTestId("simulated-badge").first()).toBeVisible();
});

test("experiments: the list names the seven experiments and links each one", async ({
  page,
  request,
}) => {
  const res = await request.get("/api/experiments");
  expect(res.status()).toBe(200);
  const list = (await res.json()) as { experiments: { id: string }[] };
  expect(list.experiments.map((e) => e.id)).toEqual([
    "t4.1",
    "t4.2",
    "t4.3",
    "t4.4",
    "t4.6",
    "optics",
    "scaling",
  ]);

  // Only the index page: opening an experiment may trigger its (heavy) computation.
  await page.goto("/experiments");
  const cards = page.getByTestId("exp-card");
  await expect(cards).toHaveCount(list.experiments.length, { timeout: 30_000 });
  for (const { id } of list.experiments) {
    await expect(
      page.locator(`[data-testid="exp-card"][data-id="${id}"]`).getByRole("link"),
    ).toHaveAttribute("href", `/experiments/${id}`);
  }
});

test("ML/RL: the registry lists the models and names the active versions (no training is started)", async ({
  page,
  request,
}) => {
  const res = await request.get("/api/models");
  expect(res.status()).toBe(200);
  const reg = (await res.json()) as { models: { id: string; kind: string; active: boolean }[] };
  const kinds = new Set(reg.models.map((m) => m.kind));
  for (const kind of ["mlp-predictor", "rl-policy", "scheduler-cost", "depth-sweep"]) {
    expect(kinds.has(kind), `a ${kind} model is registered`).toBe(true);
  }

  await page.goto("/ml-rl");
  await expect(page.getByTestId("registry-table")).toBeVisible();
  await expect(page.getByTestId("model-row").first()).toBeVisible();
  expect(await page.getByTestId("model-row").count()).toBeGreaterThanOrEqual(4);
  await expect(page.getByTestId("registry-card")).toBeVisible();
});
