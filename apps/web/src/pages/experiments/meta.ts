import type { DictKey } from "../../i18n/dict.ts";

/** The experiments served by `GET /api/experiments` (SPEC §8 "Experiments"), in display order. */
export const EXPERIMENT_IDS = [
  "t4.1",
  "t4.2",
  "t4.3",
  "t4.4",
  "t4.6",
  "optics",
  "scaling",
] as const;
export type ExperimentId = (typeof EXPERIMENT_IDS)[number];

export function isExperimentId(id: string | undefined): id is ExperimentId {
  return (EXPERIMENT_IDS as readonly string[]).includes(id ?? "");
}

export interface ExperimentMeta {
  /** Section / figure references of the thesis. */
  ref: DictKey;
  /** One-sentence description of what is computed. */
  desc: DictKey;
  /** Problem solved by the experiment (P1…P6). */
  problem: DictKey;
  /** The page needs the heavy arrays of the payload (`?full=1`). */
  full: boolean;
  /** Every number is produced by the virtual-cluster simulation. */
  simulated: boolean;
}

export const META: Record<ExperimentId, ExperimentMeta> = {
  "t4.1": {
    ref: "experiments.ref.t4.1",
    desc: "experiments.desc.t4.1",
    problem: "experiments.problem.P1",
    full: false,
    simulated: false,
  },
  "t4.2": {
    ref: "experiments.ref.t4.2",
    desc: "experiments.desc.t4.2",
    problem: "experiments.problem.P1",
    full: false,
    simulated: false,
  },
  "t4.3": {
    ref: "experiments.ref.t4.3",
    desc: "experiments.desc.t4.3",
    problem: "experiments.problem.P3",
    full: false,
    simulated: false,
  },
  "t4.4": {
    ref: "experiments.ref.t4.4",
    desc: "experiments.desc.t4.4",
    problem: "experiments.problem.P4",
    full: false,
    simulated: false,
  },
  "t4.6": {
    ref: "experiments.ref.t4.6",
    desc: "experiments.desc.t4.6",
    problem: "experiments.problem.P2",
    full: false,
    simulated: false,
  },
  optics: {
    ref: "experiments.ref.optics",
    desc: "experiments.desc.optics",
    problem: "experiments.problem.P5",
    full: true,
    simulated: false,
  },
  scaling: {
    ref: "experiments.ref.scaling",
    desc: "experiments.desc.scaling",
    problem: "experiments.problem.P6",
    full: false,
    simulated: true,
  },
};

/** The two ML experiments live on the ML/RL page (sections with exactly these ids). */
export const ML_LINKS = [
  {
    id: "depth-sweep",
    to: "/ml-rl#depth-sweep",
    title: "experiments.ml.depth.title",
    desc: "experiments.ml.depth.desc",
    ref: "experiments.ref.depth",
  },
  {
    id: "rl-dynamics",
    to: "/ml-rl#rl-dynamics",
    title: "experiments.ml.rl.title",
    desc: "experiments.ml.rl.desc",
    ref: "experiments.ref.rl",
  },
] as const satisfies readonly {
  id: string;
  to: string;
  title: DictKey;
  desc: DictKey;
  ref: DictKey;
}[];
