import { PreconditionError, UsageError } from "@loomwright/core/errors";
import { ExitCode } from "@loomwright/core/exit-codes";
import { report } from "@loomwright/core/factory";
import type { Finding } from "@loomwright/core/handoff/schema";
import { drive } from "@loomwright/core/pipeline/drive";
import { queueReword, reapprove, reword } from "@loomwright/core/pipeline/reword";
import { loadRun } from "@loomwright/core/state/run";
import { type Command, type CommandOptions, parseCommandArgs } from "../command.ts";
import { changeIdArg, PROGRESS_OPTIONS, verbosityOf, withPipeline } from "./pipeline-commands.ts";

/** `--finding 1,3` indexes the run's recorded spec findings (1-based); undefined means all. */
function selectedFindingIndexes(
  command: string,
  all: readonly Finding[],
  value: string | undefined,
): number[] | undefined {
  if (value === undefined) return undefined;
  const indexes = value
    .split(",")
    .map((part) => Number.parseInt(part.trim(), 10))
    .filter((n) => Number.isInteger(n));
  if (indexes.length === 0)
    throw new UsageError(`${command}: --finding expects 1-based numbers, e.g. --finding 1,3`);
  for (const index of indexes) {
    if (index < 1 || index > all.length)
      throw new UsageError(
        `${command}: finding ${index} does not exist (${all.length} recorded spec finding${all.length === 1 ? "" : "s"})`,
      );
  }
  return [...new Set(indexes)];
}

/** The selected findings, or all of them when `--finding` is absent. */
function selectedFindings(
  command: string,
  all: readonly Finding[],
  value: string | undefined,
): Finding[] {
  const indexes = selectedFindingIndexes(command, all, value);
  if (indexes === undefined) return [...all];
  return indexes.map((index) => all[index - 1] as Finding);
}

const REWORD_OPTIONS = {
  finding: {
    type: "string",
    description: "Comma-separated spec findings to apply (default: all)",
  },
  prompt: {
    type: "string",
    description: "Extra instruction for the architect",
  },
  "dry-run": {
    type: "boolean",
    default: false,
    description: "Run the architect, show the result, then restore the spec",
  },
  ...PROGRESS_OPTIONS,
} satisfies CommandOptions;

const REAPPROVE_OPTIONS = {
  "dry-run": {
    type: "boolean",
    default: false,
    description: "Validate and show the diff without committing or re-stamping",
  },
  resume: {
    type: "boolean",
    default: false,
    description: "Continue the change after re-approving",
  },
  "allow-plan-change": {
    type: "boolean",
    default: false,
    description: "Re-plan the unmerged tasks from tasks.md; merged tasks must stay unchanged",
  },
  ...PROGRESS_OPTIONS,
} satisfies CommandOptions;

