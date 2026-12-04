import { expect, test } from "@playwright/test";
import { HEAVY, isLocalBase } from "./run-helpers.ts";

// Heavy / dev-only: skipped unless the base URL is a local dev server (production runs the smoke suite).
test.skip(!isLocalBase, HEAVY);

/**
 * `/debug/run`: start a run in either execution mode and watch it. In browser mode the subtasks
 * execute in the page's Web Worker pool; the Worker-side RunCoordinator validates and records the
 * results, so the run must complete and be persisted (readable through the API).
 */
const SPEC = JSON.stringify({
  problem: "P3",
  tolerance: 0.1,
  params: { referenceNodes: 512, coarseNodes: 64, steps: 100 },
  featureOverrides: { nu: 0.5, H: 0.7, G: 0.5 },
});

async function runFromPage(
  page: import("@playwright/test").Page,
  execution: "edge" | "browser",
  spec = SPEC,
) {
  await page.goto("/debug/run");
  await page.getByLabel("ProblemSpec (JSON)").fill(spec);
  await page
    .getByTestId("debug-execution")
    .getByRole("radio")
    .nth(execution === "edge" ? 0 : 1)
    .click({ force: true });
  await expect(
    page
      .getByTestId("debug-execution")
      .getByRole("radio")
      .nth(execution === "edge" ? 0 : 1),
  ).toBeChecked();
  await page.getByRole("button", { name: "Запустити" }).click();
  await expect(page.getByTestId("run-status")).toHaveText("succeeded", { timeout: 150_000 });
  const id = (await page.getByTestId("run-id").textContent()) ?? "";
  expect(id).toMatch(/^[0-9a-f-]{36}$/);
  await expect(page.getByTestId("iteration-row").first()).toBeVisible();
  return id;
}

test.describe("debug run page", () => {
  // One run at a time: all tests share one client address, and a client may have 2 active runs.
  test.describe.configure({ mode: "serial" });

  test("browser-mode run executes in the Web Worker pool and is persisted", async ({
    page,
    request,
  }) => {
    const id = await runFromPage(page, "browser");
    const run = await (await request.get(`/api/runs/${id}`)).json();
    expect(run.status).toBe("succeeded");
    expect(run.execution).toBe("browser");
    expect(run.simulated).toBe(false);
    const iterations = (await (await request.get(`/api/runs/${id}/iterations`)).json()).iterations;
    expect(iterations.length).toBeGreaterThanOrEqual(1);
    const events = (await (await request.get(`/api/runs/${id}/events`)).json()).events;
    expect(events.some((e: { type: string }) => e.type === "browser.work")).toBe(true);
    const ends = events.filter((e: { type: string }) => e.type === "subtask.end");
    expect(ends.length).toBeGreaterThanOrEqual(1);
    // The pool really did the work (the Worker only falls back to the edge on timeouts/mismatches).
    expect(ends.some((e: { executedOn: string }) => e.executedOn === "browser")).toBe(true);
    expect(
      ends.every((e: { resource: string }) => /^(browser|edge)-cpu#\d+$/.test(e.resource)),
    ).toBe(true);
    await expect(page.getByTestId("event-log")).toContainText("run.done");
  });

  test("browser-mode run at the largest accepted P4 grid is accepted without falling back", async ({
    page,
    request,
  }) => {
    // grid 128 is the public cap; its fields are far bigger than the 64 KiB request limit. The
    // client posts compact results (scalars) and the subtask-result route has its own larger bound,
    // so every subtask must be accepted from the browser — no 413, no 45 s wait, no edge recompute.
    const spec = JSON.stringify({ problem: "P4", tolerance: 0.1, params: { grid: 128 } });
    const id = await runFromPage(page, "browser", spec);
    const events = (await (await request.get(`/api/runs/${id}/events`)).json()).events;
    const ends = events.filter((e: { type: string }) => e.type === "subtask.end");
    expect(ends.length).toBeGreaterThanOrEqual(1);
    expect(ends.every((e: { executedOn: string }) => e.executedOn === "browser")).toBe(true);
    expect(ends.every((e: { ok: boolean }) => e.ok)).toBe(true);
    await expect(page.getByTestId("event-log")).not.toContainText("rejected by the server");
    await expect(page.getByTestId("event-log")).not.toContainText("could not be delivered");
  });

  test("edge-mode run from the page fans subtasks out to the Worker", async ({ page, request }) => {
    const id = await runFromPage(page, "edge");
    const run = await (await request.get(`/api/runs/${id}`)).json();
    expect(run.execution).toBe("edge");
    const events = (await (await request.get(`/api/runs/${id}/events`)).json()).events;
    const ends = events.filter((e: { type: string }) => e.type === "subtask.end");
    expect(ends.length).toBeGreaterThanOrEqual(1);
    expect(ends.every((e: { resource: string }) => e.resource.startsWith("edge-cpu#"))).toBe(true);
  });
});
