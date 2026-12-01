/**
 * Wire types shared by the Worker (producer) and the SPA (consumer).
 * Type-only: no runtime code, no platform globals.
 */

/** Stable error body for every non-2xx JSON response. */
export interface ApiErrorBody {
  error: {
    code: string;
    message: string;
    /** Present for `validation_error`. */
    issues?: { path: string; code: string; message: string }[];
  };
}

export type BindingStatus =
  | { status: "ok"; latencyMs: number; detail?: Record<string, unknown> }
  | { status: "error"; error: string };

export interface HealthResponse {
  name: string;
  version: string;
  gitSha: string;
  /** Build/dev mode of the Worker (`development` under `cf dev`, `production` when built). */
  mode: string;
  time: string;
  /** True when every binding reports `ok`. */
  ok: boolean;
  bindings: {
    db: BindingStatus;
    blobs: BindingStatus;
    runs: BindingStatus;
  };
}
