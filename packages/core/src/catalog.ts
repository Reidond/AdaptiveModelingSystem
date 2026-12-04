/**
 * Catalogs exported for the UI and API: problem catalog (P1–P6) and method catalog (M).
 */
import { z } from "zod";
import type { MethodId } from "./domain.ts";
import {
  PROBLEM_PARAM_SCHEMAS,
  type ProblemId,
  type ProblemSpec,
  ProblemSpecSchema,
} from "./problems.ts";

export interface Localized {
  uk: string;
  en: string;
}

// ───────────────────────────── problems ─────────────────────────────

export interface ProblemCatalogEntry {
  id: ProblemId;
  name: Localized;
  description: Localized;
  /** Spatial dimension of the domain. */
  dimension: 1 | 2 | 3;
  /** Thesis section the problem reproduces. */
  thesisRef: string;
  /** Methods able to solve it (ids from the method catalog). */
  methods: MethodId[];
  /** Fully normalized default spec — every parameter at its SPEC §4 default. */
  defaultSpec: ProblemSpec;
  /** JSON Schema (draft 2020-12) of `params`. */
  paramSchema: unknown;
}

interface ProblemMeta {
  name: Localized;
  description: Localized;
  dimension: 1 | 2 | 3;
  thesisRef: string;
  methods: MethodId[];
}

const PROBLEM_META: Record<ProblemId, ProblemMeta> = {
  P1: {
    name: {
      uk: "1D дифузія з аналітичним розв'язком",
      en: "1D diffusion with analytic solution",
    },
    description: {
      uk: "u_t = D·u_xx на [−1; 1]; дрібна рівномірна сітка й адаптивна сітка порівнюються з аналітичним розв'язком.",
      en: "u_t = D·u_xx on [−1, 1]; uniform fine grid vs adaptive grid against the analytic solution.",
    },
    dimension: 1,
    thesisRef: "4.1, table 4.1",
    methods: ["FDM", "AdaptiveFDM", "FEM", "AdaptiveFEM"],
  },
  P2: {
    name: {
      uk: "1D дифузія з адаптивною сіткою",
      en: "1D diffusion with adaptive mesh",
    },
    description: {
      uk: "Демонстрація багаторівневої декомпозиції: адаптивні комірки FDM порівняно з рівномірними сітками.",
      en: "Multi-level decomposition demo: adaptive FDM cells vs uniform grids.",
    },
    dimension: 1,
    thesisRef: "4.5, table 4.6",
    methods: ["FDM", "AdaptiveFDM", "FEM", "AdaptiveFEM"],
  },
  P3: {
    name: {
      uk: "1D теплопровідність у неоднорідному середовищі",
      en: "1D heat conduction in a heterogeneous medium",
    },
    description: {
      uk: "u_t = (k(x)·u_x)_x, профілі A–D; випробувальна задача для RL-керування кроком Δx.",
      en: "u_t = (k(x)·u_x)_x, profiles A–D; testbed for RL control of the step Δx.",
    },
    dimension: 1,
    thesisRef: "4.3",
    methods: ["FDM", "AdaptiveFDM", "FEM", "AdaptiveFEM"],
  },
  P4: {
    name: { uk: "2D хвильове рівняння з демпфуванням", en: "2D damped wave equation" },
    description: {
      uk: "u_tt + γ·u_t = c²·Δu у прямокутнику з граничними умовами Діріхле; аналітична огинаюча e^(−γt/2).",
      en: "u_tt + γ·u_t = c²·Δu in a rectangle with Dirichlet boundaries; analytic envelope e^(−γt/2).",
    },
    dimension: 2,
    thesisRef: "4.3, table 4.4",
    methods: ["FDTD", "FDM", "FEM", "AdaptiveFEM"],
  },
  P5: {
    name: { uk: "Оптика багатошарової структури (TE-хвиля)", en: "TE multilayer optics" },
    description: {
      uk: "Матриці переносу при нормальному падінні, λ ∈ [400; 800] нм: T(λ), R(λ), |E(z,λ)|, адаптивна дискретизація спектра.",
      en: "Transfer matrices at normal incidence, λ ∈ [400, 800] nm: T(λ), R(λ), |E(z,λ)|, adaptive spectral sampling.",
    },
    dimension: 1,
    thesisRef: "4.2, 4.5, fig. 4.14",
    methods: ["TMM", "RCWA"],
  },
  P6: {
    name: { uk: "Сценарії паралельної продуктивності", en: "Parallel performance scenarios" },
    description: {
      uk: "Синтетичні графи підзадач: static / dynamic / dynamic+ML для p = 1..32, віртуальний кластер для великих p.",
      en: "Synthetic task graphs: static / dynamic / dynamic+ML for p = 1..32, virtual cluster for large p.",
    },
    dimension: 2,
    thesisRef: "4.4",
    methods: ["FDM", "AdaptiveFDM"],
  },
};

