/**
 * Admin token handling. The token is only ever kept in `sessionStorage` (cleared when the tab is
 * closed) under `ams.adminToken`; it is never written to `localStorage`, the URL or the query cache.
 */
import { ApiError } from "../../lib/api.ts";

export const ADMIN_TOKEN_KEY = "ams.adminToken";

export function readAdminToken(): string {
  try {
    return sessionStorage.getItem(ADMIN_TOKEN_KEY) ?? "";
  } catch {
    return "";
  }
}

export function saveAdminToken(token: string): void {
  try {
    sessionStorage.setItem(ADMIN_TOKEN_KEY, token);
  } catch {
    /* storage unavailable: the token lives in component state only */
  }
}

export function forgetAdminToken(): void {
  try {
    sessionStorage.removeItem(ADMIN_TOKEN_KEY);
  } catch {
    /* ignore */
  }
}

/** The failures an admin call can answer with, mapped to a dictionary key (else the server's message). */
export function adminErrorKind(error: unknown): "unauthorized" | "disabled" | "other" {
  if (error instanceof ApiError) {
    if (error.code === "unauthorized") return "unauthorized";
    if (error.code === "admin_disabled") return "disabled";
  }
  return "other";
}
