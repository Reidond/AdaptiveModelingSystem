/**
 * Intelligence commands of the `ams` CLI (M2b), each in its own file. `ams.ts` only dispatches
 * here; every command prints JSON on stdout and reports failures as JSON on stderr / stdout.
 */
import { analyze } from "./analyze.ts";
import { decide } from "./decide.ts";
import { decomposeCmd } from "./decompose.ts";
import { fixtures } from "./fixtures.ts";
import { kb } from "./kb.ts";
import { run } from "./run.ts";
import { scaling } from "./scaling.ts";
import { schedule } from "./schedule.ts";
import { CliError, print } from "./shared.ts";
import { subtask } from "./subtask.ts";

const COMMANDS: Record<string, (args: string[]) => Promise<number>> = {
  analyze,
  decide,
  decompose: decomposeCmd,
  schedule,
  scaling,
  run,
  subtask,
  kb,
  fixtures,
};

export const INTELLIGENCE_USAGE = [
  "ams analyze <spec|--fixture name> [--thresholds C1,C2] [--c-weights N,G,H,nu,R] [--cores n]",
  "ams decide <spec> [--weights alpha,beta,gamma] [--cores n] [--unavailable ids] [--allow-simulated] [--top n] [--correct] [--solver demo|real]",
  "ams decompose <spec> [--level L3|L4|L5] [--method id] [--windows n]",
  "ams schedule <spec|graph> --mode static|dynamic|dynamic-ml --p <n> [--rebalance]",
  "ams scaling <hotspots|multilayer|multiphysics> --p 1,2,4,8,16,32 [--modes ...]",
  "ams run <spec> [--solver real|demo] [--work-budget n] [--max-iterations n] [--inject-failure it,it] [--fail-methods M] [--kb] [--predictor|--cost-model|--policy file|bundled]",
  "ams subtask <request.json|spec.json|-> [--subtask <json>] [--method M] [--params <json>] [--iteration n] [--attempt n] [--timeout-ms n]",
  "ams kb demo [--query features.json] [--k n] [--cores n] [--unavailable ids]",
  "ams fixtures [name]",
];

export function isIntelligenceCommand(name: string | undefined): boolean {
  return name !== undefined && name in COMMANDS;
}

/** Run an intelligence command; never throws (errors become JSON + an exit code). */
export async function runIntelligence(argv: string[]): Promise<number> {
  const [name, ...rest] = argv;
  const handler = name ? COMMANDS[name] : undefined;
  if (!handler) return 2;
  try {
    return await handler(rest);
  } catch (e) {
    if (e instanceof CliError) {
      if (e.exit === 1) {
        print({
          valid: false,
          error: { code: e.code, message: e.message, issues: e.details ?? [] },
        });
      } else {
        process.stderr.write(
          `${JSON.stringify({ error: { code: e.code, message: e.message } })}\n`,
        );
      }
      return e.exit;
    }
    process.stderr.write(
      `${JSON.stringify({ error: { code: "internal_error", message: (e as Error).message } })}\n`,
    );
    return 70;
  }
}
