import { type ProblemSpec, ProblemSpecSchema } from "./problems.ts";

/** One validation problem, with a dotted path into the input (e.g. `params.lambda.0`). */
export interface ValidationIssue {
  path: string;
  code: string;
  message: string;
}

export type ValidationResult =
  | { valid: true; spec: ProblemSpec }
  | { valid: false; issues: ValidationIssue[] };

/** Validate and normalize (apply defaults to) a ProblemSpec. Never throws. */
export function validateProblemSpec(input: unknown): ValidationResult {
  const parsed = ProblemSpecSchema.safeParse(input);
  if (parsed.success) return { valid: true, spec: parsed.data };
  return {
    valid: false,
    issues: parsed.error.issues.map((issue) => ({
      path: issue.path.map(String).join("."),
      code: issue.code,
      message: issue.message,
    })),
  };
}
