import { findWorkspaceRoot, loadConfig } from "@loomwright/core/config/load";
import { PreconditionError, UsageError } from "@loomwright/core/errors";
import { ExitCode } from "@loomwright/core/exit-codes";
import "@loomwright/core/forge/index"; // registers the default GitHub forge provider
import { syncForge } from "@loomwright/core/forge/sync";
import { CHANGE_ID } from "@loomwright/core/git/repo";
import { type Command, type CommandOptions, parseCommandArgs } from "../command.ts";

const HELP = `Usage: loomwright forge sync <change-id> [--no-repoint] [--json]

Refreshes the stored pull request states in .factory/forge/<change-id>.json, appends one
forge.pr.merged event per newly merged pull request, and prints each repo's number, state
and link. In the submodules layout, once every submodule pull request is merged and a
provisional pointer bump exists, it runs repoint with the forge remote.

  --no-repoint  Report PR states without running repoint
  --json        Machine-readable result

Exits ${ExitCode.Precondition} when no forge state exists (run \`loomwright publish <change-id>\`)
or when any stored pull request is not merged; exits 0 only when every stored PR is merged.`;

const OPTIONS = {
  "no-repoint": {
    type: "boolean",
    default: false,
    description: "Report PR states without running repoint",
  },
  json: { type: "boolean", default: false, description: "Print the result as JSON" },
} satisfies CommandOptions;

export const forgeCommand: Command = {
  name: "forge",
  summary: "Refresh pull request state and repoint merged submodules",
  help: HELP,
  options: OPTIONS,
  subcommands: ["sync"],
  positionals: [{ name: "change-id", complete: "change" }],
  async run(args, io) {
    const [sub, ...rest] = args;
    if (sub !== "sync") throw new UsageError("forge: expected `sync`");
    const { values, positionals } = parseCommandArgs("forge sync", rest, OPTIONS, true);
    const id = positionals[0];
    if (id === undefined || positionals.length > 1)
      throw new UsageError("forge sync: expected exactly one <change-id>");
    if (!CHANGE_ID.test(id)) throw new UsageError(`forge sync: invalid change id "${id}"`);
    const root = await findWorkspaceRoot(io.cwd);
    if (root === undefined) throw new PreconditionError("not inside a git repository");
    const { config } = loadConfig(root);

    const outcome = await syncForge(root, config, id, { noRepoint: values["no-repoint"] });
    if (values.json) {
      io.out(JSON.stringify(outcome, null, 2));
    } else {
      for (const repo of outcome.repos)
        io.out(`${repo.repo} #${repo.number} ${repo.state} ${repo.url}`);
      if (outcome.repoint !== undefined) {
        io.out(
          outcome.repoint.commit === undefined
            ? "repoint: nothing to commit"
            : `committed ${outcome.repoint.commit.slice(0, 12)} chore(submodules): repoint ${id}`,
        );
      } else if (outcome.repointSkipped !== undefined) {
        io.out(`repoint skipped: ${outcome.repointSkipped}`);
      }
    }
    return outcome.allMerged ? ExitCode.Ok : ExitCode.Precondition;
  },
};
