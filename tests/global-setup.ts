/**
 * Prepares the black boxes the tests talk to:
 *  1. builds the `ams` CLI bundle (`pnpm --filter @ams/core build`);
 *  2. unless `E2E_BASE_URL` is set, applies local D1 migrations with `cf` and starts the dev
 *     server (`cf dev`), waiting for `/api/health`.
 * The base URL is handed to tests through Vitest's `provide`/`inject`.
 */
import { type ChildProcess, execFileSync, spawn } from "node:child_process";
import { randomBytes } from "node:crypto";
import { readFileSync } from "node:fs";
import path from "node:path";
import type { TestProject } from "vitest/node";

declare module "vitest" {
  export interface ProvidedContext {
    baseUrl: string;
    /** Admin token of the Worker under test (empty when unknown: admin tests are skipped). */
    adminToken: string;
  }
}

const root = path.resolve(import.meta.dirname, "..");
const port = Number(process.env.AMS_TEST_PORT ?? 5191);

let server: ChildProcess | undefined;

/** `ADMIN_TOKEN` from the developer's own (git-ignored) `apps/web/.dev.vars`, if any. */
function devVarsToken(): string | undefined {
  try {
    const text = readFileSync(path.join(root, "apps/web/.dev.vars"), "utf8");
    const m = /^\s*ADMIN_TOKEN\s*=\s*(.+?)\s*$/m.exec(text);
    return m?.[1]?.replace(/^["']|["']$/g, "");
  } catch {
    return undefined;
  }
}
const log: string[] = [];

async function waitForHealth(baseUrl: string, timeoutMs: number): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  let last = "no response";
  while (Date.now() < deadline) {
    if (server && server.exitCode !== null) {
      throw new Error(`dev server exited with ${server.exitCode}\n${log.join("")}`);
    }
    try {
      const res = await fetch(`${baseUrl}/api/health`);
      if (res.ok) return;
      last = `HTTP ${res.status}`;
    } catch (e) {
      last = (e as Error).message;
    }
    await new Promise((r) => setTimeout(r, 500));
  }
  throw new Error(
    `${baseUrl}/api/health not ready after ${timeoutMs}ms (${last})\n${log.join("")}`,
  );
}

export default async function setup(project: TestProject): Promise<() => Promise<void>> {
  execFileSync("pnpm", ["--filter", "@ams/core", "build"], { cwd: root, stdio: "inherit" });

  const external = process.env.E2E_BASE_URL?.replace(/\/+$/, "");
  if (external) {
    project.provide("baseUrl", external);
    project.provide("adminToken", process.env.E2E_ADMIN_TOKEN ?? "");
    return async () => {};
  }

  // Secret of the admin endpoints (POST /api/models/train …), handed to `cf dev` through its process
  // environment: no file is written, so a developer's own `apps/web/.dev.vars` is never touched. If that
  // file defines ADMIN_TOKEN itself it applies in the Worker, so the tests use that value.
  const adminToken = devVarsToken() ?? `test-${randomBytes(18).toString("hex")}`;
  project.provide("adminToken", adminToken);

  execFileSync("pnpm", ["--filter", "@ams/web", "db:migrate:local"], {
    cwd: root,
    stdio: "inherit",
  });

  server = spawn(
    "pnpm",
    [
      "--filter",
      "@ams/web",
      "exec",
      "cf",
      "dev",
      "--",
      "--host",
      "127.0.0.1",
      "--port",
      String(port),
      "--strictPort",
    ],
    {
      cwd: root,
      detached: true,
      stdio: ["ignore", "pipe", "pipe"],
      env: { ...process.env, ADMIN_TOKEN: adminToken },
    },
  );
  server.stdout?.on("data", (d: Buffer) => log.push(d.toString()));
  server.stderr?.on("data", (d: Buffer) => log.push(d.toString()));

  const baseUrl = `http://127.0.0.1:${port}`;
  await waitForHealth(baseUrl, 150_000);
  project.provide("baseUrl", baseUrl);

  return async () => {
    if (server?.pid) {
      try {
        process.kill(-server.pid, "SIGTERM"); // whole process group: vite + workerd
      } catch {
        /* already gone */
      }
    }
  };
}
