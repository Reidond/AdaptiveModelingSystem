import type { ModelKind } from "../../../shared/api.ts";
import type { DictKey } from "../../i18n/dict.ts";
import { useI18n } from "../../i18n/index.tsx";

/** Statuses the registry uses; unknown ones are printed as they are. */
const STATUS_KEYS: Record<string, DictKey> = {
  ready: "mlrl.status.ready",
  training: "mlrl.status.training",
  failed: "mlrl.status.failed",
};

export function useStatusLabel(): (status: string) => string {
  const { t } = useI18n();
  return (status) => {
    const key = STATUS_KEYS[status];
    return key ? t(key) : status;
  };
}

const PLAIN: Record<string, DictKey> = {
  bestValLoss: "mlrl.m.bestValLoss",
  bestEpoch: "mlrl.m.bestEpoch",
  epochs: "mlrl.m.epochs",
  testNormalizedLoss: "mlrl.m.testNormalizedLoss",
  testN: "mlrl.m.testN",
  paramCount: "mlrl.m.paramCount",
  forwardMacs: "mlrl.m.forwardMacs",
  episodes: "mlrl.m.episodes",
  cellDecisions: "mlrl.m.cellDecisions",
  bcAccuracy: "mlrl.m.bcAccuracy",
  bestDepth: "mlrl.m.bestDepth",
  samples: "mlrl.m.samples",
  beatsHeuristic: "mlrl.m.beatsHeuristic",
  testBeatsHeuristic: "mlrl.m.testBeatsHeuristic",
  validationReward: "mlrl.m.validationReward",
  validationDelta: "mlrl.m.validationDelta",
  selectedIteration: "mlrl.m.selectedIteration",
  residualMargin: "mlrl.m.residualMargin",
};

/** 0/1 metrics shown as yes/no. */
const YES_NO = new Set(["beatsHeuristic", "testBeatsHeuristic"]);

/** Held-out comparison metrics (`heldOut…` = test split, `confirm…` = confirm split) by measure. */
const HELD: Record<string, DictKey> = {
  Tasks: "mlrl.h.tasks",
  PolicyReward: "mlrl.h.policyReward",
  PolicyRewardCiLo: "mlrl.h.policyRewardCiLo",
  PolicyRewardCiHi: "mlrl.h.policyRewardCiHi",
  HeuristicReward: "mlrl.h.heuristicReward",
  HeuristicRewardCiLo: "mlrl.h.heuristicRewardCiLo",
  HeuristicRewardCiHi: "mlrl.h.heuristicRewardCiHi",
  DeltaReward: "mlrl.h.deltaReward",
  DeltaCiLo: "mlrl.h.deltaCiLo",
  DeltaCiHi: "mlrl.h.deltaCiHi",
  WinRate: "mlrl.h.winRate",
  PolicyL2Percent: "mlrl.h.policyL2Percent",
  HeuristicL2Percent: "mlrl.h.heuristicL2Percent",
  PolicyNodeStepRatio: "mlrl.h.policyNodeStepRatio",
  HeuristicNodeStepRatio: "mlrl.h.heuristicNodeStepRatio",
  PolicyMeanNodes: "mlrl.h.policyMeanNodes",
  HeuristicMeanNodes: "mlrl.h.heuristicMeanNodes",
};

const SPLITS: Record<string, DictKey> = {
  heldOut: "mlrl.split.heldOut",
  confirm: "mlrl.split.confirm",
};

const BY_TARGET: Record<string, DictKey> = {
  testRmse: "mlrl.m.testRmse",
  testR2: "mlrl.m.testR2",
  testRelErrPct: "mlrl.m.testRelErrPct",
};

const TARGETS: Record<string, DictKey> = {
  timeMs: "mlrl.target.timeMs",
  error: "mlrl.target.error",
  nodes: "mlrl.target.nodes",
  workOverEstimate: "mlrl.target.workOverEstimate",
};

const BY_WHO: Record<string, DictKey> = {
  MeanReward: "mlrl.m.meanReward",
  L2Percent: "mlrl.m.l2Percent",
  CostRatio: "mlrl.m.costRatio",
  Nx: "mlrl.m.nx",
};

const WHO: Record<string, DictKey> = {
  policy: "mlrl.who.policy",
  heuristic: "mlrl.who.heuristic",
  coarse: "mlrl.who.coarse",
};

/** Headline metrics shown in the registry table, per kind (the full list is on the model card). */
export const HEADLINE: Record<ModelKind, readonly string[]> = {
  "mlp-predictor": ["testNormalizedLoss", "testR2_timeMs", "testR2_error", "testR2_nodes"],
  "rl-policy": [
    "beatsHeuristic",
    "confirmDeltaReward",
    "policyMeanReward",
    "heuristicMeanReward",
    "bcAccuracy",
  ],
  "scheduler-cost": ["testR2_workOverEstimate", "testNormalizedLoss"],
  "depth-sweep": ["bestDepth", "samples"],
};

/** Localized names and number formats of the trainer's metric keys (unknown keys are shown as they are). */
export function useMetricFormat() {
  const { t, fmt } = useI18n();
  const label = (key: string): string => {
    const plain = PLAIN[key];
    if (plain) return t(plain);
    const target = /^(testRmse|testR2|testRelErrPct)_(.+)$/.exec(key);
    if (target) {
      const base = BY_TARGET[target[1] as string];
      const name = TARGETS[target[2] as string];
      if (base) return t(base, { target: name ? t(name) : (target[2] as string) });
    }
    const who = /^(policy|heuristic|coarse)(MeanReward|L2Percent|CostRatio|Nx)$/.exec(key);
    if (who) {
      const base = BY_WHO[who[2] as string];
      const name = WHO[who[1] as string];
      if (base && name) return t(base, { who: t(name) });
    }
    const held = /^(heldOut|confirm)([A-Z].*)$/.exec(key);
    if (held) {
      const base = HELD[held[2] as string];
      const split = SPLITS[held[1] as string];
      if (base && split) return t(base, { split: t(split) });
    }
    return key;
  };
  /** `key` (when known) lets 0/1 flags read yes/no. */
  const value = (v: number, key?: string): string =>
    key !== undefined && YES_NO.has(key)
      ? t(v === 1 ? "common.yes" : "common.no")
      : Number.isInteger(v) && Math.abs(v) >= 1
        ? fmt.int(v)
        : fmt.sig(v, 4);
  return { label, value };
}
