import { findWorkspaceRoot, loadConfig } from "@loomwright/core/config/load";
import { PreconditionError, UsageError } from "@loomwright/core/errors";
import { ExitCode } from "@loomwright/core/exit-codes";
import { CHANGE_ID } from "@loomwright/core/git/repo";
import { landChange } from "@loomwright/core/pipeline/land";
import { type Command, type CommandOptions, parseCommandArgs } from "../command.ts";

const OPTIONS = {
  "dry-run": {
    type: "boolean",
    default: false,
    description: "Show the merges and cleanup without changing anything",
  },
  local: {
    type: "boolean",
    default: false,
    description: "Land locally even while stored pull requests are open",
  },
  json: { type: "boolean", default: false, description: "Print the result as JSON" },
  yes: {
    type: "boolean",
    default: false,
    description: "Commit matching submodule pointer bumps without asking",
  },
} satisfies CommandOptions;

const HELP = `Usage: loomwright land <change-id> [--dry-run] [--local] [--yes] [--json]

Merges a finished change back into its base branches and removes what it no longer needs.
The factory still never pushes: every merge stays local.

For each touched submodule it merges \`change/<id>\` into the repo's tracked/default branch,
updates the AI repo's submodule pointers, then merges the AI repo's \`change/<id>\` into its
base branch. It then deletes the change and leftover task branches and removes worktrees,
context packs, approvals, session context and run state.

Kept for the record: the final report, the token usage ledger and the redacted logs. With
"artifacts": { "mode": "git" }, the report, approval and usage ledger are also committed
under factory-records/ before cleanup; otherwise a successful land hints how to commit
them later with \`loomwright artifacts sync <id>\`.

  --dry-run   Print the plan only; merge and delete nothing
  --local     Land locally even while stored pull requests are open
  --yes       Commit submodule pointer bumps that match the change branches' heads without asking
  --json      Machine-readable result

The change must be done. The workspace and the change's worktrees must be clean; a merge
conflict aborts that merge and leaves the change branches in place. The one exception: when
the AI repo is dirty only in submodule pointers that each equal the head of that submodule's
\`change/<id>\`, land offers to commit them first (refused without a TTY or --yes).
When forge integration is enabled and .factory/forge/<id>.json records a pull request that is
not merged, land refuses (exit 4) until the pull requests are merged; run
\`loomwright forge sync <id>\` to refresh their state, or re-run with --local to land anyway.`;

export const landCommand: Command = {
  name: "land",
  summary: "Merge a finished change into its base branches and clean up",
  help: HELP,
  options: OPTIONS,
  positionals: [{ name: "change-id", complete: "change" }],
  async run(args, io) {
    const { values, positionals } = parseCommandArgs("land", args, OPTIONS, true);
    const id = positionals[0];
    if (id === undefined || positionals.length > 1)
      throw new UsageError("land: expected exactly one <change-id>");
    if (!CHANGE_ID.test(id)) throw new UsageError(`land: invalid change id "${id}"`);
    const root = await findWorkspaceRoot(io.cwd);
    if (root === undefined) throw new PreconditionError("not inside a git repository");
    const config = loadConfig(root).config;

    const outcome = await landChange(root, config, id, {
      dryRun: values["dry-run"],
      yes: values.yes,
      local: values.local,
      ...(io.confirm ? { confirm: io.confirm } : {}),
    });
    if (values.json) {
      io.out(JSON.stringify(outcome, null, 2));
      return outcome.keptBranches.length > 0 ? ExitCode.Precondition : ExitCode.Ok;
    }

    io.out(`${outcome.dryRun ? "land plan" : "landed"} ${id}`);
    for (const repo of outcome.repos) {
      const where = repo.path === "." ? "AI repo" : repo.path;
      const commit = repo.commit === undefined ? "" : ` ${repo.commit.slice(0, 12)}`;
      io.out(
        `  ${repo.status === "missing" ? "…" : "✓"} ${where}: ${repo.target} <- ${repo.branch} (${repo.status}${commit})`,
      );
    }
    if (outcome.pointerBump !== undefined)
      io.out(`  ✓ pointer bumps: ${outcome.pointerBump.slice(0, 12)}`);
    if (outcome.pointerCommit !== undefined)
      io.out(`  ✓ submodule pointers: ${outcome.pointerCommit.slice(0, 12)}`);
    if (outcome.dryRun) {
      if (outcome.recorded !== undefined) io.out(`  would record: ${outcome.recorded.join(", ")}`);
      io.out(`  would clean: ${outcome.cleaned.join(", ")}`);
      io.out(`  would keep: ${outcome.kept.join(", ")}`);
      io.out("dry run: nothing was merged or deleted");
      return ExitCode.Ok;
    }
    if (outcome.deletedBranches.length > 0)
      io.out(`  ✓ deleted branches: ${outcome.deletedBranches.join(", ")}`);
    if (outcome.keptBranches.length > 0)
      io.err(`  ! kept branches (not merged): ${outcome.keptBranches.join(", ")}`);
    if (outcome.cleaned.length > 0) io.out(`  ✓ cleaned: ${outcome.cleaned.join(", ")}`);
    if (outcome.recorded !== undefined) io.out(`  ✓ recorded: ${outcome.recorded.join(", ")}`);
    if (outcome.recordError !== undefined)
      io.err(
        `  ! could not record artifacts: ${outcome.recordError}; run \`loomwright artifacts sync ${id}\``,
      );
    if (outcome.kept.length > 0) io.out(`  kept: ${outcome.kept.join(", ")}`);
    if (outcome.keptBranches.length === 0 && config.artifacts.mode === "local")
      io.out(
        `  hint: records stay in .factory/; set "artifacts": { "mode": "git" } and run \`loomwright artifacts sync ${id}\` to commit them`,
      );
    return outcome.keptBranches.length > 0 ? ExitCode.Precondition : ExitCode.Ok;
  },
};
