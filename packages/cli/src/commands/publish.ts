import { findWorkspaceRoot, loadConfig } from "@loomwright/core/config/load";
import { PreconditionError, UsageError } from "@loomwright/core/errors";
import { ExitCode } from "@loomwright/core/exit-codes";
import {
  type PublishOutcome,
  type PublishRepoResult,
  publishForge,
} from "@loomwright/core/forge/index";
import { AGENT_MARKER_ENV, LEGACY_AGENT_MARKER_ENV } from "@loomwright/core/git/hooks";
import { CHANGE_ID } from "@loomwright/core/git/repo";
import { type Command, type CommandOptions, parseCommandArgs } from "../command.ts";

const OPTIONS = {
  "dry-run": {
    type: "boolean",
    default: false,
    description: "Show the pushes and pull requests without making them",
  },
  "no-draft": {
    type: "boolean",
    default: false,
    description: "Open ready pull requests instead of drafts",
  },
  json: { type: "boolean", default: false, description: "Print the result as JSON" },
} satisfies CommandOptions;

const HELP = `Usage: loomwright publish <change-id> [--dry-run] [--no-draft] [--json]

Pushes a done change's branches and opens or updates one pull request per touched repo.
Run it from your own terminal, never from an agent context.

For each touched repo it pushes \`change/<id>\` to the configured remote, opens one pull
request against the repo's base branch (draft by default; --no-draft opens it ready), and
writes .factory/forge/<id>.json. Re-running updates the existing pull request instead of
opening a second one, and cross-links sibling pull requests in each body.

  --dry-run   Print the branch pushes and pull requests without making them
  --no-draft  Open ready pull requests instead of drafts
  --json      Machine-readable result

Requires "forge": { "enabled": true }. Refuses (exit 4) when the change is not done, the
final report is missing, the forge is disabled, a stored pull request is already merged,
or LOOMWRIGHT_AGENT/AI_FACTORY_AGENT is set. A dry run writes nothing and emits no events.`;

function agentMarker(): string | undefined {
  for (const key of [AGENT_MARKER_ENV, LEGACY_AGENT_MARKER_ENV]) {
    const value = process.env[key];
    if (value !== undefined && value !== "") return key;
  }
  return undefined;
}

function prSuffix(repo: PublishRepoResult): string {
  const parts: string[] = [];
  if (repo.number !== undefined) parts.push(`#${repo.number}`);
  if (repo.url !== undefined) parts.push(repo.url);
  return parts.length === 0 ? "" : ` ${parts.join(" ")}`;
}

function actionLabel(repo: PublishRepoResult): string {
  switch (repo.action) {
    case "create":
      return `create PR${prSuffix(repo)}`;
    case "update":
      return `update PR${prSuffix(repo)}`;
    case "up-to-date":
      return "up to date";
    default: {
      const unhandled: never = repo.action;
      throw new Error(`publish: unhandled action ${String(unhandled)}`);
    }
  }
}

function printPlan(io: { out(text: string): void }, outcome: PublishOutcome): void {
  io.out(`${outcome.dryRun ? "publish plan" : "published"} ${outcome.id}`);
  for (const repo of outcome.repos) {
    const note = repo.note === undefined ? "" : ` (${repo.note})`;
    io.out(`  ${repo.repo} ${repo.remote} ${repo.branch} → ${actionLabel(repo)}${note}`);
  }
  if (outcome.dryRun) io.out("dry run: nothing was pushed or opened");
}

export const publishCommand: Command = {
  name: "publish",
  summary: "Push a finished change and open its pull requests",
  help: HELP,
  options: OPTIONS,
  positionals: [{ name: "change-id", complete: "change" }],
  async run(args, io) {
    const { values, positionals } = parseCommandArgs("publish", args, OPTIONS, true);
    const id = positionals[0];
    if (id === undefined || positionals.length > 1)
      throw new UsageError("publish: expected exactly one <change-id>");
    if (!CHANGE_ID.test(id)) throw new UsageError(`publish: invalid change id "${id}"`);

    const marker = agentMarker();
    if (marker !== undefined)
      throw new PreconditionError(
        `cannot publish ${id}: publish runs from the human shell, not an agent context (${marker} is set)`,
        [`unset ${marker} and run publish from your terminal`],
      );

    const root = await findWorkspaceRoot(io.cwd);
    if (root === undefined) throw new PreconditionError("not inside a git repository");
    const { config } = loadConfig(root);

    const outcome = await publishForge(root, config, id, {
      dryRun: values["dry-run"],
      ...(values["no-draft"] ? { draft: false } : {}),
    });
    if (values.json) {
      io.out(JSON.stringify(outcome, null, 2));
      return ExitCode.Ok;
    }
    printPlan(io, outcome);
    return ExitCode.Ok;
  },
};
