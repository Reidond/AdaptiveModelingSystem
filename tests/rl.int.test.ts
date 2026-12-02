/**
 * Black-box tests of the P3 Δx policy tooling (M3e): the held-out evaluation harness
 * (`ams rl-eval`), the privileged-oracle teacher mode, best-checkpoint selection and the residual
 * policy of `ams train ppo`. The CLI is spawned as a process; nothing imports product code.
 *
 * Smoke budgets only. Nothing here asserts that a trained policy *wins*: whether it does is a result
 * to read in the report (docs/ML.md), the tests check that every report is well formed and
 * internally consistent.
 */
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { beforeAll, describe, expect, it } from "vitest";
import { ams, amsJson } from "./ams-cli.ts";
import type { Json } from "./helpers.ts";

const out = mkdtempSync(path.join(tmpdir(), "ams-rl-"));
const file = (name: string): string => path.join(out, name);
const BUDGET_MS = 300_000;

const ORACLE = '{"refineTol":2e-7,"coarsenRatio":256}';

describe("ams rl-eval — held-out evaluation harness", () => {
  let validation: Json;
  beforeAll(() => {
    validation = amsJson([
      "rl-eval",
      "--split",
      "validation",
      "--tasks",
      "4",
      "--oracle",
      ORACLE,
      "--per-task",
    ]);
  }, BUDGET_MS);

  it("evaluates a balanced held-out set (profiles A–D) whose seeds lie outside the training range", () => {
    expect(validation.split).toBe("validation");
    expect(validation.tasks).toBe(4);
    expect(validation.taskList.map((t: Json) => t.profile)).toEqual(["A", "B", "C", "D"]);
    // Training tasks draw seeds in [1, 100000]; the held-out splits start above.
    for (const t of validation.taskList) expect(t.seed).toBeGreaterThan(100_000);
    expect(validation.splitSize).toBeGreaterThanOrEqual(16);
  });

  it("reports mean and 95 % CI of reward, L2 error and node-step ratio for every controller", () => {
    expect(validation.controllers.map((c: Json) => c.id)).toEqual([
      "heuristic",
      expect.stringContaining("oracle["),
    ]);
    for (const c of [...validation.controllers, validation.coarse]) {
      expect(c.n).toBe(4);
      for (const k of ["reward", "l2Percent", "nodeStepRatio", "l2TimeAvgPercent", "meanNodes"]) {
        const s = c[k];
        expect(Number.isFinite(s.mean)).toBe(true);
        expect(s.n).toBe(4);
        expect(s.ci95[0]).toBeLessThanOrEqual(s.mean + 1e-12);
        expect(s.ci95[1]).toBeGreaterThanOrEqual(s.mean - 1e-12);
      }
      // reward = −(α·L2 + β·cost) with α = 1, β = 0.1 (per task, then averaged)
      expect(c.reward.mean).toBeLessThan(0);
      expect(c.nodeStepRatio.mean).toBeGreaterThan(1);
      expect(c.perTask).toHaveLength(4);
    }
  });

  it("reward equals −(L2 + 0.1·cost) per task, with cost = 1 / node-step ratio", () => {
    for (const c of validation.controllers) {
      for (const row of c.perTask) {
        expect(row.reward).toBeCloseTo(-(row.l2Percent / 100 + 0.1 / row.nodeStepRatio), 9);
      }
    }
  });

  it("integrates the error over time for every controller, the coarse mesh included", () => {
    for (const c of [...validation.controllers, validation.coarse]) {
      // reward is scored at t = T, rewardTimeAvg with the time-averaged error (different quantities)
      const differs = c.perTask.some(
        (row: Json) => Math.abs(row.l2TimeAvgPercent - row.l2Percent) > 1e-9,
      );
      expect(differs, c.id).toBe(true);
      for (const row of c.perTask) {
        expect(row.rewardTimeAvg).toBeCloseTo(-(row.l2TimeAvgPercent / 100 + 0.1 * row.cost), 9);
      }
    }
  });

  it("pairs every controller with the heuristic baseline", () => {
    const [heuristic, oracle] = validation.controllers;
    expect(heuristic.vsHeuristic).toBeUndefined();
    const d = oracle.vsHeuristic.reward;
    expect(d.mean).toBeCloseTo(oracle.reward.mean - heuristic.reward.mean, 9);
    expect(d.ci95[0]).toBeLessThanOrEqual(d.mean);
    expect(d.ci95[1]).toBeGreaterThanOrEqual(d.mean);
    expect(d.winRate).toBeGreaterThanOrEqual(0);
    expect(d.winRate).toBeLessThanOrEqual(1);
    expect(typeof d.significantWin).toBe("boolean");
    // The uniform coarse mesh is far worse than the adaptive heuristic.
    expect(validation.coarse.vsHeuristic.reward.mean).toBeLessThan(0);
  });

  it("is deterministic and the test split is disjoint from the validation split", () => {
    // A rerun with fewer tasks reproduces the first rows exactly: same tasks (a balanced prefix), same
    // scores for every controller, the coarse mesh included.
    const again = amsJson([
      "rl-eval",
      "--split",
      "validation",
      "--tasks",
      "2",
      "--oracle",
      ORACLE,
      "--per-task",
    ]);
    expect(again.taskList).toEqual(validation.taskList.slice(0, 2));
    for (const [i, c] of [...again.controllers, again.coarse].entries()) {
      const first = [...validation.controllers, validation.coarse][i];
      expect(c.id).toBe(first.id);
      expect(c.perTask).toEqual(first.perTask.slice(0, 2));
    }
    const test = amsJson(["rl-eval", "--split", "test", "--tasks", "2"]);
    const confirm = amsJson(["rl-eval", "--split", "confirm", "--tasks", "2"]);
    const seeds = (r: Json): number[] => r.taskList.map((t: Json) => t.seed);
    for (const s of seeds(test)) {
      expect(s).toBeGreaterThan(200_000);
      expect(seeds(validation)).not.toContain(s);
    }
    for (const s of seeds(confirm)) {
      expect(s).toBeGreaterThan(300_000);
      expect(seeds(test)).not.toContain(s);
    }
    expect(confirm.splitSize).toBe(48);
  });

  it("rejects an unknown split and malformed flags with a usage error", () => {
    for (const args of [
      ["rl-eval", "--split", "train"],
      ["rl-eval", "--tasks", "0"],
      ["rl-eval", "--oracle", "{not json"],
      ["rl-eval", "--tuned-heuristic", "0.1"],
    ]) {
      const r = ams(args);
      expect(r.code, args.join(" ")).toBe(2);
      expect(JSON.parse(r.stderr).error.code).toBe("usage");
    }
  });

  it("a tuned-threshold heuristic is a controller of its own (diagnostic baseline)", () => {
    const r = amsJson([
      "rl-eval",
      "--split",
      "validation",
      "--tasks",
      "2",
      "--tuned-heuristic",
      "0.05:0.01,0.12:0.01",
    ]);
    const ids = r.controllers.map((c: Json) => c.id);
    expect(ids).toEqual([
      "heuristic",
      "heuristic[split=0.05,merge=0.01]",
      "heuristic[split=0.12,merge=0.01]",
    ]);
    // The default thresholds reproduce the baseline exactly.
    expect(r.controllers[1].vsHeuristic.reward.mean).toBe(0);
  });
});

