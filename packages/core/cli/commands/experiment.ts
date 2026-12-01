/**
 * `ams experiment <t4.1|t4.2|t4.3|t4.4|t4.6|optics> [--summary] [--repeat <n>]`
 *
 * Recomputes a thesis experiment and prints table-shaped JSON (`tables[].columns/rows`), each row
 * carrying a `reportedInThesis` object for reference. `--summary` omits bulky arrays (spectra).
 */
import { EXPERIMENT_IDS, isExperimentId, runExperiment } from "../../src/index.ts";
import {
  checkKnownFlags,
  FlagError,
  invalidInput,
  parseArgs,
  print,
  usageError,
} from "./shared.ts";

export async function runExperimentCommand(argv: string[]): Promise<number> {
  let args: ReturnType<typeof parseArgs>;
  try {
    args = parseArgs(argv, ["repeat"]);
    checkKnownFlags(args, ["repeat", "summary"]);
  } catch (e) {
    if (e instanceof FlagError) return usageError("usage", e.message);
    throw e;
  }
  const id = args.positional[0];
  if (!id || args.positional.length > 1) {
    return usageError("usage", `usage: ams experiment <${EXPERIMENT_IDS.join("|")}> [--summary]`);
  }
  if (!isExperimentId(id)) {
    return invalidInput(
      "unknown_experiment",
      `unknown experiment '${id}'; available: ${EXPERIMENT_IDS.join(", ")}`,
    );
  }
  const repeatRaw = args.flags.get("repeat");
  const repeat = typeof repeatRaw === "string" ? Number(repeatRaw) : undefined;
  if (repeat !== undefined && !(Number.isInteger(repeat) && repeat >= 1 && repeat <= 100)) {
    return usageError("usage", "--repeat must be an integer in 1..100");
  }
  const result = await runExperiment(
    id,
    { now: () => performance.now() },
    { summary: args.flags.get("summary") === true, ...(repeat ? { repeat } : {}) },
  );
  print(result);
  return 0;
}
