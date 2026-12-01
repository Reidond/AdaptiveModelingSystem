import type { ApiErrorBody } from "../shared/api.ts";

/** Build the stable JSON error body used by every non-2xx response. */
export function errorBody(
  code: string,
  message: string,
  issues?: NonNullable<ApiErrorBody["error"]["issues"]>,
): ApiErrorBody {
  return { error: issues ? { code, message, issues } : { code, message } };
}
