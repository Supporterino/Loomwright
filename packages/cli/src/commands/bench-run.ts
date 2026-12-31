import { join } from "node:path";
import { loadBenchConfig, pinnedModels, resolveBenchDir } from "@loomwright/core/bench/config";
import { estimateCost, formatEstimate } from "@loomwright/core/bench/cost";
import { captureEnvironment } from "@loomwright/core/bench/environment";
import {
  aggregate,
  RESULT_SCHEMA_VERSION,
  type ResultDocument,
  type RunRecord,
  resultStem,
  summarizeTask,
  type TaskResult,
  utcDate,
  writeResult,
} from "@loomwright/core/bench/result";
import { runGoldenTask } from "@loomwright/core/bench/runner";
import { selectTasks } from "@loomwright/core/bench/tasks";
import { findWorkspaceRoot } from "@loomwright/core/config/load";
import { PreconditionError, UsageError } from "@loomwright/core/errors";
import { ExitCode } from "@loomwright/core/exit-codes";
import { type CommandOptions, type Io, parseCommandArgs } from "../command.ts";

export const RUN_HELP = `Usage: loomwright bench run [--suite NAME] [--task ID,…] [--repeat N] [--max-cost USD] [--dir PATH] [--yes] [--json]

Runs the golden tasks of a bench suite, each in a throwaway workspace, with the models pinned in
bench.config.jsonc (your factory.config.jsonc is not read). Nothing in your workspace changes
except new result files under docs/bench/, rewritten after every run.
Real model calls: it checks the tools the tasks need, prints an estimate and asks before running.

  --suite NAME     Suite from bench.config.jsonc (default golden)
  --task ID,…      Only these tasks of the suite (comma list)
  --repeat N       Runs per task, 1-20 (default 1)
  --max-cost USD   Refuse to start above this estimate; interrupt a run and stop starting
                   further runs once spend reaches it
  --dir PATH       Bench directory (default packages/core/test/bench in a Loomwright checkout)

Exit codes: 0 done (failed tasks included), 1 stopped at the cost cap, 2 usage, 3 invalid
bench config, 4 precondition (missing tool, no bench dir, estimate over the cap, no confirmation).`;

export const RUN_OPTIONS = {
  suite: { type: "string", default: "golden", description: "Bench suite to run" },
  task: { type: "string", description: "Only these tasks of the suite (comma list)" },
  repeat: { type: "string", default: "1", description: "Runs per task (1-20)" },
  "max-cost": { type: "string", description: "Cost cap in USD" },
  dir: { type: "string", complete: "dir", description: "Bench directory" },
  yes: { type: "boolean", default: false, description: "Confirm the real model calls" },
  json: { type: "boolean", default: false, description: "Print the results as JSON" },
} satisfies CommandOptions;

export type BenchCli = (argv: readonly string[], io: Io) => Promise<number>;

function parseRepeat(text: string): number {
  const repeat = /^\d+$/.test(text) ? Number(text) : Number.NaN;
  if (!(repeat >= 1 && repeat <= 20))
    throw new UsageError("bench: --repeat must be an integer 1–20");
  return repeat;
}

function parseMaxCost(text: string | undefined): number | undefined {
  if (text === undefined) return undefined;
  const cost = Number(text);
  if (text.trim() === "" || !Number.isFinite(cost) || cost <= 0)
    throw new UsageError("bench: --max-cost must be a positive number of USD");
  return cost;
}

function parseTaskIds(text: string | undefined): string[] | undefined {
  if (text === undefined) return undefined;
  const ids = text.split(",").map((id) => id.trim());
  if (ids.some((id) => id === "")) throw new UsageError("bench: --task takes a comma list of ids");
  return ids;
}

