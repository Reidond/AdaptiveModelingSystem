/**
 * Named fixtures (ProblemSpec inputs). `thesis-dashboard-example` reproduces the task of the
 * thesis dashboard (fig. Д1): 2D, mesh 120, nonlinearity 0.75, coupling 0.68, heterogeneity 0.72.
 * With the default configuration it must classify as Intelligent (C ≥ C₂ = 0.65) and decompose
 * into 9×9 = 81 subtasks. P6 "hot spots" is its carrier problem (2D, FDM/AdaptiveFDM); the
 * features come from `featureOverrides`. The tolerance (1.2·10⁻⁴), time budget (15 s) and priorities
 * (α=1, β=0.6, γ=0.3) are fixture choices that make the adaptive-loop history long enough to show
 * the thesis-style progression (classic method → adaptive method → full decomposition).
 */
import { type ProblemSpec, type ProblemSpecInput, ProblemSpecSchema } from "../problems.ts";

export const FIXTURES: Record<string, ProblemSpecInput> = {
  "thesis-dashboard-example": {
    problem: "P6",
    title: "Thesis dashboard example (fig. Д1): 2D, mesh 120, ν=0.75, coupling=0.68, H=0.72",
    params: { scenario: "hotspots", mesh: 120, subtasks: 81 },
    tolerance: 1.2e-4,
    timeBudgetMs: 15000,
    objectives: { alpha: 1, beta: 0.6, gamma: 0.3 },
    featureOverrides: { G: 0.68, H: 0.72, nu: 0.75, coupling: 0.68, multiphysics: true },
  },
  "smooth-diffusion": {
    problem: "P1",
    title: "Smooth 1D diffusion (low complexity → base tier)",
    tolerance: 1e-2,
  },
  "layered-heat": {
    problem: "P3",
    title: "1D heat conduction, two-layer jump",
    params: { profile: "A" },
    tolerance: 1e-3,
  },
  "multilayer-optics": {
    problem: "P5",
    title: "TE multilayer optics stack",
    tolerance: 1e-3,
  },
};

export function fixtureNames(): string[] {
  return Object.keys(FIXTURES);
}

export function fixtureSpec(name: string): ProblemSpec {
  const input = FIXTURES[name];
  if (!input) throw new Error(`unknown fixture: ${name} (known: ${fixtureNames().join(", ")})`);
  return ProblemSpecSchema.parse(input);
}
