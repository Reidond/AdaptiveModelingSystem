/**
 * Heuristic RL controller fallback (SPEC §5.4: "gradient-threshold refinement"). A plug-in for
 * the `RLController` slot of the Decision Engine until the PPO policy of M3b exists: after a
 * failed iteration it proposes the same strategy on a mesh refined (error too high) or coarsened
 * (error far below ε and time over half the budget) by a factor of two. The proposal is only a
 * recommendation — the Decision Engine still runs it through χ and may reject it.
 */
import type { ControlState } from "../control.ts";
import type { RLController } from "../modules.ts";
import type { Strategy } from "../strategy.ts";

export class ThresholdRLController implements RLController {
  selectStrategy(state: ControlState): Strategy | null {
    const s = state.strategy;
    const e = state.efficiency;
    if (!s || !e || e.admissible) return null;
    const h = s.params.h;
    if (h === undefined) return null;
    const epsilon = s.params.epsilon;
    let factor = 1;
    if (!e.criteria.error) factor = 0.5;
    else if (!e.criteria.time && e.error < epsilon / 10) factor = 2;
    if (factor === 1) return null;
    const tau = s.params.tau === undefined ? undefined : s.params.tau * factor;
    return {
      ...s,
      params: { ...s.params, h: h * factor, ...(tau === undefined ? {} : { tau }) },
      source: "rl",
    };
  }
}
