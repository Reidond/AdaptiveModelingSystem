/**
 * Rule-based optimisation recommendations for a multilayer stack (thesis 4.2, JSON example).
 *
 * The output keeps the thesis' schema (`optimize_layers`, `add_intermediate_layer`,
 * `broadband_optimization`, layer indices 1-based) and adds computed numbers next to the
 * thesis' textual fields. Rules (λ₀ = centre of the wavelength range, qw(n) = λ₀/(4n)):
 *
 *  1. Quarter-wave: a layer whose thickness deviates by more than 10 % from the nearest odd
 *     multiple of qw gets `match_quarter_wave_condition`.
 *  2. Thicken the high-index layer: the layer with the highest n, if thinner than qw, gets
 *     `increase_field_localization` with range [qw, max(2d, 1.2·qw)].
 *  3. Intermediate layer: at the internal interface with the largest Fresnel reflectance
 *     ((Δn/Σn)²) above 0.5 %, insert a layer with n = √(n₁n₂) and thickness qw(n).
 *  4. Broadband: always reported, with the current mean transmission and ripple.
 */
import type { OpticalStack } from "./tmm.ts";

export interface LayerRecommendation {
  layer_index: number;
  recommendation?: string;
  reason?: string;
  target_wavelength_nm?: number;
  current_thickness_nm: number;
  /** Thesis wording, e.g. "approx λ/(4n)". */
  recommended_thickness_nm?: string;
  /** Computed numeric value of that formula. */
  computed_thickness_nm?: number;
  recommended_thickness_range_nm?: [number, number];
  deviation_percent?: number;
  notes: string;
  notes_en: string;
}

export interface Recommendations {
  optimize_layers: LayerRecommendation[];
  add_intermediate_layer: {
    between_layers: [number, number];
    recommended_refractive_index: number;
    recommended_thickness_nm: number;
    interface_reflectance: number;
    reason: string;
    notes: string;
    notes_en: string;
  } | null;
  broadband_optimization: {
    target_range_nm: [number, number];
    approach: string;
    reference_wavelength_nm: number;
    adaptive_methods: string[];
    mean_transmission: number;
    transmission_ripple: number;
    notes: string;
    notes_en: string;
  };
}

const round1 = (x: number): number => Math.round(x * 10) / 10;

export function recommendFor(
  stack: OpticalStack,
  range: readonly [number, number],
  spectrum: { T: readonly number[] },
): Recommendations {
  const lambda0 = 0.5 * (range[0] + range[1]);
  const qw = (n: number) => lambda0 / (4 * n);
  const layers = stack.layers;
  const optimize: LayerRecommendation[] = [];

  // Rule 1 — quarter-wave condition.
  layers.forEach((l, j) => {
    const q = qw(l.n);
    const oddMultiple = Math.max(1, 2 * Math.round((l.d / q - 1) / 2) + 1);
    const target = oddMultiple * q;
    const dev = Math.abs(l.d - target) / target;
    if (dev > 0.1) {
      optimize.push({
        layer_index: j + 1,
        recommendation: "match_quarter_wave_condition",
        target_wavelength_nm: lambda0,
        current_thickness_nm: l.d,
        recommended_thickness_nm: "approx λ/(4n)",
        computed_thickness_nm: round1(target),
        deviation_percent: round1(dev * 100),
        notes: "Узгодити товщину шару з чвертьхвильовою умовою для конструктивної інтерференції",
        notes_en:
          "Match the layer thickness to the quarter-wave condition for constructive interference",
      });
    }
  });

  // Rule 2 — thicken the highest-index layer when it is thinner than a quarter wave.
  let hi = 0;
  layers.forEach((l, j) => {
    if (l.n > (layers[hi]?.n ?? 0)) hi = j;
  });
  const hiLayer = layers[hi];
  if (hiLayer && hiLayer.d < qw(hiLayer.n)) {
    const lo = Math.round(qw(hiLayer.n));
    const up = Math.round(Math.max(2 * hiLayer.d, 1.2 * qw(hiLayer.n)));
    optimize.push({
      layer_index: hi + 1,
      current_thickness_nm: hiLayer.d,
      recommended_thickness_range_nm: [lo, up],
      reason: "increase_field_localization",
      notes: `Збільшити товщину шару з найвищим показником заломлення (n=${hiLayer.n})`,
      notes_en: `Thicken the highest-index layer (n=${hiLayer.n})`,
    });
  }

  // Rule 3 — intermediate layer at the internal interface with the strongest reflection.
  let intermediate: Recommendations["add_intermediate_layer"] = null;
  let bestR = 0.005;
  for (let j = 0; j < layers.length - 1; j++) {
    const a = (layers[j] as (typeof layers)[number]).n;
    const b = (layers[j + 1] as (typeof layers)[number]).n;
    const refl = ((a - b) / (a + b)) ** 2;
    if (refl > bestR) {
      bestR = refl;
      const nInt = Math.sqrt(a * b);
      intermediate = {
        between_layers: [j + 1, j + 2],
        recommended_refractive_index: Math.round(nInt * 1000) / 1000,
        recommended_thickness_nm: Math.round(qw(nInt)),
        interface_reflectance: refl,
        reason: "reduce_reflection_due_to_index_contrast",
        notes: "Вставити проміжний шар або реалізувати градієнтний перехід",
        notes_en: "Insert an intermediate layer or realise a graded transition",
      };
    }
  }

  // Rule 4 — broadband optimisation (always).
  const T = spectrum.T;
  const meanT = T.reduce((s, v) => s + v, 0) / Math.max(1, T.length);
  const ripple = Math.max(...T) - Math.min(...T);
  return {
    optimize_layers: optimize,
    add_intermediate_layer: intermediate,
    broadband_optimization: {
      target_range_nm: [range[0], range[1]],
      approach: "geometry_optimization",
      reference_wavelength_nm: lambda0,
      adaptive_methods: ["genetic_algorithm", "spectral_T_weighting"],
      mean_transmission: meanT,
      transmission_ripple: ripple,
      notes:
        "Оптимізувати геометрію структури або використати адаптивну оптимізацію з урахуванням спектральної чутливості",
      notes_en:
        "Optimise the stack geometry or use adaptive optimisation weighted by the spectral sensitivity",
    },
  };
}