describe("ams train ppo — teacher, checkpoint selection, residual policy (smoke)", () => {
  let model: Json;
  let summary: Json;
  let plain: Json;
  beforeAll(() => {
    summary = amsJson(["train", "ppo", "--profile", "smoke", "--seed", "3", "--out", out]);
    model = JSON.parse(readFileSync(path.join(out, "policy.json"), "utf8"));
    // The BC start alone (no teacher, 2 PPO iterations) — the "never worse than the start" path.
    const dir = path.join(out, "plain");
    amsJson([
      "train",
      "ppo",
      "--profile",
      "smoke",
      "--seed",
      "3",
      "--out",
      dir,
      "--config",
      '{"teacher":{"enabled":false},"iterations":2,"criticWarmupIterations":1,"warmStart":{"tasks":4,"epochs":6},"validation":{"tasks":2,"every":1},"testTasks":2,"confirmTasks":1,"residualMargins":[]}',
    ]);
    plain = JSON.parse(readFileSync(path.join(dir, "policy.json"), "utf8"));
  }, BUDGET_MS);

  it("starts at the BC policy (checkpoint 0), then DAgger rounds against the oracle, then PPO", () => {
    const cps = model.preprocessing.extra.checkpoints as Json[];
    expect(cps[0]).toMatchObject({ stage: "bc", iteration: 0 });
    const stages = cps.map((c) => c.stage);
    expect(stages.filter((s) => s === "dagger").length).toBe(2);
    expect(stages.filter((s) => s === "ppo").length).toBeGreaterThan(0);
    // bc, dagger…, ppo… in order
    expect([...new Set(stages)]).toEqual(["bc", "dagger", "ppo"]);
    expect(model.training.curves.valReward.length).toBe(cps.length);
    expect(model.training.curves.valDelta.length).toBe(cps.length);
  });

  it("ships the best validation checkpoint — never worse than the start on the validation split", () => {
    const cps = model.preprocessing.extra.checkpoints as Json[];
    const sel = model.preprocessing.extra.heldOut.selected;
    const bestCheckpoint = Math.max(...cps.map((c) => c.reward));
    expect(cps[0].reward).toBeLessThanOrEqual(bestCheckpoint);
    // The shipped validation reward is the best checkpoint's, or better with a residual margin.
    expect(sel.validationReward).toBeGreaterThanOrEqual(bestCheckpoint - 1e-12);
    expect(sel.validationReward).toBeGreaterThanOrEqual(cps[0].reward - 1e-12);
    const chosen = cps.find((c) => c.stage === sel.stage && c.iteration === sel.iteration);
    expect(chosen?.reward).toBeCloseTo(bestCheckpoint, 12);
    expect(sel.margin).toBeGreaterThanOrEqual(0);
    expect(model.preprocessing.extra.residualMargin).toBe(sel.margin);
  });

  it("reports the held-out test split with CIs, paired with the heuristic (no claim that it wins)", () => {
    const m = model.training.metrics;
    expect(m.heldOutTasks).toBe(4);
    expect(m.heldOutPolicyRewardCiLo).toBeLessThanOrEqual(m.heldOutPolicyReward);
    expect(m.heldOutPolicyRewardCiHi).toBeGreaterThanOrEqual(m.heldOutPolicyReward);
    expect(m.heldOutHeuristicRewardCiLo).toBeLessThanOrEqual(m.heldOutHeuristicReward);
    expect(m.heldOutDeltaReward).toBeCloseTo(m.heldOutPolicyReward - m.heldOutHeuristicReward, 9);
    expect([0, 1]).toContain(m.testBeatsHeuristic);
    expect(m.testBeatsHeuristic).toBe(m.heldOutDeltaCiLo > 0 ? 1 : 0);
    // The activation gate is the paired CI on the untouched confirm split (a different, disjoint task set).
    expect(m.confirmTasks).toBe(4);
    expect([0, 1]).toContain(m.beatsHeuristic);
    expect(m.beatsHeuristic).toBe(m.confirmDeltaCiLo > 0 ? 1 : 0);
    expect(m.confirmDeltaCiLo).toBeLessThanOrEqual(m.confirmDeltaReward);
    expect(m.confirmDeltaReward).toBeCloseTo(m.confirmPolicyReward - m.confirmHeuristicReward, 9);
    expect(m.heldOutWinRate).toBeGreaterThanOrEqual(0);
    expect(m.heldOutWinRate).toBeLessThanOrEqual(1);
    for (const k of ["heldOutPolicyNodeStepRatio", "heldOutHeuristicNodeStepRatio"]) {
      expect(m[k]).toBeGreaterThan(1);
    }
    // The summary travelling with the model file agrees with the flat metrics.
    const h = model.preprocessing.extra.heldOut;
    expect(h.tasks).toBe(4);
    expect(h.policy.reward.mean).toBeCloseTo(m.heldOutPolicyReward, 12);
    expect(h.policy.vsHeuristic.reward.ci95[0]).toBeCloseTo(m.heldOutDeltaCiLo, 12);
    expect(h.beatsHeuristic).toBe(m.testBeatsHeuristic === 1);
    expect(h.confirm.beatsHeuristic).toBe(m.beatsHeuristic === 1);
    expect(h.confirm.tasks).toBe(4);
    expect(h.selected.label).toMatch(/DAgger student|behaviour-cloned|heuristic Δx/);
    // `ams train` prints the same numbers.
    expect(summary.heldOut.reward.delta.mean).toBeCloseTo(m.heldOutDeltaReward, 12);
  });

  it("is reproducible: `ams rl-eval --model` on the test split matches the report in the model file", () => {
    const r = amsJson([
      "rl-eval",
      "--split",
      "test",
      "--tasks",
      "4",
      "--model",
      path.join(out, "policy.json"),
    ]);
    const policy = r.controllers[1];
    expect(policy.reward.mean).toBeCloseTo(model.training.metrics.heldOutPolicyReward, 9);
    expect(r.controllers[0].reward.mean).toBeCloseTo(
      model.training.metrics.heldOutHeuristicReward,
      9,
    );
  });

  it("residual margin above any probability gap never overrides the heuristic (policy ≡ heuristic)", () => {
    const r = amsJson([
      "rl-eval",
      "--split",
      "validation",
      "--tasks",
      "2",
      "--model",
      path.join(out, "policy.json"),
      "--margins",
      "1.01",
    ]);
    const residual = r.controllers.find((c: Json) => c.label.includes("residual(1.01)"));
    expect(residual).toBeDefined();
    expect(residual.vsHeuristic.reward.mean).toBe(0);
    expect(residual.vsHeuristic.reward.winRate).toBe(0);
  });

  it("without the teacher there are no DAgger checkpoints, and the shipped policy is never below the BC start", () => {
    const cps = plain.preprocessing.extra.checkpoints as Json[];
    expect(cps[0]).toMatchObject({ stage: "bc", iteration: 0 });
    expect(cps.some((c) => c.stage === "dagger")).toBe(false);
    expect(cps.length).toBeGreaterThan(1);
    const sel = plain.preprocessing.extra.heldOut.selected;
    expect(sel.validationReward).toBeGreaterThanOrEqual(cps[0].reward - 1e-12);
    expect(plain.training.metrics.heldOutTasks).toBe(2);
    // One confirm task has no confidence interval: the policy is never claimed to beat the heuristic.
    expect(plain.training.metrics.confirmTasks).toBe(1);
    expect(plain.training.metrics.beatsHeuristic).toBe(0);
  });

  it("scores checkpoints with the training geometry guard: a policy trained on another mesh depth is the heuristic", () => {
    const dir = path.join(out, "levels2");
    const r = amsJson([
      "train",
      "ppo",
      "--profile",
      "smoke",
      "--seed",
      "5",
      "--out",
      dir,
      "--config",
      '{"env":{"levels":2},"teacher":{"rounds":1,"tasksPerRound":2},"iterations":1,"criticWarmupIterations":1,"warmStart":{"tasks":3,"epochs":4},"validation":{"tasks":2,"every":1},"testTasks":2,"confirmTasks":2,"residualMargins":[]}',
    ]);
    // The policy never acts on a mesh of another depth, so every checkpoint (and the held-out
    // report) is exactly the heuristic: the evaluation describes the controller that is shipped.
    for (const c of r.checkpoints) expect(Math.abs(c.delta)).toBeLessThan(1e-12);
    expect(Math.abs(r.heldOut.reward.delta.mean)).toBeLessThan(1e-12);
    const m = JSON.parse(readFileSync(path.join(dir, "policy.json"), "utf8"));
    expect(m.preprocessing.extra.env.levels).toBe(2);
  });

  it("falls back to the heuristic for a corrupted policy in `ams rl-eval`", () => {
    writeFileSync(file("bad-policy.json"), "not json");
    const r = amsJson([
      "rl-eval",
      "--split",
      "validation",
      "--tasks",
      "2",
      "--model",
      file("bad-policy.json"),
    ]);
    expect(Object.values(r.warnings).join(" ")).toMatch(/fallback/);
    expect(r.controllers[1].vsHeuristic.reward.mean).toBe(0);
  });
});
