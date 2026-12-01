/**
 * RunCoordinator — Durable Object per run (SQLite storage).
 *
 * M1 stub: stores a status and answers a ping. M3a turns it into the run state machine with
 * WebSocket progress and edge fan-out of subtasks (SPEC §7).
 */
import { DurableObject } from "cloudflare:workers";

export type RunStatus = "idle" | "queued" | "running" | "succeeded" | "failed" | "cancelled";

export interface PingResult {
  ok: true;
  status: RunStatus;
  /** How many pings this object instance's storage has seen (proves SQLite persistence). */
  pings: number;
  storage: "sqlite";
}

export class RunCoordinator extends DurableObject<Env> {
  constructor(ctx: DurableObjectState, env: Env) {
    super(ctx, env);
    ctx.blockConcurrencyWhile(async () => {
      ctx.storage.sql.exec(
        "CREATE TABLE IF NOT EXISTS run_state (key TEXT PRIMARY KEY, value TEXT NOT NULL)",
      );
    });
  }

  private read(key: string): string | undefined {
    const row = this.ctx.storage.sql
      .exec<{ value: string }>("SELECT value FROM run_state WHERE key = ?", key)
      .toArray()[0];
    return row?.value;
  }

  private write(key: string, value: string): void {
    this.ctx.storage.sql.exec(
      "INSERT INTO run_state (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value",
      key,
      value,
    );
  }

  async getStatus(): Promise<RunStatus> {
    return (this.read("status") as RunStatus | undefined) ?? "idle";
  }

  async setStatus(status: RunStatus): Promise<RunStatus> {
    this.write("status", status);
    return status;
  }

  async ping(): Promise<PingResult> {
    const pings = Number(this.read("pings") ?? "0") + 1;
    this.write("pings", String(pings));
    return { ok: true, status: await this.getStatus(), pings, storage: "sqlite" };
  }
}
