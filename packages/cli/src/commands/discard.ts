import { findWorkspaceRoot, loadConfig } from "@loomwright/core/config/load";
import { PreconditionError, UsageError } from "@loomwright/core/errors";
import { ExitCode } from "@loomwright/core/exit-codes";
import { CHANGE_ID } from "@loomwright/core/git/repo";
import { discardChange } from "@loomwright/core/pipeline/discard";
import { type Command, type CommandOptions, parseCommandArgs } from "../command.ts";

const OPTIONS = {
  force: { type: "boolean", default: false, description: "Discard an approved change too" },
} satisfies CommandOptions;

const HELP = `Usage: loomwright discard <change-id> [--force]

Removes a change that is not going to land: its OpenSpec change folder, its local
\`change/<id>\` branches in every repo, its worktrees, drafts, context packs, run state and
its queue and active entries.

Before anything is removed, the run state, events, context packs, approval and change folder
are copied to .factory/discarded/<id>-<timestamp>/.

  --force   Discard an approved change too

A change that a live process is driving cannot be discarded, even with --force: stop it first.`;

export const discardCommand: Command = {
  name: "discard",
  summary: "Remove a change and its branches, after archiving it",
  help: HELP,
  options: OPTIONS,
  positionals: [{ name: "change-id", complete: "change" }],
  async run(args, io) {
    const { values, positionals } = parseCommandArgs("discard", args, OPTIONS, true);
    const id = positionals[0];
    if (id === undefined || positionals.length > 1)
      throw new UsageError("discard: expected exactly one <change-id>");
    if (!CHANGE_ID.test(id)) throw new UsageError(`discard: invalid change id "${id}"`);
    const root = await findWorkspaceRoot(io.cwd);
    if (root === undefined) throw new PreconditionError("not inside a git repository");
    let config: ReturnType<typeof loadConfig>["config"] | undefined;
    try {
      config = loadConfig(root).config;
    } catch {
      // An unreadable config must not stop a discard; branches are then handled in the root only.
    }

    const outcome = await discardChange(root, config, id, { force: values.force });
    io.out(`discarded ${id}; archived to ${outcome.archive}`);
    if (outcome.removed.length > 0) io.out(`  removed: ${outcome.removed.join(", ")}`);
    if (outcome.deletedBranches.length > 0)
      io.out(`  deleted branches: ${outcome.deletedBranches.join(", ")}`);
    return ExitCode.Ok;
  },
};