const PROBLEM_IDS = Object.keys(PROBLEM_META) as ProblemId[];

function buildProblemCatalog(): ProblemCatalogEntry[] {
  return PROBLEM_IDS.map((id) => {
    const meta = PROBLEM_META[id];
    return {
      id,
      ...meta,
      defaultSpec: ProblemSpecSchema.parse({ problem: id }),
      paramSchema: z.toJSONSchema(PROBLEM_PARAM_SCHEMAS[id], {
        io: "input",
        unrepresentable: "any",
      }),
    };
  });
}

/** Problem catalog P1–P6 with bilingual names, default specs and param JSON Schemas. */
export const problemCatalog: readonly ProblemCatalogEntry[] = buildProblemCatalog();

export function getProblem(id: ProblemId): ProblemCatalogEntry {
  const entry = problemCatalog.find((p) => p.id === id);
  if (!entry) throw new Error(`Unknown problem id: ${id}`);
  return entry;
}

// ───────────────────────────── methods ─────────────────────────────

export interface MethodCatalogEntry {
  id: MethodId;
  name: Localized;
  description: Localized;
  family:
    | "finite-difference"
    | "finite-element"
    | "finite-volume"
    | "boundary-element"
    | "transfer-matrix"
    | "spectral";
  /**
   * Whether a solver for this method exists in the system. The Decision Engine only chooses
   * among executable methods (SPEC §3.3); the others are catalog-only references.
   */
  executable: boolean;
  /** Milestone that delivers the implementation (informational). */
  implementedIn?: string;
  /** Problems the method is applicable to. */
  problems: ProblemId[];
  /** True if the method adapts its mesh/sampling to the solution. */
  adaptive: boolean;
}

