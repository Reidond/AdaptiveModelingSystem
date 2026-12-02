import AxeBuilder from "@axe-core/playwright";
import { expect, type Page, test } from "@playwright/test";

/**
 * ML/RL page: model registry (bundled smoke models are always present), model cards and training
 * curves, the depth-sweep and RL-dynamics sections, the heuristic-vs-RL comparison and the admin-only
 * retrain dialog. Under `cf dev` no ADMIN_TOKEN is configured, so the server answers 503
 * `admin_disabled`; with a token configured it answers 401 `unauthorized` — both are accepted.
 */

interface ModelsResponse {
  models: {
    id: string;
    kind: string;
    name: string;
    source: string;
    active: boolean;
    metrics: Record<string, number>;
  }[];
}
interface ModelDetail {
  curves: Record<string, number[]>;
  metrics: Record<string, number>;
}

async function openRegistry(page: Page) {
  await page.goto("/ml-rl");
  await expect(page.getByTestId("registry-table")).toBeVisible();
}

test("the registry lists the bundled models of every kind with their provenance", async ({
  page,
  request,
}) => {
  const api = (await (await request.get("/api/models")).json()) as ModelsResponse;
  await openRegistry(page);
  const rows = page.getByTestId("model-row");
  await expect(rows).toHaveCount(api.models.length);

  for (const kind of ["mlp-predictor", "rl-policy", "scheduler-cost"]) {
    await expect(page.getByTestId("registry-table")).toContainText(kind);
  }
  for (const name of ["predictor-smoke", "ppo-smoke", "cost-smoke"]) {
    const row = rows.filter({ hasText: name });
    await expect(row).toHaveCount(1);
    await expect(row).toContainText("вбудована");
    await expect(row).toContainText("готова");
  }
  // honesty about what "bundled" and "active" mean
  await expect(page.getByTestId("registry-card")).toContainText("не результат повного навчання");
  await expect(page.getByTestId("registry-card")).toContainText(
    "за замовчуванням Δx регулює евристика",
  );
});

test("selecting a model shows its card and training curves with data tables", async ({
  page,
  request,
}) => {
  const predictor = (await (
    await request.get("/api/models/bundled:predictor")
  ).json()) as ModelDetail;
  const policy = (await (await request.get("/api/models/bundled:policy")).json()) as ModelDetail;
  await openRegistry(page);

  // MLP: one train/validation chart on a logarithmic axis
  await page.getByRole("button", { name: "predictor-smoke" }).click();
  const panel = page.getByTestId("model-panel");
  await expect(panel).toHaveAttribute("data-model", "bundled:predictor");
  const card = page.getByTestId("model-card");
  await expect(card).toContainText("predictor-smoke");
  await expect(card).toContainText("bundled:predictor");
  await expect(page.getByTestId("model-provenance")).toContainText("Вбудована smoke-модель");
  await expect(page.getByTestId("model-networks")).toContainText("13 → 32 → 32 → 32 → 3");
  await expect(page.getByTestId("model-metrics")).toContainText("testNormalizedLoss");

  const loss = page.getByTestId("curve-loss");
  await expect(page.getByTestId("curve-loss-plot")).toHaveAttribute("data-ready", "true");
  await expect(page.getByTestId("curve-loss-plot")).toHaveAccessibleName(/Втрата/);
  await expect(loss).toContainText("логарифмічна шкала");
  await loss.getByRole("button", { name: "Показати таблицю даних" }).click();
  const lossRows = page.getByTestId("curve-loss-table").locator("tbody tr");
  await expect(lossRows).toHaveCount(predictor.curves.train?.length ?? -1);
  await expect(page.getByTestId("curve-loss-table").getByRole("columnheader")).toHaveText([
    "Епоха",
    "навчання",
    "валідація",
  ]);

  // PPO: return, entropy, losses …; the table has one row per iteration
  await page.getByRole("button", { name: "ppo-smoke" }).click();
  await expect(panel).toHaveAttribute("data-model", "bundled:policy");
  await expect(page.getByTestId("curve-trainReturn-plot")).toHaveAttribute("data-ready", "true");
  const entropy = page.getByTestId("curve-entropy");
  await expect(entropy).toBeVisible();
  await expect(page.getByTestId("curve-valueLoss")).toContainText("логарифмічна шкала");
  await page
    .getByTestId("curve-trainReturn")
    .getByRole("button", { name: "Показати таблицю даних" })
    .click();
  await expect(page.getByTestId("curve-trainReturn-table").locator("tbody tr")).toHaveCount(
    policy.curves.trainReturn?.length ?? -1,
  );

  // the selection is kept in the URL and survives a reload
  await expect(page).toHaveURL(/model=bundled%3Apolicy/);
  await page.reload();
  await expect(page.getByTestId("model-panel")).toHaveAttribute("data-model", "bundled:policy");
});

