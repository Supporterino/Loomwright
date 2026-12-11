import { join } from "node:path";
import {
  compareResults,
  compareTable,
  resolveResultPath,
  type Thresholds,
} from "@loomwright/core/bench/compare";
import {
  DEFAULT_THRESHOLDS,
  loadBenchConfig,
  resolveBenchDir,
} from "@loomwright/core/bench/config";
import { readResult } from "@loomwright/core/bench/result";
import { findWorkspaceRoot } from "@loomwright/core/config/load";
import { PreconditionError, UsageError } from "@loomwright/core/errors";
import { ExitCode } from "@loomwright/core/exit-codes";
import { type CommandOptions, type Io, parseCommandArgs } from "../command.ts";

export const COMPARE_HELP = `Usage: loomwright bench compare <runA> <runB> [--json]

Compares two bench results (a file path, or a stem in docs/bench/ such as 2026-12-11-golden):
a table per task and an aggregate table with A, B and the change of every metric. Rows past the
regression thresholds are marked REGRESSION. Tasks present in only one run are listed.
Thresholds come from the shipped bench.config.jsonc, or the defaults on a published install.

  --json   Print the comparison as JSON

Exit codes: 0 no regression, 1 at least one regression, 2 unknown run or usage error.`;

export const COMPARE_OPTIONS = {
  json: { type: "boolean", default: false, description: "Print the comparison as JSON" },
} satisfies CommandOptions;

/** The shipped config's thresholds; the defaults when there is no bench dir (published install). */
function thresholds(cwd: string): Thresholds {
  try {
    return loadBenchConfig(resolveBenchDir(undefined, cwd)).config.thresholds;
  } catch (err: unknown) {
    if (err instanceof PreconditionError) return DEFAULT_THRESHOLDS;
    throw err;
  }
}

export async function runBenchCompare(args: readonly string[], io: Io): Promise<ExitCode> {
  const { values, positionals } = parseCommandArgs("bench compare", args, COMPARE_OPTIONS, true);
  const [argA, argB, ...extra] = positionals;
  if (argA === undefined || argB === undefined || extra.length > 0)
    throw new UsageError("bench compare: expected <runA> <runB>");

  const root = await findWorkspaceRoot(io.cwd);
  if (root === undefined) throw new PreconditionError("not inside a git repository");
  const dir = join(root, "docs", "bench");
  const fileA = resolveResultPath(argA, io.cwd, dir);
  const fileB = resolveResultPath(argB, io.cwd, dir);

  const comparison = compareResults(readResult(fileA), readResult(fileB), thresholds(io.cwd), {
    a: argA,
    b: argB,
    aFile: fileA,
    bFile: fileB,
  });
  if (values.json) io.out(JSON.stringify(comparison, null, 2));
  else for (const line of compareTable(comparison)) io.out(line);
  return comparison.regressions > 0 ? ExitCode.Failure : ExitCode.Ok;
}