export const rewordCommand: Command = {
  name: "reword",
  summary: "Let the architect apply review findings to an approved spec",
  options: REWORD_OPTIONS,
  positionals: [{ name: "change-id", complete: "change" }],
  help: `Usage: loomwright reword <change-id> [--finding <n,...>] [--prompt <text>] [--dry-run] [--verbose|--quiet]

Runs one architect session over the change's spec to apply the review findings recorded when
the change paused. Only wording and clarity may change; the task list (ids, deps, touches)
must stay as approved. The result is validated, committed on \`change/<id>\` as
\`docs(spec): reword <id>\` and the approval is re-stamped with the new commit and hash.
Continue with \`loomwright resume <id>\`.

When the run's own driver is alive and the mode is on (\`workflow.rewords\` in
factory.config.jsonc, or \`--rewords\` on \`run\`/\`resume\`), this command only queues the request:
the driver applies it at its next safe point and no architect session starts here.

  --finding <n,...>  Apply only these findings (1-based, as listed at the pause); the rest
                     stay recorded and keep the change paused
  --prompt <text>    Add an instruction for the architect
  --dry-run          Run the architect, show the diff, then restore the spec
  queued mode        \`workflow.rewords\` or \`--rewords\` on \`run\`/\`resume\`; while the run's driver
                     is alive the request is queued instead of applied here
  --verbose          Also print one line per agent tool call
  --quiet            Only phase banners and the result`,
  async run(args, io) {
    const { values, positionals } = parseCommandArgs("reword", args, REWORD_OPTIONS, true);
    const id = changeIdArg("reword", positionals);
    const verbosity = verbosityOf(values);
    return withPipeline(io, id, { verbosity }, async (p) => {
      const run = loadRun(p.root, id);
      if (run === undefined)
        throw new PreconditionError(`${id} has no run state`, [
          `run \`loomwright run "..."\` or \`loomwright adopt ${id}\` first`,
        ]);
      const indexes = selectedFindingIndexes("reword", run.specFindings, values.finding);
      // A dry run is a preview; queueing it would let the driver commit and re-stamp for real.
      const queued =
        values["dry-run"] === true
          ? undefined
          : await queueReword(p, id, {
              ...(values.prompt ? { prompt: values.prompt } : {}),
              ...(indexes === undefined ? {} : { finding: indexes }),
            });
      if (queued !== undefined) {
        io.out(
          `${id}: reword queued for pid ${queued.pid}; the driver applies it at its next safe point`,
        );
        return ExitCode.Ok;
      }
      const findings = selectedFindings("reword", run.specFindings, values.finding);
      const result = await reword(p, id, {
        findings,
        ...(values.prompt === undefined ? {} : { request: values.prompt }),
        ...(values["dry-run"] === true ? { dryRun: true } : {}),
      });
      if (!result.changed && values["dry-run"] !== true)
        io.out(`${id}: no spec change; the findings are still recorded`);
      return ExitCode.Ok;
    });
  },
};

export const reapproveCommand: Command = {
  name: "reapprove",
  summary: "Accept a spec edit after approval and re-stamp the approval hash",
  options: REAPPROVE_OPTIONS,
  positionals: [{ name: "change-id", complete: "change" }],
  help: `Usage: loomwright reapprove <change-id> [--dry-run] [--resume] [--allow-plan-change] [--verbose|--quiet]

Validates the change's current spec, commits it on \`change/<id>\` as \`docs(spec): reword <id>\`
and records a new approval (new spec commit and hash, same approver). The run's tasks and their
progress are kept, so the approved task plan (ids, deps, touches) cannot change unless you pass
\`--allow-plan-change\`; otherwise start a new change for a new plan. Use this after editing the spec by hand; use \`reword\` to let the
architect apply review findings. Continue with \`loomwright resume <id>\`.

  --dry-run    Validate and show the diff without committing or re-stamping
  --resume     Continue the change in this command after re-approving (like \`resume\`)
  --allow-plan-change
               Replace the unmerged tasks with those in tasks.md and branch repos it adds;
               merged tasks must stay in tasks.md with the same repo
  --verbose    Also print one line per agent tool call
  --quiet      Only phase banners and the result`,
  async run(args, io) {
    const { values, positionals } = parseCommandArgs("reapprove", args, REAPPROVE_OPTIONS, true);
    const id = changeIdArg("reapprove", positionals);
    const verbosity = verbosityOf(values);
    if (values.resume === true && values["dry-run"] === true)
      throw new UsageError("reapprove: --resume cannot be combined with --dry-run");
    return withPipeline(io, id, { verbosity }, async (p) => {
      await reapprove(p, id, {
        ...(values["dry-run"] === true ? { dryRun: true } : {}),
        ...(values["allow-plan-change"] === true ? { allowPlanChange: true } : {}),
      });
      if (values.resume !== true) return ExitCode.Ok;
      // Same process, same driver lock: no second command has to win a race against this exit.
      const outcome = await drive(p, id);
      report((line) => io.out(line), outcome);
      return outcome.phase === "paused" || outcome.phase === "aborted"
        ? ExitCode.Paused
        : ExitCode.Ok;
    });
  },
};