test("the depth-sweep (fig 4.5) and RL-dynamics (fig 4.6) sections exist and tell the truth about their data", async ({
  page,
  request,
}) => {
  const sweeps = (await (
    await request.get("/api/models?kind=depth-sweep")
  ).json()) as ModelsResponse;
  await page.goto("/ml-rl#depth-sweep");
  await expect(page.locator("#depth-sweep")).toBeVisible();
  await expect(page.locator("#rl-dynamics")).toBeVisible();
  await expect(page.locator("#depth-sweep")).toBeInViewport();

  if (sweeps.models.length === 0) {
    // nothing trained yet: an explicit empty state with the admin entry point, no invented chart
    await expect(page.getByTestId("depth-sweep-card")).toContainText(
      "Дослідження глибини ще не запускалося",
    );
    await page.getByTestId("depth-train").click();
    await expect(page.getByTestId("retrain-dialog")).toBeVisible();
    await expect(page.getByTestId("retrain-model")).toContainText("Дослідження глибини MLP");
    await page.keyboard.press("Escape");
  } else {
    // the page charts the active depth sweep, else the newest one
    const first = (sweeps.models.find((m) => m.active) ??
      sweeps.models[0]) as ModelsResponse["models"][number];
    const detail = (await (
      await request.get(`/api/models/${encodeURIComponent(first.id)}`)
    ).json()) as ModelDetail;
    await expect(page.getByTestId("depth-sweep-chart-plot")).toHaveAttribute("data-ready", "true");
    await page
      .getByTestId("depth-sweep-chart")
      .getByRole("button", { name: "Показати таблицю даних" })
      .click();
    await expect(page.getByTestId("depth-sweep-chart-table").locator("tbody tr")).toHaveCount(
      detail.curves.testLoss?.length ?? -1,
    );
    await expect(page.getByTestId("depth-stats")).toContainText(String(detail.metrics.bestDepth));
  }

  // fig 4.6: the series are not exposed by any endpoint, so the section says so instead of faking a chart
  const rl = page.getByTestId("rl-dynamics-card");
  await expect(rl).toContainText("недоступні через API");
  await expect(rl).toContainText("ams solve P3 --variant adaptive");
  await expect(rl.locator("canvas, svg[role=img]")).toHaveCount(0);
});

