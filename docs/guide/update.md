# Update and move a workspace

This page shows how to update an installed Loomwright workspace, roll back an update, move
the workspace to another machine and review Ponytail. See the [CLI reference](../cli.md) for
every flag and command.

## Update a workspace

1. Preview the update: run `bunx @loomwright/cli@<new> update --dry-run`. The command prints
   the plan and writes nothing.
2. Apply the update: run `bunx @loomwright/cli@<new> update`. The command commits
   `chore(factory): update to vX.Y.Z`.
3. If you need to undo the update, run `bunx @loomwright/cli@<new> rollback`.

`update` changes the workspace in these ways:
- It migrates `factory.config.jsonc` through each pending `schemaVersion` step, then completes
  it. Completion adds missing keys, blocks and comments even when no migration runs, and keeps
  your existing values and comments.
- It replaces managed files you did not edit and merges files you edited three-way.
- It keeps deleted files deleted unless you pass `--restore`.
- It skips paths in `unmanaged`.
- It re-installs git hooks and warns when detection differs from the config.
- It backs up every file it may touch, including `factory.config.jsonc`, to
  `.factory/backups/<timestamp>/` before it writes.

If a merge conflict occurs, the files contain conflict markers and the command commits
nothing. It exits with code 4. Resolve the conflict and commit the result, or run
`loomwright rollback`.

`update` needs a clean AI repo. If a change is active, queued or paused with tasks, `update`
refuses unless you pass `--force`. It never commits onto a `change/<id>` branch. Pass
`--tools` to refresh OpenSpec's files and rebuild the graph when its format changed.

`rollback` restores the files of the latest update from its backup, including the previous
lock and `factory.config.jsonc`. It restores the previous config when `update` completed or
migrated it. It commits `chore(factory): roll back update to vX.Y.Z`. It also undoes an
update that stopped on conflicts.

## Move to another machine

Everything needed to run the factory is in git. Runtime state does not travel. Before you
switch machines, finish an in-flight change with `loomwright land <id>` or
`loomwright abort <id>`.
1. Clone the workspace with its submodules: run `git clone --recurse-submodules <url>`.
2. Install the tools: install `git`, `opencode`, `openspec` and `graphify`, plus each
   repository's toolchain.
3. Initialise the workspace: run `loomwright init`. On an unchanged workspace the command
   writes nothing and makes no commit, but it re-installs the `pre-push` hooks and rebuilds
   `graphify-out/`.
4. Check the workspace: run `loomwright doctor`. The command checks the tools, lock version,
   hooks and gates.

These items do not travel to the new machine: worktrees, run state, session context,
opencode's database, caches, logs, backups and legacy archives under `.factory/`. With
`"artifacts": { "mode": "git" }`, each finished change's report, approval and usage ledger
are committed under `factory-records/` and do arrive with the clone.

## Ponytail

Ponytail is vendored minimal-code guidance at `v5.3.2@16352ac2`. The factory verifies its
content hash and injects it only into implementer and reviewer prompts. The factory's rules
and your standards take precedence over Ponytail.

Configure Ponytail with these `addons.ponytail` keys:
- `addons.ponytail.shortcutComments`: set to `"report"` to collect `shortcut:` comments into
  the report, or to `"forbid"` to fail the gate on them.
- `addons.ponytail.enabled`: `true` is provisional pending `loomwright bench ponytail`.

Run `loomwright bench ponytail` to compare runs with and without Ponytail on your models.
The bench makes real model calls and asks for confirmation before it starts. It writes
results under `docs/bench/`. See the [bench README](../bench/README.md) for the harness,
tasks and result files.
