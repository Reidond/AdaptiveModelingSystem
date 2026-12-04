/**
 * Independent checks of the hand-written trainer (M3g):
 *
 *   ams gradcheck [--seed n] [--h step] [--margin m] [--batch n] [--floor f] [--summary]
 *   ams train-trace [--seed n] [--epochs n] [--hidden 16,16] [--activation tanh|relu|silu|identity]
 *                   [--loss mse|huber] [--lr x] [--rows n]
 *
 * `gradcheck` compares the analytic gradients of the MLP backprop and of every training loss (MSE,
 * Huber, the PPO actor terms, the critic's value loss, the policy cross-entropy) with central finite
 * differences and prints the errors per parameter tensor; exit code 1 when a check fails (the JSON
 * report is printed either way). `train-trace` runs the production MLP trainer on a fixed regression
 * problem with everything pinned down (full batch, float32 initial weights) and prints the data,
 * weights and loss curves, so another library can replay it (`tests/gradcheck.int.test.ts` does, with
 * TensorFlow.js).
 */
import {
  type Activation,
  DEFAULT_TRACE,
  type LossKind,
  mlpTrainingTrace,
  runGradcheck,
} from "../../src/index.ts";
import { CliError, numberFlag, numberListFlag, parseArgs, print } from "../intelligence/shared.ts";

const ACTIVATIONS: readonly Activation[] = ["tanh", "relu", "silu", "identity"];

function positive(name: string, v: number | undefined, integer = false): number | undefined {
  if (v !== undefined && (!(v > 0) || (integer && !Number.isInteger(v)))) {
    throw new CliError("usage", `--${name} must be a positive ${integer ? "integer" : "number"}`);
  }
  return v;
}

export async function gradcheck(args: string[]): Promise<number> {
  const p = parseArgs(args);
  const seed = numberFlag(p, "seed");
  if (seed !== undefined && !Number.isInteger(seed)) {
    throw new CliError("usage", "--seed must be an integer");
  }
  const report = runGradcheck({
    ...(seed !== undefined && { seed }),
    ...(p.flags.has("h") && { h: positive("h", numberFlag(p, "h")) }),
    ...(p.flags.has("margin") && { margin: positive("margin", numberFlag(p, "margin")) }),
    ...(p.flags.has("batch") && { batch: positive("batch", numberFlag(p, "batch"), true) }),
    ...(p.flags.has("floor") && { floor: positive("floor", numberFlag(p, "floor")) }),
  });
  if (p.flags.get("summary") === "true") {
    print({
      method: report.method,
      seed: report.seed,
      summary: report.summary,
      cases: report.cases.map((c) => ({
        id: c.id,
        maxRelErr: c.maxRelErr,
        kinkCrossings: c.kinkCrossings,
      })),
      controls: report.controls.map((c) => ({ id: c.id, maxRelErr: c.maxRelErr })),
    });
  } else print(report);
  return report.summary.passed ? 0 : 1;
}

export async function trainTrace(args: string[]): Promise<number> {
  const p = parseArgs(args);
  const activation = (p.flags.get("activation") ?? DEFAULT_TRACE.activation) as Activation;
  if (!ACTIVATIONS.includes(activation)) {
    throw new CliError("usage", `--activation must be one of ${ACTIVATIONS.join(", ")}`);
  }
  const loss = (p.flags.get("loss") ?? DEFAULT_TRACE.loss) as LossKind;
  if (loss !== "mse" && loss !== "huber")
    throw new CliError("usage", "--loss must be mse or huber");
  const hidden = numberListFlag(p, "hidden");
  if (hidden?.some((h) => !(h >= 1) || !Number.isInteger(h))) {
    throw new CliError("usage", "--hidden must be a comma-separated list of positive integers");
  }
  const seed = numberFlag(p, "seed");
  if (seed !== undefined && !Number.isInteger(seed)) {
    throw new CliError("usage", "--seed must be an integer");
  }
  const rows = positive("rows", numberFlag(p, "rows"), true);
  if (rows !== undefined && rows < 16) throw new CliError("usage", "--rows must be at least 16");
  print(
    mlpTrainingTrace({
      activation,
      loss,
      ...(hidden && { hidden }),
      ...(seed !== undefined && { seed }),
      ...(p.flags.has("epochs") && { epochs: positive("epochs", numberFlag(p, "epochs"), true) }),
      ...(p.flags.has("lr") && { lr: positive("lr", numberFlag(p, "lr")) }),
      ...(rows !== undefined && { rows }),
    }),
  );
  return 0;
}