test("heuristic vs RL: the policy evaluation and the live table 4.3 render, with the parity note", async ({
  page,
  request,
}) => {
  const models = (await (await request.get("/api/models")).json()) as ModelsResponse;
  const policy = models.models.find((m) => m.kind === "rl-policy" && m.source === "bundled");
  expect(policy).toBeTruthy();
  await openRegistry(page);

  const card = page.getByTestId("comparison-card");
  await expect(card).toBeVisible();
  const note = page.getByTestId("parity-note");
  await expect(note).toContainText("на рівні евристики");
  await expect(note).toContainText("не краща");
  await expect(note).toContainText("обчислені, а не взяті з тези");

  // policy vs heuristic vs coarse, straight from the model's evaluation metrics
  const evalTable = page.getByTestId("policy-eval-table");
  await expect(evalTable.locator("tbody tr")).toHaveCount(
    3 *
      models.models.filter(
        (m) => m.kind === "rl-policy" && typeof m.metrics.policyMeanReward === "number",
      ).length,
  );
  const reward = Math.abs(policy?.metrics.policyMeanReward ?? 0);
  await expect(evalTable).toContainText(String(Number(reward.toPrecision(4))).replace(".", ","));
  await expect(page.getByTestId("policy-delta").first()).toContainText("політика − евристика");

  // table 4.3 computed live: 4 profiles × (reference, coarse, adaptive, equal-nodes uniform)
  const live = page.getByTestId("t43-table");
  await expect(live).toBeVisible({ timeout: 60_000 });
  await expect(page.getByTestId("t43-row")).toHaveCount(16);
  await expect(live).toContainText("Адаптивна (евристика Δx)");
  await expect(live).toContainText("Еталон (дрібна сітка)");
  // thesis values live in labelled, italic reference columns only
  await expect(live.getByRole("columnheader", { name: /\(теза\)/ })).toHaveCount(2);
  await expect(card).toContainText("Наведено в тезі (лише довідка)");
});

test("the retrain dialog keeps the admin token in sessionStorage only and shows the server's refusal", async ({
  page,
}) => {
  const token = "e2e-not-a-real-token-123";
  await openRegistry(page);
  await expect(page.getByTestId("token-state")).toHaveText("Токен не збережено.");

  await page.getByTestId("retrain-open").click();
  const dialog = page.getByRole("dialog", { name: "Перенавчання з бази знань" });
  await expect(dialog).toBeVisible();

  // without a token nothing is sent
  await dialog.getByTestId("retrain-start").click();
  await expect(dialog).toContainText("Введіть токен адміністратора.");

  // options: model kind, profile, source, activate
  await expect(dialog.getByTestId("retrain-model")).toContainText("ML-предиктор");
  await expect(dialog.getByTestId("retrain-source")).toContainText(
    "База знань і синтетичні (both)",
  );
  await expect(
    dialog.getByTestId("retrain-profile").getByRole("radio", { name: "smoke" }),
  ).toBeChecked();
  await expect(dialog.getByTestId("retrain-activate")).not.toBeChecked();

  await dialog.getByLabel("Токен адміністратора").fill(token);
  const request = page.waitForRequest((r) => r.url().endsWith("/api/models/train"));
  await dialog.getByTestId("retrain-start").click();
  const sent = await request;
  expect(sent.headers().authorization).toBe(`Bearer ${token}`);
  expect(sent.url()).not.toContain(token);
  expect(JSON.parse(sent.postData() ?? "{}")).toMatchObject({
    model: "predictor",
    profile: "smoke",
    source: "both",
    activate: false,
  });

  const error = dialog.getByTestId("retrain-error");
  await expect(error).toBeVisible();
  expect(["admin_disabled", "unauthorized"]).toContain(await error.getAttribute("data-code"));
  await expect(error).toContainText(/503|401/);

  // the token lives in sessionStorage — and nowhere in localStorage
  const storage = await page.evaluate(() => ({
    session: sessionStorage.getItem("ams.adminToken"),
    localKeys: Object.keys(localStorage),
    localValues: Object.values(localStorage),
    localAdmin: localStorage.getItem("ams.adminToken"),
  }));
  expect(storage.session).toBe(token);
  expect(storage.localAdmin).toBeNull();
  expect(storage.localValues.some((v) => v.includes(token))).toBe(false);
  expect(storage.localKeys.some((k) => k.toLowerCase().includes("admin"))).toBe(false);

  await page.keyboard.press("Escape");
  await expect(dialog).toBeHidden();
  await expect(page.getByTestId("token-state")).toHaveText(
    "Токен збережено в sessionStorage цієї вкладки.",
  );

  // "forget token" clears it
  await page.getByTestId("forget-token").click();
  expect(await page.evaluate(() => sessionStorage.getItem("ams.adminToken"))).toBeNull();
  await expect(page.getByTestId("token-state")).toHaveText("Токен не збережено.");
  await page.getByTestId("retrain-open").click();
  await expect(page.getByLabel("Токен адміністратора")).toHaveValue("");
});

