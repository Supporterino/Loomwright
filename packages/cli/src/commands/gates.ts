import { readApproval } from "@loomwright/core/approval/approval";
import { findWorkspaceRoot, loadConfig } from "@loomwright/core/config/load";
import { PreconditionError, UsageError } from "@loomwright/core/errors";
import { openStandaloneEvents } from "@loomwright/core/events/standalone";
import { ExitCode } from "@loomwright/core/exit-codes";
import { CHANGE_ID } from "@loomwright/core/git/repo";
import { driverAlive, readActive } from "@loomwright/core/state/active";
import { loadRun } from "@loomwright/core/state/run";
import { refreshGateSnapshot } from "@loomwright/core/update/snapshot";
import type { Command } from "../command.ts";

const HELP = `Usage: loomwright gates refresh <change-id>

Rewrites the change's gate snapshot (.factory/runs/<id>/snapshot/gates.json) from the current
factory.config.jsonc and profiles, records a \`gates.refreshed\` event and prints what changed.
A change runs on the gate settings it was approved with; use this after fixing a gate command.

Refused with exit code ${ExitCode.Precondition} while a live process drives the change, and for a change
that is not approved or is done. \`loomwright gate\` runs the gates by hand.`;

export const gatesCommand: Command = {
  name: "gates",
  summary: "Manage a change's gate snapshot",
  help: HELP,
  options: {},
  subcommands: ["refresh"],
  positionals: [{ name: "change-id", complete: "change" }],
  async run(args, io) {
    const [sub, id, ...extra] = args;
    if (sub !== "refresh") throw new UsageError("gates: expected `refresh <change-id>`");
    if (id === undefined || extra.length > 0)
      throw new UsageError("gates refresh: expected exactly one <change-id>");
    if (!CHANGE_ID.test(id)) throw new UsageError(`gates refresh: invalid change id "${id}"`);
    const root = await findWorkspaceRoot(io.cwd);
    if (root === undefined) throw new PreconditionError("not inside a git repository");

    const run = loadRun(root, id);
    if (run === undefined) throw new PreconditionError(`no change ${id}`);
    if (
      readApproval(root, id) === undefined ||
      run.phase === "intake" ||
      run.phase === "design" ||
      run.phase === "awaiting-approval"
    )
      throw new PreconditionError(`${id} is not approved; its gates are snapshotted at approval`);
    if (run.phase === "done")
      throw new PreconditionError(`${id} is done; its snapshot is a record`);
    const active = readActive(root);
    if (active?.changeId === id && driverAlive(active) && active.pid !== process.pid)
      throw new PreconditionError(`${id} is being driven by process ${active.pid}; stop it first`);

    const result = refreshGateSnapshot(root, id, loadConfig(root).config, run.factoryVersion);
    const events = openStandaloneEvents(root, id, run.phase);
    try {
      events.emit("gates.refreshed", result);
    } finally {
      events.close();
    }
    io.out(`refreshed gate snapshot of ${id}`);
    if (result.changed.length === 0) io.out("no changes");
    for (const path of result.changed) io.out(`  ~ ${path}`);
    return ExitCode.Ok;
  },
};
