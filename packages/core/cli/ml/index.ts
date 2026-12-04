/** ML commands of the `ams` CLI (M3b): `train`, `predict`, `rl-eval`; M3g: `gradcheck`, `train-trace`. */
import { CliError, print } from "../intelligence/shared.ts";
import { gradcheck, trainTrace } from "./gradcheck.ts";
import { predict } from "./predict.ts";
import { rlEval } from "./rl-eval.ts";
import { train } from "./train.ts";

const COMMANDS: Record<string, (args: string[]) => Promise<number>> = {
  train,
  predict,
  "rl-eval": rlEval,
  gradcheck,
  "train-trace": trainTrace,
};

export const ML_USAGE = [
  "ams train <predictor|ppo|cost|depth-sweep> --profile smoke|full [--seed n] [--config json|@file] [--out dir] [--source synthetic|kb|both --kb-file file.json] [--no-warm-start] [--dump-dataset file]",
  "ams predict <spec|--fixture name> [--strategy json|@file] [--model file]",
  "ams rl-eval [--split validation|test|confirm] [--tasks n] [--model a.json,b.json] [--margins m1,m2] [--oracle json|list] [--tuned-heuristic split:merge,…] [--per-task] [--out file]",
  "ams experiment t4.3 --controller heuristic|rl [--model file]   ·   ams experiment depth-sweep [--model report.json]",
  "ams scaling <scenario> --mode dynamic-ml [--cost-model ml|heuristic|file]",
  "ams gradcheck [--seed n] [--h step] [--margin m] [--batch n] [--floor f] [--summary]",
  "ams train-trace [--seed n] [--epochs n] [--hidden 16,16] [--activation tanh|relu|silu|identity] [--loss mse|huber] [--lr x] [--rows n]",
];

export function isMlCommand(name: string | undefined): boolean {
  return name !== undefined && name in COMMANDS;
}

/** Runs an ML command; never throws (errors become JSON + an exit code, as in the other commands). */
export async function runMl(argv: string[]): Promise<number> {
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