/** Method catalog M = {FDM, FEM, FVM, BEM, FDTD, TMM, AdaptiveFDM …}. */
export const methodCatalog: readonly MethodCatalogEntry[] = [
  {
    id: "FDM",
    name: { uk: "Метод скінченних різниць", en: "Finite difference method" },
    description: {
      uk: "Рівномірні сітки; явні та неявні схеми.",
      en: "Uniform grids; explicit and implicit schemes.",
    },
    family: "finite-difference",
    executable: true,
    implementedIn: "M2a",
    problems: ["P1", "P2", "P3", "P4", "P6"],
    adaptive: false,
  },
  {
    id: "AdaptiveFDM",
    name: { uk: "Адаптивний FDM", en: "Adaptive FDM" },
    description: {
      uk: "Локальне згущення/розрідження сітки за індикатором градієнта та кривизни.",
      en: "Local mesh refinement/coarsening driven by a gradient/curvature indicator.",
    },
    family: "finite-difference",
    executable: true,
    implementedIn: "M2a",
    problems: ["P1", "P2", "P3", "P6"],
    adaptive: true,
  },
  {
    id: "FDTD",
    name: {
      uk: "Метод скінченних різниць у часовій області (FDTD)",
      en: "Finite-difference time-domain",
    },
    description: {
      uk: "Явна схема «чехарда» для хвильових задач.",
      en: "Explicit leapfrog scheme for wave problems.",
    },
    family: "finite-difference",
    executable: true,
    implementedIn: "M2a",
    problems: ["P4"],
    adaptive: false,
  },
  {
    id: "TMM",
    name: { uk: "Метод матриць переносу", en: "Transfer-matrix method" },
    description: {
      uk: "Точний розв'язок для плоскошарових структур; для них RCWA зводиться до TMM.",
      en: "Exact solution for planar stacks; RCWA reduces to TMM for them.",
    },
    family: "transfer-matrix",
    executable: true,
    implementedIn: "M2a",
    problems: ["P5"],
    adaptive: false,
  },
  {
    id: "FEM",
    name: { uk: "Метод скінченних елементів", en: "Finite element method" },
    description: {
      uk: "Лінійні елементи Лагранжа (1D) і білінійні елементи Q1 (2D); узгоджена матриця мас (діагональна — за вибором), θ-схема / схема Ньюмарка.",
      en: "Linear Lagrange (1D) and bilinear Q1 (2D) elements; consistent mass (lumped optional), θ-scheme / Newmark.",
    },
    family: "finite-element",
    executable: true,
    implementedIn: "M2c",
    problems: ["P1", "P2", "P3", "P4"],
    adaptive: false,
  },
  {
    id: "AdaptiveFEM",
    name: { uk: "Адаптивний FEM", en: "Adaptive FEM" },
    description: {
      uk: "h-згущення за індикатором нев'язки елемента / стрибка потоку на діадичній сітці з градацією 2:1.",
      en: "h-refinement driven by an element residual / flux-jump indicator on the dyadic 2:1 graded mesh.",
    },
    family: "finite-element",
    executable: true,
    implementedIn: "M2c",
    problems: ["P1", "P2", "P3", "P4"],
    adaptive: true,
  },
  {
    id: "FVM",
    name: { uk: "Метод скінченних об'ємів", en: "Finite volume method" },
    description: {
      uk: "Довідковий метод каталогу; не виконується: консервативна потокова схема AdaptiveFDM уже є схемою типу скінченних об'ємів.",
      en: "Catalog reference method, not executed: the conservative flux-form AdaptiveFDM scheme already is a finite-volume-like scheme.",
    },
    family: "finite-volume",
    executable: false,
    problems: [],
    adaptive: false,
  },
  {
    id: "BEM",
    name: { uk: "Метод граничних елементів", en: "Boundary element method" },
    description: {
      uk: "Довідковий метод каталогу; не виконується: потребує функції Гріна, що не підходить для нестаціонарної дифузії в неоднорідному середовищі.",
      en: "Catalog reference method, not executed: it needs a Green's function, which does not suit transient diffusion in a heterogeneous medium.",
    },
    family: "boundary-element",
    executable: false,
    problems: [],
    adaptive: false,
  },
  {
    id: "RCWA",
    name: {
      uk: "Строгий аналіз зв'язаних хвиль (RCWA)",
      en: "Rigorous coupled-wave analysis",
    },
    description: {
      uk: "Спектральний метод із дисертації; для плоскошарових структур еквівалентний TMM, тому окремо не виконується.",
      en: "The thesis' spectral method; equivalent to TMM for planar stacks, hence not executed separately.",
    },
    family: "spectral",
    executable: false,
    problems: ["P5"],
    adaptive: false,
  },
];

export function getMethod(id: MethodId): MethodCatalogEntry {
  const entry = methodCatalog.find((m) => m.id === id);
  if (!entry) throw new Error(`Unknown method id: ${id}`);
  return entry;
}

/** Methods the Decision Engine may select (SPEC §3.3). */
export function executableMethods(): MethodCatalogEntry[] {
  return methodCatalog.filter((m) => m.executable);
}
