/** `ams fixtures [name]` — list named fixtures or print one as a ProblemSpec. */
import { FIXTURES, fixtureNames, fixtureSpec } from "../../src/index.ts";
import { CliError, parseArgs, print } from "./shared.ts";

export async function fixtures(args: string[]): Promise<number> {
  const p = parseArgs(args);
  const name = p.positional[0];
  if (!name) {
    print({
      fixtures: fixtureNames().map((n) => ({
        name: n,
        title: FIXTURES[n]?.title ?? null,
        problem: FIXTURES[n]?.problem,
      })),
    });
    return 0;
  }
  try {
    print(fixtureSpec(name));
  } catch (e) {
    throw new CliError("unknown_fixture", (e as Error).message);
  }
  return 0;
}