export async function runBenchRun(
  args: readonly string[],
  io: Io,
  cli: BenchCli,
): Promise<ExitCode> {
  const { values } = parseCommandArgs("bench run", args, RUN_OPTIONS);
  const repeat = parseRepeat(values.repeat);
  const maxCost = parseMaxCost(values["max-cost"]);
  const taskIds = parseTaskIds(values.task);
  const { suite } = values;
  if (suite === "ponytail")
    throw new UsageError("bench: the ponytail suite runs with `loomwright bench ponytail`");

  // Only the invoking workspace's location matters; its config is never read.
  const root = await findWorkspaceRoot(io.cwd);
  if (root === undefined) throw new PreconditionError("not inside a git repository");
  const benchDir = resolveBenchDir(values.dir, io.cwd);
  const loaded = loadBenchConfig(benchDir);
  const { config } = loaded;
  const tasks = selectTasks(benchDir, config, {
    suite,
    ...(taskIds === undefined ? {} : { taskIds }),
  });

  // Before the estimate: a missing toolchain must not cost the user a confirmation.
  const missing = new Map<string, string[]>();
  for (const task of tasks)
    for (const tool of task.requires)
      if (Bun.which(tool) === null) missing.set(tool, [...(missing.get(tool) ?? []), task.id]);
  const [first, ...others] = [...missing].map(
    ([tool, ids]) => `bench: missing ${tool} (needed by ${ids.join(", ")})`,
  );
  if (first !== undefined) throw new PreconditionError(first, others);

  const estimate = estimateCost(config, tasks, repeat);
  for (const line of formatEstimate(estimate)) io.out(line);
  if (maxCost !== undefined) {
    if (estimate.unpricedPinned.length > 0)
      throw new PreconditionError(
        `bench: --max-cost needs a price for every pinned model; unpriced: ${estimate.unpricedPinned.join(", ")}`,
      );
    if (estimate.usd > maxCost)
      throw new PreconditionError(
        `bench: estimated cost $${estimate.usd.toFixed(2)} exceeds --max-cost $${maxCost.toFixed(2)}`,
      );
  }
  if (!values.yes) {
    if (io.confirm === undefined)
      throw new PreconditionError("bench makes real model calls; rerun with --yes to confirm");
    if (!(await io.confirm("Run the benchmark?"))) {
      io.out("cancelled");
      return ExitCode.Ok;
    }
  }

  const environment = await captureEnvironment({
    models: pinnedModels(config),
    repeat,
    benchConfigHash: loaded.hash,
  });
  const dir = join(root, "docs", "bench");
  const stem = resultStem(dir, utcDate(), suite);
  const startedAt = new Date().toISOString();
  const recorded: RunRecord[][] = tasks.map(() => []);
  let stoppedReason: "cost-cap" | "interrupted" | null = null;

  const snapshot = (finishedAt: string | null): ResultDocument => {
    const results = tasks.flatMap((task, i): TaskResult[] => {
      const runs = recorded[i] ?? [];
      return runs.length === 0
        ? []
        : [
            {
              id: task.id,
              fixture: task.fixture,
              difficulty: task.difficulty,
              repos: task.repos,
              expected: task.expect,
              runs,
              summary: summarizeTask(runs),
            },
          ];
    });
    return {
      schemaVersion: RESULT_SCHEMA_VERSION,
      suite,
      taskFilter: taskIds ?? null,
      startedAt,
      finishedAt,
      complete: finishedAt !== null && stoppedReason === null,
      stoppedReason,
      environment,
      tasks: results,
      aggregate: aggregate(results),
    };
  };

  // Claim the stem at once: an overlapping run must see it taken, not wait for the first result.
  writeResult(dir, stem, snapshot(null));

  // The nested run's own SIGINT handler only pauses that run; this flag stops the whole bench.
  let stopRequested = false;
  const onSignal = (): void => {
    stopRequested = true;
  };
  process.on("SIGINT", onSignal);
  process.on("SIGTERM", onSignal);

  let spent = 0;
  try {
    planning: for (const [i, task] of tasks.entries()) {
      for (let n = 1; n <= repeat; n++) {
        if (stopRequested) {
          stoppedReason = "interrupted";
          break planning;
        }
        if (maxCost !== undefined && spent >= maxCost) {
          stoppedReason = "cost-cap";
          break planning;
        }
        io.out(`▶ ${task.id} run ${n}/${repeat}`);
        let stillActive = false;
        let budgetPaused = false;
        const remaining = maxCost === undefined ? undefined : maxCost - spent;
        const record = await runGoldenTask({
          task,
          repeat: n,
          config,
          cli,
          io,
          ...(remaining === undefined ? {} : { maxCost: remaining }),
          onBudgetPaused: () => {
            budgetPaused = true;
          },
          onStillActive: () => {
            stillActive = true;
          },
        });
        recorded[i]?.push(record);
        spent += record.costUsd;
        // Saved after every run: an interrupted bench keeps what it paid for.
        // A run that outlived its abort keeps spending unseen, so no further run starts.
        if (stillActive) stoppedReason = "interrupted";
        else if (maxCost !== undefined && (budgetPaused || spent >= maxCost))
          stoppedReason = "cost-cap";
        writeResult(dir, stem, snapshot(null));
        if (stoppedReason !== null) break planning;
      }
    }
  } finally {
    process.off("SIGINT", onSignal);
    process.off("SIGTERM", onSignal);
  }
  const final = snapshot(new Date().toISOString());
  writeResult(dir, stem, final);
  if (values.json) io.out(JSON.stringify(final, null, 2));
  else io.out(`wrote docs/bench/${stem}.md`);
  return stoppedReason === null ? ExitCode.Ok : ExitCode.Failure;
}
