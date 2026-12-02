/**
 * Black-box access to the `ams` CLI for the intelligence tests: spawn the bundled binary as a
 * process and parse its JSON output. Nothing here imports product code.
 */
import { execFile, spawnSync } from "node:child_process";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { promisify } from "node:util";
import type { Json } from "./helpers.ts";

const bin = path.resolve(import.meta.dirname, "../packages/core/bin/ams.mjs");

export interface AmsResult {
  code: number | null;
  stdout: string;
  stderr: string;
}

export function ams(args: string[], input?: string): AmsResult {
  const r = spawnSync(process.execPath, [bin, ...args], {
    encoding: "utf8",
    input,
    maxBuffer: 64 * 1024 * 1024,
  });
  return { code: r.status, stdout: r.stdout, stderr: r.stderr };
}

/** Run a command that must succeed and return its parsed stdout JSON. */
export function amsJson(args: string[], input?: string): Json {
  const r = ams(args, input);
  if (r.code !== 0)
    throw new Error(`ams ${args.join(" ")} exited ${r.code}\n${r.stdout}\n${r.stderr}`);
  return JSON.parse(r.stdout);
}

let dir: string | undefined;
let counter = 0;

/** Write JSON to a temp file and return its path. */
export function tmpJson(content: unknown): string {
  dir ??= mkdtempSync(path.join(tmpdir(), "ams-int-"));
  const file = path.join(dir, `spec-${counter++}.json`);
  writeFileSync(file, JSON.stringify(content));
  return file;
}

export const FIXTURE = "thesis-dashboard-example";

/** The named fixture as a ProblemSpec (via `ams fixtures`), optionally patched. */
export function fixtureSpec(
  patch: Record<string, unknown> = {},
  overrides: Record<string, unknown> = {},
): Json {
  const spec = amsJson(["fixtures", FIXTURE]);
  return { ...spec, ...patch, featureOverrides: { ...spec.featureOverrides, ...overrides } };
}

/** Kahn's algorithm in the test: true when the edge list over `ids` is acyclic and well-formed. */
export function isAcyclic(ids: string[], edges: { from: string; to: string }[]): boolean {
  const indeg = new Map(ids.map((id) => [id, 0]));
  const succ = new Map(ids.map((id) => [id, [] as string[]]));
  for (const e of edges) {
    if (!indeg.has(e.from) || !indeg.has(e.to)) return false;
    succ.get(e.from)?.push(e.to);
    indeg.set(e.to, (indeg.get(e.to) ?? 0) + 1);
  }
  const queue = ids.filter((id) => indeg.get(id) === 0);
  let seen = 0;
  while (queue.length) {
    const id = queue.pop() as string;
    seen++;
    for (const s of succ.get(id) ?? []) {
      indeg.set(s, (indeg.get(s) ?? 1) - 1);
      if (indeg.get(s) === 0) queue.push(s);
    }
  }
  return seen === ids.length;
}

const execFileAsync = promisify(execFile);

/**
 * Like {@link amsJson} but does not block the event loop: tests that talk HTTP to the Worker and run a
 * long CLI command in between must not freeze this process (idle keep-alive sockets would be closed
 * by the server meanwhile and the next request would fail).
 */
export async function amsJsonAsync(args: string[]): Promise<Json> {
  const { stdout } = await execFileAsync(process.execPath, [bin, ...args], {
    encoding: "utf8",
    maxBuffer: 64 * 1024 * 1024,
  });
  return JSON.parse(stdout);
}
