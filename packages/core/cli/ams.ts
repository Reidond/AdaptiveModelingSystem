/**
 * `ams` — command-line surface of @ams/core. JSON on stdout, always.
 *
 *   ams catalog problems          problem catalog P1–P6 (defaults + param JSON Schemas)
 *   ams catalog methods           method catalog M (with `executable` flag)
 *   ams validate <file.json|->    validate + normalize a ProblemSpec (`-` reads stdin)
 *   ams solve <P1..P5> …          run a numerical solver (commands/solve.ts)
 *   ams experiment <id> …         recompute a thesis experiment (commands/experiment.ts)
 *   ams metrics <json|@file|->    SPEC §3.9 metrics (commands/metrics.ts)
 *   ams --version | --help
 *
 * Exit codes: 0 success · 1 input was read but is invalid · 2 usage / IO error.
 * Usage and IO errors are reported as `{"error":{"code","message"}}` on stderr.
 *
 * This is the black-box surface the integration tests drive; M2 extends it with `ams solve …`.
 */
import { readFileSync } from "node:fs";
import { methodCatalog, problemCatalog, validateProblemSpec } from "../src/index.ts";
import { runExperimentCommand } from "./commands/experiment.ts";
import { runMetrics } from "./commands/metrics.ts";
import { runSolve } from "./commands/solve.ts";
import {
  INTELLIGENCE_USAGE,
  isIntelligenceCommand,
  runIntelligence,
} from "./intelligence/index.ts";
import { isMlCommand, ML_USAGE, runMl } from "./ml/index.ts";

const VERSION = "0.1.0";

class UsageError extends Error {
  constructor(
    readonly code: string,
    message: string,
  ) {
    super(message);
  }
}

function print(value: unknown): void {
  process.stdout.write(`${JSON.stringify(value, null, 2)}\n`);
}

function readInput(path: string): string {
  try {
    return readFileSync(path === "-" ? 0 : path, "utf8");
  } catch (e) {
    throw new UsageError(
      "io_error",
      `cannot read ${path === "-" ? "stdin" : path}: ${(e as Error).message}`,
    );
  }
}

async function run(argv: string[]): Promise<number> {
  const [command, ...rest] = argv;

  switch (command) {
    case undefined:
    case "help":
    case "--help":
    case "-h":
      print({
        name: "ams",
        version: VERSION,
        usage: [
          "ams catalog problems",
          "ams catalog methods",
          "ams validate <file.json|->",
          "ams solve <P1|P2|P3|P4|P5> [--params <json|@file>] [--variant <reference|uniform|coarse|adaptive>] [--tau <dt>] [--summary]",
          "ams experiment <t4.1|t4.2|t4.3|t4.4|t4.6|optics> [--summary]",
          "ams metrics <json|@file|->",
          ...INTELLIGENCE_USAGE,
          ...ML_USAGE,
          "ams --version",
        ],
      });
      return command === undefined ? 2 : 0;

    case "--version":
    case "-v":
    case "version":
      print({ name: "ams", version: VERSION });
      return 0;

    case "catalog": {
      const what = rest[0];
      if (what === "problems") {
        print(problemCatalog);
        return 0;
      }
      if (what === "methods") {
        print(methodCatalog);
        return 0;
      }
      throw new UsageError("usage", "usage: ams catalog <problems|methods>");
    }

    case "validate": {
      const path = rest[0];
      if (!path) throw new UsageError("usage", "usage: ams validate <file.json|->");
      const text = readInput(path);
      let json: unknown;
      try {
        json = JSON.parse(text);
      } catch (e) {
        print({
          valid: false,
          error: { code: "invalid_json", message: (e as Error).message, issues: [] },
        });
        return 1;
      }
      const result = validateProblemSpec(json);
      if (result.valid) {
        print({ valid: true, spec: result.spec });
        return 0;
      }
      print({
        valid: false,
        error: {
          code: "validation_error",
          message: `${result.issues.length} validation issue(s)`,
          issues: result.issues,
        },
      });
      return 1;
    }

    case "solve":
      return runSolve(rest);

    case "experiment":
      return runExperimentCommand(rest);

    case "metrics":
      return runMetrics(rest);

    default:
      throw new UsageError("usage", `unknown command: ${command}. Try: ams --help`);
  }
}

try {
  const argv = process.argv.slice(2);
  process.exitCode = isIntelligenceCommand(argv[0])
    ? await runIntelligence(argv)
    : isMlCommand(argv[0])
      ? await runMl(argv)
      : await run(argv);
} catch (e) {
  if (e instanceof UsageError) {
    process.stderr.write(`${JSON.stringify({ error: { code: e.code, message: e.message } })}\n`);
    process.exitCode = 2;
  } else {
    process.stderr.write(
      `${JSON.stringify({ error: { code: "internal_error", message: (e as Error).message } })}\n`,
    );
    process.exitCode = 70;
  }
}