test("forgetting the token from inside the dialog works too", async ({ page }) => {
  await page.addInitScript(() => sessionStorage.setItem("ams.adminToken", "preset-token"));
  await openRegistry(page);
  await expect(page.getByTestId("token-state")).toHaveText(
    "Токен збережено в sessionStorage цієї вкладки.",
  );
  await page.getByTestId("retrain-open").click();
  await expect(page.getByLabel("Токен адміністратора")).toHaveValue("preset-token");
  await page.getByTestId("forget-token-dialog").click();
  await expect(page.getByLabel("Токен адміністратора")).toHaveValue("");
  expect(await page.evaluate(() => sessionStorage.getItem("ams.adminToken"))).toBeNull();
});

test("language and theme persist, and a phone viewport has no horizontal page scroll", async ({
  page,
}) => {
  await page.emulateMedia({ colorScheme: "light" });
  await openRegistry(page);
  await page
    .getByRole("group", { name: "Мова інтерфейсу" })
    .getByRole("button", { name: "English" })
    .click();
  await expect(page.getByRole("heading", { level: 1 })).toHaveText("ML/RL");
  await expect(page.getByRole("heading", { level: 2, name: "Model registry" })).toBeVisible();
  await page.getByRole("button", { name: "Dark theme" }).click();
  await page.reload();
  await expect(page.locator("html")).toHaveClass(/dark/);
  await expect(page.getByRole("heading", { level: 2, name: "Model registry" })).toBeVisible();
  await expect(page.getByTestId("parity-note")).toContainText("at parity with the heuristic");

  await page.setViewportSize({ width: 375, height: 800 });
  await page.goto("/ml-rl");
  await expect(page.getByTestId("curve-loss-plot")).toHaveAttribute("data-ready", "true");
  await expect(page.getByTestId("t43-table")).toBeVisible({ timeout: 60_000 });
  const overflow = await page.evaluate(
    () => document.documentElement.scrollWidth - window.innerWidth,
  );
  expect(overflow, "horizontal overflow on /ml-rl").toBeLessThanOrEqual(0);
});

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
      await openRegistry(page);
      await expect(page.getByTestId("curve-loss-plot")).toHaveAttribute("data-ready", "true");
      await expect(page.getByTestId("t43-table")).toBeVisible({ timeout: 60_000 });
      const results = await new AxeBuilder({ page })
        .withTags(["wcag2a", "wcag2aa", "wcag21aa"])
        .analyze();
      const serious = results.violations.filter(
        (v) => v.impact === "serious" || v.impact === "critical",
      );
      expect(
        serious.map((v) => `/ml-rl: ${v.id} (${v.nodes.length}) ${v.help}`),
        "axe violations on /ml-rl",
      ).toEqual([]);

      // the retrain dialog is part of the page too
      await page.getByTestId("retrain-open").click();
      const dialog = page.getByTestId("retrain-dialog");
      await expect(dialog).toBeVisible();
      // contrast is measured on the settled dialog, not while it fades in
      await expect.poll(() => dialog.evaluate((el) => getComputedStyle(el).opacity)).toBe("1");
      const dialogResults = await new AxeBuilder({ page })
        .withTags(["wcag2a", "wcag2aa", "wcag21aa"])
        .analyze();
      expect(
        dialogResults.violations
          .filter((v) => v.impact === "serious" || v.impact === "critical")
          .map(
            (v) =>
              `/ml-rl dialog: ${v.id} (${v.nodes.map((n) => n.target.join(" ")).join(" | ")}) ${v.help}`,
          ),
      ).toEqual([]);
    });
  }
}
