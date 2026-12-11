import { existsSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { loadBenchConfig, resolveBenchDir } from "@loomwright/core/bench/config";
import { BENCH_CASES } from "@loomwright/core/bench/ponytail";
import { readResult } from "@loomwright/core/bench/result";
import { loadAllTasks } from "@loomwright/core/bench/tasks";
import { findWorkspaceRoot } from "@loomwright/core/config/load";
import { PreconditionError } from "@loomwright/core/errors";
import { ExitCode } from "@loomwright/core/exit-codes";
import { type CommandOptions, type Io, parseCommandArgs } from "../command.ts";

export const LIST_HELP = `Usage: loomwright bench list [--dir PATH] [--json]

Lists the bench suites with their task ids, every golden task (id, fixture, difficulty, repos)
and the result files in docs/bench/ with suite, date and whether the run completed.

  --dir PATH   Bench directory (default packages/core/test/bench in a Loomwright checkout)
  --json       Print the listing as one JSON document

Exit codes: 0 listed, 4 no bench directory.`;

export const LIST_OPTIONS = {
  dir: { type: "string", complete: "dir", description: "Bench directory" },
  json: { type: "boolean", default: false, description: "Print the listing as JSON" },
} satisfies CommandOptions;

interface ResultEntry {
  readonly stem: string;
  readonly suite: string;
  readonly date: string;
  readonly complete: boolean;
}

/** Result files the current schema reads; other JSON (e.g. `ponytail-<date>.json`) is skipped. */
function listResults(resultsDir: string): ResultEntry[] {
  if (!existsSync(resultsDir)) return [];
  const entries: ResultEntry[] = [];
  for (const name of readdirSync(resultsDir).sort()) {
    if (!name.endsWith(".json")) continue;
    const stem = name.slice(0, -".json".length);
    try {
      const doc = readResult(join(resultsDir, name));
      entries.push({
        stem,
        suite: doc.suite,
        date: doc.startedAt.slice(0, 10) || stem.slice(0, 10),
        complete: doc.complete,
      });
    } catch (err: unknown) {
      // Not a bench result; listing must not fail on neighbouring files.
      if (!(err instanceof PreconditionError)) throw err;
    }
  }
  return entries;
}

export async function runBenchList(args: readonly string[], io: Io): Promise<ExitCode> {
  const { values } = parseCommandArgs("bench list", args, LIST_OPTIONS);
  const benchDir = resolveBenchDir(values.dir, io.cwd);
  const { config } = loadBenchConfig(benchDir);
  const tasks = loadAllTasks(benchDir).map((t) => ({
    id: t.id,
    fixture: t.fixture,
    difficulty: t.difficulty,
    repos: t.repos,
  }));
  const suites: Record<string, string[]> = {
    ...config.suites,
    ponytail: BENCH_CASES.map((c) => c.id),
  };
  const root = await findWorkspaceRoot(io.cwd);
  const results = root === undefined ? [] : listResults(join(root, "docs", "bench"));

  if (values.json) {
    io.out(JSON.stringify({ suites, tasks, results }, null, 2));
    return ExitCode.Ok;
  }
  io.out("Suites:");
  for (const [name, ids] of Object.entries(suites))
    io.out(
      `  ${name}: ${ids.join(", ")}${name === "ponytail" ? " (run with `loomwright bench ponytail`)" : ""}`,
    );
  io.out("");
  io.out("Tasks:");
  for (const t of tasks) io.out(`  ${t.id}  ${t.fixture}  ${t.difficulty}  ${t.repos.join(",")}`);
  io.out("");
  io.out("Results:");
  if (results.length === 0) io.out("  none");
  for (const r of results)
    io.out(`  ${r.stem}  ${r.suite}  ${r.date}  ${r.complete ? "complete" : "incomplete"}`);
  return ExitCode.Ok;
}
