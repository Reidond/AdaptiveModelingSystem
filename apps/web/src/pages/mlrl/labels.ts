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
  "rl-policy": ["policyMeanReward", "heuristicMeanReward", "bcAccuracy"],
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
    return key;
  };
  const value = (v: number): string =>
    Number.isInteger(v) && Math.abs(v) >= 1 ? fmt.int(v) : fmt.sig(v, 4);
  return { label, value };
}
