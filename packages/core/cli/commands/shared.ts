/**
 * Helpers shared by the CLI command modules: argument parsing and JSON output conventions.
 *
 * Exit codes (same as `ams.ts`): 0 success · 1 input read but invalid (JSON error object on
 * stdout, with Zod `issues` where applicable) · 2 usage / IO error (JSON on stderr) · 3 run
 * aborted (time budget) · 70 internal error.
 */
import { readFileSync } from "node:fs";

export function print(value: unknown): void {
  process.stdout.write(`${JSON.stringify(value, null, 2)}\n`);
}

/** Usage / IO failure: JSON on stderr, exit code 2. */
export function usageError(code: string, message: string): number {
  process.stderr.write(`${JSON.stringify({ error: { code, message } })}\n`);
  return 2;
}

/** Invalid input that was read successfully: JSON error on stdout, exit code 1. */
export function invalidInput(
  code: string,
  message: string,
  issues: Array<{ path: string; code: string; message: string }> = [],
): number {
  print({ error: { code, message, issues } });
  return 1;
}

export interface ParsedArgs {
  positional: string[];
  flags: Map<string, string | true>;
}

/** Flags taking a value; every other `--flag` is boolean. */
export function parseArgs(argv: string[], valueFlags: readonly string[]): ParsedArgs {
  const positional: string[] = [];
  const flags = new Map<string, string | true>();
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i] as string;
    if (!a.startsWith("--")) {
      positional.push(a);
      continue;
    }
    const eq = a.indexOf("=");
    const name = eq >= 0 ? a.slice(2, eq) : a.slice(2);
    if (valueFlags.includes(name)) {
      if (eq >= 0) flags.set(name, a.slice(eq + 1));
      else {
        const next = argv[i + 1];
        if (next === undefined) throw new FlagError(`flag --${name} needs a value`);
        flags.set(name, next);
        i++;
      }
    } else {
      flags.set(name, true);
    }
  }
  return { positional, flags };
}

export class FlagError extends Error {}

export function checkKnownFlags(args: ParsedArgs, known: readonly string[]): void {
  for (const name of args.flags.keys()) {
    if (!known.includes(name)) throw new FlagError(`unknown flag --${name}`);
  }
}

/** Reads `--params`-style values: inline JSON, `@file` (JSON file) or `-` (stdin). */
export function readJsonArg(value: string): unknown {
  let text = value;
  if (value.startsWith("@")) text = readFileSync(value.slice(1), "utf8");
  else if (value === "-") text = readFileSync(0, "utf8");
  return JSON.parse(text);
}
