# CLI reference

`loomwright [-C <dir>] <command> [options]` is the entry point. `-h/--help` prints help before the command or as its first token. A later `-h` or `--help` is a flag value or positional text. A token after `--` is never help. `-V/--version` prints the version. The npm package is `@loomwright/cli` (`npx @loomwright/cli@<version> <command>`).

The old `ai-factory` binary still works as a deprecated alias until 2.0.0. It prints one warning line on stderr. Set `LOOMWRIGHT_NO_DEPRECATION_WARNINGS=1` to hide it. See [deprecations](deprecations.md). The unscoped package `ai-factory` on npm is an unrelated project.

`init`, `update` and `detect --apply` refuse to rewrite a workspace that a newer version installed, because that would downgrade it. Run the matching version, or pass `--allow-downgrade` to go back on purpose.

## Exit codes

| Code | Name          | Meaning                                                                                                                                              |
| ---- | ------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------- |
| 0    | Ok            | Success                                                                                                                                              |
| 1    | Failure       | Unexpected internal failure or an unhandled tool error; `bench run` exits 1 when it stops at its `--max-cost` cap                                    |
| 2    | Usage         | Unknown command or flag, or a missing argument; invalid `--max-cost` or `--raise-budget` values also exit 2                                          |
| 3    | ConfigInvalid | `factory.config.jsonc` is missing, unparsable or fails validation                                                                                    |
| 4    | Precondition  | A precondition is not met (not initialised, dirty tree, missing tool); `resume` refuses a budget pause still over its cap with exit 4                |
| 5    | GateFailed    | `gate`: a gate failed, is missing, timed out or was not check-only                                                                                   |
| 6    | Paused        | `run`/`approve`/`resume`/`quick`: the change paused (report written) or was aborted; a budget pause sets reason `budget` and writes the pause report |
| 10   | Drift         | `detect --check` found differences                                                                                                                   |

The source of truth is `packages/core/src/exit-codes.ts`. Numbers are never reused. A budget pause
exits with exit code 6: when a task or change budget cap is exceeded, the change pauses with
`pausedReason` `budget` and writes `.factory/reports/<id>-paused.md` (the final
`.factory/reports/<id>.md` stays reserved for `done`). Exit code 2 is a usage error, including an
invalid `--max-cost` or `--raise-budget` value; exit code 4 is a precondition refusal, including a
plain `resume` of a budget pause whose cap is still exceeded. Capped budget scopes emit
`budget.warning` at `tokens.budgets.warnAt`, `budget.exceeded` on a pause and `budget.raised` when
`resume --raise-budget` lifts a cap.

## Environment variables

Every variable has a deprecated `AI_FACTORY_*` twin that is still read until 2.0.0. If both names are set and non-empty, the new name wins. See [deprecations](deprecations.md).

| Variable                              | Purpose                                                                                |
| ------------------------------------- | -------------------------------------------------------------------------------------- |
| `LOOMWRIGHT_NO_DEPRECATION_WARNINGS`  | Set to `1` to hide the `ai-factory` deprecation warning                                |
| `LOOMWRIGHT_<TOOL>_BIN`               | Overrides a tool binary, e.g. `LOOMWRIGHT_OPENSPEC_BIN` (old: `AI_FACTORY_<TOOL>_BIN`) |
| `LOOMWRIGHT_COMMIT_TIMEOUT_MS`        | Commit timeout (old: `AI_FACTORY_COMMIT_TIMEOUT_MS`)                                   |
| `LOOMWRIGHT_DOCTOR_SIGN_TIMEOUT_MS`   | `doctor` commit-signing wait (old: `AI_FACTORY_DOCTOR_SIGN_TIMEOUT_MS`)                |
| `LOOMWRIGHT_E2E`, `LOOMWRIGHT_STRESS` | Opt-in test suites (old: `AI_FACTORY_E2E`, `AI_FACTORY_STRESS`)                        |
| `LOOMWRIGHT_AGENT`                    | Set by the factory for agents (old: `AI_FACTORY_AGENT`, still set too)                 |
| `LOOMWRIGHT_GRAPH`                    | Set by the factory for agents: the graph path (old: `AI_FACTORY_GRAPH`)                |
| `LOOMWRIGHT_WORKSPACE`                | Set by the factory for agents: the workspace root (old: `AI_FACTORY_WORKSPACE`)        |

## init

```
loomwright init [--plan] [--force] [--allow-downgrade] [--no-commit] [--no-graph] [--json]
```

Installs or refreshes the factory. `--plan` prints what the command would create, replace or archive. It writes nothing. The command runs these steps in order:
1. Check git, opencode, openspec and graphify against the pinned ranges.
   - If a tool is missing or unsupported, print its install command. The command exits with 4.
   - If an existing `factory.config.jsonc` enables a feature that needs a newer version, raise opencode's floor: `mcp.roles` needs 2.2.0, and the error names it.
2. Detect the workspace, existing `opencode.json` instructions and generated contracts.
3. Write `factory.config.jsonc`. If there is none, write it with `runtime.kind` set to the
   default `"opencode"`. If one exists, complete it on every run: add missing keys, blocks and
   comments, and keep existing values and comments. `--plan` reports
   `would write factory.config.jsonc` when the config is new or completion changes its text,
   and writes nothing.
4. On the first install, archive replaced custom agents, commands and skills under `.factory/legacy/<timestamp>/`. OpenSpec's `opsx-*`/`openspec-*` files stay.
5. Render the managed files:
   - agents, standards and schemas;
   - the `AGENTS.md` and `.gitignore` blocks and `.graphifyignore`;
   - the OpenSpec `config.yaml`;
   - OpenSpec's opencode commands and skills, which `openspec init --tools opencode` generates in a scratch directory. The factory keeps your edits to them like edits to any managed file.
6. Write `factory.lock.json`.
7. Install `pre-push` hooks in the AI repo and every checked-out submodule.
8. Commit the result.

If you run it again on an unchanged workspace, it changes nothing.

How it treats files that already exist:
- The factory keeps a file you edited. `loomwright update` merges it.
- The factory does not recreate a file you deleted.
- If the factory never created a file, it stops `init` before it writes anything. `--force` overwrites the file, or you list it under `unmanaged`. On the first install, the factory archives custom agents, commands and skills in the paths it takes over under `.factory/legacy/<timestamp>/` instead of colliding with them.
- The factory keeps an existing `openspec/config.yaml` (a team already using OpenSpec): the first config lists it under `unmanaged`. Add the factory's workspace context to it by hand if the architect should see it.

To override a tool binary, set `LOOMWRIGHT_<TOOL>_BIN`, e.g. `LOOMWRIGHT_OPENSPEC_BIN`. The deprecated `AI_FACTORY_<TOOL>_BIN` still works. If both variables are set, the new name wins.

### Moving to another machine

Git contains everything needed to run the factory. It does not contain the runtime state.
1. Clone the workspace. With submodules, use `git clone --recurse-submodules`, or run `git submodule update --init --recursive` afterwards.
2. Install the tools `git`, `opencode`, `openspec` and `graphify` plus the repos' own toolchains.
3. Run `loomwright init`. On an unchanged workspace it writes nothing and makes no commit, but it re-installs the `pre-push` hooks (they live in `.git/hooks`, which a clone does not carry) and rebuilds `graphify-out/` (gitignored).
4. Run `loomwright doctor` to check the tools, lock version, hooks and gates.

The following does not travel: worktrees, run state, session context, opencode's database, caches, logs, backups and legacy archives under `.factory/`. Before you switch machines, finish an in-flight change with `land` or `abort` it; there is no mid-change handoff. With `"artifacts": { "mode": "git" }`, the factory commits each finished change's report, approval and usage ledger under `factory-records/`, and they arrive with the clone.

## adopt

```
loomwright adopt [<change-id>... | --all] [--dry-run] [--json] [--normalize] [--preserve-progress]
```

Takes over OpenSpec changes that existed before the factory. `init` leaves `openspec/changes/` alone, so a team that already uses OpenSpec keeps its pending changes. If you pass no ids and no `--all`, `adopt` lists the changes.

Adoption is conservative by design:
- It reads the change, runs the same validation as `approve` (OpenSpec strict, `proposal.md`, `tasks.md` DAG) and writes `.factory/runs/<id>.json`.
- It writes no git state and starts no model. The run gets `origin: "openspec"`; `approve` creates the `change/<id>` branch lazily.
- A valid change becomes `awaiting-approval`. An invalid or incomplete one becomes `paused` with the issues, so `status` shows it and `resume` can repair it.
- If all tasks of a change are checked, the command does not adopt it; archive it with `openspec archive <id>`.
- If a change is partially implemented, the command refuses it unless you pass `--preserve-progress`. That flag trusts the checked tasks and, at approval, creates them as `merged`; commit that work on the base branch first.
- The factory refuses custom OpenSpec schemas; it supports the built-in `spec-driven` schema.

`--normalize` runs one architect session on a change that does not validate. The prompt tells the architect to preserve the existing intent, requirement text, task ids and checked state. It adds or repairs only the factory's indented `repo`, `deps` and `touches` metadata (and missing proposal sections). The flag requires a clean AI repo, committed change files, the base branch, no active change and model credentials. It spends tokens.

`--dry-run` computes the same validation and reports the phase it would register. It writes no run state. `--json` prints the results. With `--normalize`, progress goes to stderr so stdout stays parseable.

Exit codes: 0 adopted/skipped, 4 refused (partial progress without the flag, custom schema, unknown id), 6 registered but paused.

## update

```
loomwright update [--dry-run] [--tools] [--restore] [--force] [--allow-downgrade] [--json]
```

Upgrades an installed workspace to the factory version you run. It makes one local commit, `chore(factory): update to vX.Y.Z`. It prints the plan first; `--dry-run` stops there.
- It migrates `factory.config.jsonc` through each pending `schemaVersion` step, then completes
  it. Completion adds missing keys, blocks and comments even when no migration runs and keeps
  existing values and comments. The plan and `--dry-run` report `update: factory.config.jsonc`
  when the config changes.
- It re-renders managed files:
  - It replaces files you did not edit.
  - It merges files you edited three-way with the previous template as the base.
  - A file you deleted stays deleted; `--restore` recreates it.
  - It skips paths in `unmanaged`.
  - A modified or deleted vendored Ponytail file stops the update; `--restore` puts the vendored copy back.
- It reinstalls the git hooks and warns when detection differs from the config.
- `--tools` regenerates OpenSpec's opencode commands and skills, merges them like other managed files, and rebuilds the graph when its format changed or a Graphify release other than the installed one built the graph. A plain `update` only warns.
  - The tool version ranges in the lock always follow the factory version: they are its requirements, not a choice. The opencode floor is the higher of the base floor and the enabled features' floors (`mcp.roles` → 2.2.0).
  - If the installed opencode is below that floor, the command prints a warning naming the feature; `update` continues and writes the new floor.
- `--dry-run --json` lists the planned paths and actions, not the rendered contents. It includes `factory.config.jsonc` when the config changes.

It needs a clean AI repo. If a change is active, queued or paused with tasks, `update` refuses. `--force` updates anyway, and those changes keep the agent and gate definitions from their approval. `update` never commits onto a `change/<id>` branch, even with `--force`. Switch the AI repo to your base branch first (`git switch main`); `resume` switches back, and the change keeps its definitions.

The command backs up every file it may touch to `.factory/backups/<timestamp>/` first. If a merge conflict occurs, it leaves markers, commits nothing and exits 4: resolve and commit, or run `rollback`. It never touches submodules (apart from hooks), `openspec/specs` and `openspec/changes`. See [CHANGELOG.md](../CHANGELOG.md) for what each version changes, and [fleet-update.sh](fleet-update.sh) for updating many workspaces.

## rollback

```
loomwright rollback
```

Restores the files of the latest update from its backup, including the previous lock and `factory.config.jsonc`. It restores the previous config when `update` completed or migrated it. It commits `chore(factory): roll back update to vX.Y.Z`. It also undoes an update that stopped on conflicts.

## doctor

```
loomwright doctor [--json]
```

Runs a read-only health check. It checks:
- **Tools:** compares the installed git, opencode, OpenSpec and Graphify against the lock's ranges and against what this factory version supports, including the opencode floors its configured features need. An enabled feature whose floor the installed opencode misses is a failure; a lock whose opencode floor is behind the config is a warning that points at `loomwright update`. The check also tests the factory version that wrote the lock. `runtime.kind` in `factory.config.jsonc` (default `"opencode"`) selects the active runtime adapter, and the credential and model checks below go through that adapter.
- **Install:** checks the config, the managed files (out of date, edited by you, deleted by you) and the Ponytail content hash.
- **Repos:**
  - checks submodule state. For uninitialised submodules, it offers `git submodule update --init` when you run it in a terminal;
  - checks for clean working trees;
  - checks the `pre-push` hook in the AI repo and every submodule.
- **Gates:** prints the resolved command for every repo and gate type as a table. It flags a missing gate and an executable that is not on `PATH` or in the repo's tool directories (`node_modules/.bin`, `.venv/bin`). For script gates (`npm run lint`), it checks only the runner. It skips the write-mode script warning when the repository/gate pair has a `gates.overrides.<repo>.<type>` entry, because an override replaces the script lookup.
- **Caches:** reports the sizes of the dependency caches, worktrees, logs and backups under `.factory/`.
- **Credentials:** reports the stored credentials of the configured providers (from `opencode auth login`) without their values. It imports them into the throwaway database used by the model check, exactly as the runtime imports them into its private server.
- **Models:** `opencode models` must list every configured model when it runs with the same curated environment as the pipeline's server. If the provider credentials of a model are neither stored nor exported, the check fails here.
- **Gates** also warns when a TypeScript repo's `tsconfig.json` does not turn on `strict` (the types gate checks what the project's config enforces).
- **Tool scan:** the executable check skips shell reserved words and special builtins (`continue`, `case`, `eval`, `.` and the like). The check therefore does not report a gate such as `for f in x; do …; continue; done` as a missing tool.
- **Commit signing:** when `commit.gpgsign` is on and `commits.sign` is `inherit`, `doctor` makes one signed test commit in a temporary repository that copies the signing settings (`gpg.format`, `gpg.program`, `gpg.ssh.program`, `user.signingkey`).
  - A signer that hangs or fails produces a failing `commit signing` check with a fix: unlock the signer, or set `"commits": { "sign": false }`. `doctor` skips the check when `commits.sign` is `false` or signing is off.
  - The wait is 15 seconds (`LOOMWRIGHT_DOCTOR_SIGN_TIMEOUT_MS` shortens it in tests; `doctor` still reads the old `AI_FACTORY_DOCTOR_SIGN_TIMEOUT_MS`).
- **Prisma TypedSQL:** when an extra gate or a generated contract runs `prisma generate` without `--sql` in a repo whose schema enables `typedSql` and whose outputs cover the generated `sql/` directory, the check warns. A plain generate deletes that output, so the gate would always report drift.
- **Graph:** reports a missing graph, a wrong format, a graph built by another Graphify release than the installed one, or one built at another commit than `HEAD`.
- **Changes:** reports an active-change lock that nothing is driving, and a corrupt run file, `active.lock` or `queue.json`.
- **Environment:** checks proxy variables (seen applied to local provider traffic), and that Graphify runs without auto-refresh or an LLM backend.

The command exits 4 when any check fails. Warnings exit 0.

## completion

```
loomwright completion [<bash|zsh|fish>] [--install] [--rc <file>]
```

Prints a completion script. With `--install`, it adds a marked, idempotent block to the shell's rc file. Completion covers:
- every visible command;
- every optional flag of the selected command (also on an empty word). It skips non-repeatable flags already used and stays silent after `--`;
- values: change ids and task ids from the workspace state, repo and agent names from the config, configured model ids, bench cases and levels, shells, and file/directory paths;
- comma-list values (`--levels lite,f`, `--by change,agent`).

```bash
loomwright completion zsh            # print it
loomwright completion zsh --install  # add to ~/.zshrc
loomwright completion --install      # detect from $SHELL
```

The rc file is `~/.bashrc`, `${ZDOTDIR:-$HOME}/.zshrc` or `${XDG_CONFIG_HOME:-$HOME/.config}/fish/config.fish`. `--rc` overrides it and requires `--install`. If an existing block is malformed, the install stops instead of overwriting it. Running it again is a no-op. The zsh script uses `compdef`, so load it after `compinit` (the normal zsh setup).

Completing values never writes and never calls a model. It exits 0 even if the workspace is not initialised: a missing or corrupt file simply produces no candidates.

## detect

```
loomwright detect [--apply [--no-commit] [--allow-downgrade]] [--check] [--json]
```

Re-detects the layout, repos, languages and contracts. It prints the differences from the config:
- `+` marks an addition, `-` a removal, `~` a change.
- If there is no config, it prints what `init` would propose.
- `--apply` writes the changes with comment-preserving edits. It then regenerates implementer agents, scopes, the OpenSpec context and hooks, and commits (`--no-commit` to skip). It merges agents you edited three-way like on `update`, so a new language's standard reaches them. If a merge conflict occurs, it leaves markers, commits nothing and exits 4. If a failure occurs before the sync, the config stays unchanged.
- `--check` exits with 10 when there is drift.
- `--json` prints `{ root, hasConfig, detection, changes, applied }`.

## gate

```
loomwright gate <change-id> [--task <id>] [--repo <name>] [--full] [--json]
```

Runs format, lint, types and tests.
- `--task` gates a task worktree (`.factory/worktrees/<change>/<repo>/<task>`) against `change/<id>`. It runs file-scoped format/lint and affected tests only.
- Without `--task`, it gates every repo that has `change/<id>` checked out against its default branch. `--full` runs whole-repo gates and the full suite.
- `loomwright gate` never installs dependencies: it gates a checkout you control and stays read-only about dependency state. The pipeline's full-suite phase installs in its own checkouts before its gates (ADR-0053).
- Gates resolve as `gates.overrides` → the repo's own script (`gates.scripts` names in package.json, Makefile, justfile or Taskfile) → profile defaults. An override replaces the script lookup, so the command does not read or warn about the script for that pair; `"skip"` also counts as an override entry. If a gate has no command, it fails; set the override to `"skip"` to opt out explicitly.
- If a gate modifies files, it fails as "not check-only", and the command restores the worktree.
- If a change has a definitions snapshot (taken at `approve`), the gate uses that snapshot, like the pipeline does, not today's config.
- The command redacts gate output (tokens, credentials, env secrets) before it prints, stores or sends it to an agent.
- `--json` prints `{ change, passed, reports: [{ repo, mode, base, passed, changed, results: [{ type, status, cwd, command, source, exitCode, durationMs, output }] }] }`. The command compacts `output` (no ANSI codes, failures with context, capped at `tokens.gateOutputMaxLines`).

## gates

```
loomwright gates refresh <change-id>
```

`gates refresh` rewrites a change's gate snapshot (`.factory/runs/<id>/snapshot/gates.json`) from the current `factory.config.jsonc` and the profiles. It records a `gates.refreshed` event and prints the changed paths (`~ gates.overrides…`, or `no changes`). A change runs on the gate settings from its approval, so fixing a gate command in the config does not reach a running change until you refresh it. When the config's `gates` section differs from the snapshot, `resume` prints ``⚠ gate settings differ from the snapshot; run `loomwright gates refresh <id>` to use them``. It only warns and changes nothing.

If a live process drives the change, if the change is not approved yet, or if the change is `done`, the command exits 4. It is the plural of `gate`, which stays the manual gate runner.

## repoint

```
loomwright repoint <change-id> [--json]
```

Run this after the submodule MRs of a change have merged upstream.
1. Find the provisional bump commit (`chore(submodules): bump for <id> [provisional]`).
2. Fetch each submodule.
3. Find the merged commit: fast-forward, merge commit, `Change-Id` trailer, or the squash commit with the same patch-id.
4. Commit the real pointers in the AI repo as `chore(submodules): repoint <id>`.

If an MR has not merged, its pointers stay provisional and the command exits with 4. Run it again later. Nothing is ever pushed.

`loomwright repoint` uses the `origin` remote. `loomwright forge sync <id>` runs `repoint` with each repo's forge remote once every submodule pull request is merged (see [forge](forge.md)).

## publish

```
loomwright publish <change-id> [--dry-run] [--no-draft] [--json]
```

Pushes a finished change's branches and opens or updates one pull request per touched repo. It requires `"forge": { "enabled": true }` in `factory.config.jsonc` and a `done` change with its final report. It refuses with exit 4 when the forge is disabled, the change is not `done`, the report is missing, a stored pull request is already merged, or `LOOMWRIGHT_AGENT`/`AI_FACTORY_AGENT` is set. See [forge](forge.md).
- It pushes each touched repo's `change/<id>` to the repo's configured `forge.remote` with a plain `git push`. It passes no bypass flag, and the installed pre-push hook stays in place.
- It opens one pull request per repo in dependency order from `config.contracts`, with the AI repo last. It cross-links sibling pull requests in every body. The body is the final report followed by an invisible `<!-- loomwright-forge: ... -->` footer.
- A re-run updates the existing pull request instead of opening a second one. A draft pull request stays draft, because draft is creation-time only.
- It writes `.factory/forge/<id>.json` with each repo's remote, branch, base, number, URL, state and draft flag. It emits `forge.published` and one `forge.pr.opened` per created pull request.
- `--dry-run` prints every branch push and every pull request it would create or update. It pushes nothing, calls the API, writes no state and emits no event.
- `--no-draft` opens ready pull requests instead of drafts. `--json` prints the outcome as one JSON object.

Exit codes: 0 ok, 4 refused or a failed push or API call.

## forge

```
loomwright forge sync <change-id> [--no-repoint] [--json]
```

Refreshes the stored pull request states in `.factory/forge/<id>.json` from the provider, rewrites the file and prints each repo's number, state and link. It emits one `forge.pr.merged` per pull request newly seen merged.

In the submodules layout, once every submodule pull request is merged and a provisional pointer bump exists, it runs `repoint`, fetching each repo from its own forge remote. `--no-repoint` reports the state only and commits nothing. `--json` prints one JSON object with the repos, their states and any repoint outcome.

Exit codes: 0 when every stored pull request is merged, 4 when no forge state exists (run `loomwright publish <id>`) or any stored pull request is not merged.

## diff

```
loomwright diff <change-id> [--stat] [--repo <name>] [--json]
```

Shows a change's committed patch against the base branch `land` would merge it into, per touched repo. It reads `change/<id>` against the merge base (a three-dot diff), so unrelated commits that landed on the base after the change branched do not show up. The command is read-only: it never fetches, merges, switches branches, writes state or pushes. It works for a change in any phase. When a change is `done`, the CLI advertises this command as the step before `land`.
- `--stat` prints one row per file with its added and deleted counts instead of the patch.
- `--repo <name>` restricts the output to one configured repo.
- `--json` prints the `ChangeDiff` result: the change id and, per repo, `repo`, `path`, `target`, `branch`, `status` (`diff`, `empty` or `missing`), `files` and `patch`.

Exit codes: 0 ok, including a repo with no `change/<id>` branch (it prints `no change branch`); 2 for an unknown `--repo`; 4 for an unknown change id.

## land

```
loomwright land <change-id> [--dry-run] [--local] [--yes] [--json]
```

Merges a finished (`done`) change back into its base branches and removes what it no longer needs. It never pushes.
1. Merge each touched submodule's `change/<id>` into its tracked branch (`.gitmodules`), `defaultBranch`, or `main`.
2. If a submodule produced a merge commit, add a `chore(submodules): point to landed <id>` commit to the AI repo's `change/<id>` before you merge it.
3. Merge the AI repo's `change/<id>` into its default branch (or `main`).
4. Delete the change branch and leftover `change/<id>--<task>` branches in every touched repo.
5. Remove worktrees, drafts, context packs, paused reports, approvals and run state.

The command keeps these files as the record: `.factory/reports/<id>.md`, `.factory/usage/<id>.json` and `.factory/logs/<id>/`. With `"artifacts": { "mode": "git" }`, it also commits the report, approval and usage ledger under `factory-records/` before cleanup; `--dry-run` lists that as `would record`. With the default `"local"`, a successful land ends with a hint pointing at `artifacts sync <id>` so the records are not silently left behind.

This is the local-only path. If the submodule MRs already merged upstream, use `repoint` instead. `land` merges the local change branches into the local base branches.

When `forge.enabled` is true and `.factory/forge/<id>.json` records a pull request that is not merged, `land` refuses with exit 4 and names `loomwright forge sync <id>`. It reads the stored state only and makes no network call. `--local` bypasses the refusal and lands locally anyway. `land` keeps `.factory/forge/<id>.json` in its kept list.

The command requires a `done` change, clean repo checkouts and clean change worktrees. If a merge conflict occurs, it aborts that repo's merge and leaves all change branches in place. If a branch cannot be deleted (for example because it is checked out), the command reports it and keeps the run/approval so `land` can be retried; it then exits with 4. In the submodule layout, a conflict after earlier submodules merged leaves those submodules landed on their local base branches.

`--dry-run` prints the planned merges and cleanup paths without changing anything. `--local` lands locally even while stored pull requests are open. `--json` prints the same outcome as JSON.

**Pointer bumps.** In a submodule workspace, the AI repo is dirty after you commit inside `repos/<repo>`: its submodule pointer moved. That normally blocks `land`.

If the AI repo is dirty only in submodule pointers and each pointer equals the head of that submodule's `change/<id>`, `land` offers to commit them on the AI repo's `change/<id>` as `chore(submodules): point to change/<id> heads`. It asks `commit the pointer bumps of <paths> as "<subject>"?`. `--yes` commits without asking. Without a terminal and without `--yes`, it refuses and names `--yes`.

If a submodule is itself dirty, `land` skips the offer. If a pointer does not equal the head of that submodule's `change/<id>`, `land` stops with an exit 4 that names the repo. Any other dirty path stops `land` as before.

If a commit times out on a locked signer, `land` stops with the signing message and exit 4. It is safe to retry once the signer works (see `commits.sign`).

## status

```
loomwright status [<change-id>] [--json] [--watch [--interval <seconds>]] [--task <id>]
```

Shows the active change and its driver, the queue, and each change's details. The details include token usage (by agent and task, retry overhead, wasted re-reads) and how far the graph lags behind the merges:
- the phase
- the branches
- the task DAG with states, attempts and the last gate output
- the full-suite result per repo, the contract gate results and the provisional pointer commit
- the worktrees
- corrupt run files, `active.lock` or `queue.json`, with how to recover (other changes still show)
- when a change has a budget cap or paused for budget, a `budget:` line with spent tokens and cost, the effective cap, the spent percentage, a warning marker when spend reaches `tokens.budgets.warnAt` and the pause reason (`budget`). Task rows show their task budget when `tokens.budgets.task` sets a cap.
- when a clarification is `pending`, an awaiting-answer line that names the step and the question count and shows `loomwright tui (Q)`: `awaiting answer: <step> — <n> question(s) (loomwright tui (Q))`

`status --json` carries the pending clarification in the run document. When every clarification is `answered`, `skipped` or `unanswered`, `status` prints no awaiting-answer line for the run. It also carries each run's `budget` object with `change` and `tasks` entries, each holding `spent` (`tokens`, `cost`), `cap` (`maxTokens`, `maxCost`), `percent` (`tokens`, `cost`), `warning` and `pausedReason`.

`--watch` reprints the same view after each event and at least once per `--interval` seconds (default 2), until Ctrl-C. The interval ensures an idle run still gets a fresh timestamp. On a terminal it clears the screen. When piped, it prints a separator between frames, so a second terminal can watch a long run.

If the change has no `.factory/events/<id>.jsonl` (an older run or one that never bound), it falls back to reprinting at `--interval`.

`--interval` is the heartbeat period and the fallback poll period; it does not delay a frame that an event triggers. `--watch` and `--json` exclude each other. [docs/events.md](events.md) documents the stream it follows.

`--task <id>` (needs a change id; not with `--json` or `--watch`) prints one task's full detail instead of the table: status, failures (`2 of 4`), the whole last error and last gate output, handoff risks and open questions, touches, deps, worktree, branch, the base commit the last attempt started on, the operator answers from `retry --answer`, and the last five history entries. The table truncates the last error; this view does not. If the task is unknown, the command reports a usage error (exit 2).

If you pass no id, `status` also prints one workspace-wide usage line, and `--json` includes `workspaceUsage` (the same totals as `loomwright usage`).

## events

```
loomwright events <change-id> [--follow] [--from <n>] [--task <id>] [--json]
```

Prints a change's stored event stream from `.factory/events/<id>.jsonl` as JSONL, one stored line per line and unchanged. The default output is already the canonical JSONL, so `--json` is only the explicit spelling of the same bytes: it adds no wrapper, field, sort or reformatting. If a line is corrupt, the command reports it on stderr and still prints the rest of the stream. [docs/events.md](events.md) documents the format.
- `--follow` keeps printing new events until Ctrl-C.
- `--from <n>` starts at sequence number `n` (inclusive, default 1).
- `--task <id>` prints only the events that name that task: its `task`, a `tasks` list that contains it, or a gate event whose `step` is the task. Lines stay byte-for-byte as stored. Run-wide events (phase changes, artifact syncs) are not task events and are left out.
- The command flushes the output before the process exits, so `loomwright events <id> | grep …` sees every line on macOS pipes (ADR 0057).
- Exit codes: 0 ok, 2 for a non-integer or non-positive `--from`, 4 for an unknown change (no run state and no event log). An empty stream prints nothing and exits 0. A landed change keeps its event log, so its stream stays replayable after `land`.
- While a question is `pending`, its `question.raised` line prints with `status: "pending"` like any other stored line.

## tui

```
loomwright tui [--replay <file>] [--once] [--ascii]
```

Opens the terminal UI: the run list, the run view with its task graph, detail and activity tail folded from every event, intake, the approval overlay and the questions pane. It reads the run state and the event stream.

The long actions (intake, approve, approve only, reword, reapprove, resume and land) are detached CLI children, while answer, abort and retry are short in-process writes, so quitting it never stops a run.

The UI persists an answer immediately when no driver owns the run; otherwise the command queues it in the run's inbox for the driver. A pending clarify question shows as awaiting answer. While a live driver waits on the prompt, it consumes a matching inbox answer during the wait and closes the prompt without a terminal keystroke.

`-C` selects the workspace.

`--replay <file>` renders a recorded JSONL event stream instead of a workspace and is read-only: no write action, no status poll, no child.

`--once` renders exactly one frame, prints it without cursor control and exits. It requires `--replay` and is what CI smoke-tests. `--ascii` forces the ASCII glyph set.

The command needs a terminal: without a TTY and without `--replay`, it prints the `status --watch` / `events --follow` hint and exits 1.

`l` lands a `done` run from the UI: a confirmation, then a detached `land <id>` child that merges locally and pushes nothing. Replay disables it.

Exit codes: 0 ok, 1 no TTY, 2 invalid flags or an unreadable replay file.

See [docs/tui.md](tui.md) for the keys and the screens.


## usage

```
loomwright usage [--since <date>] [--until <date>]
                 [--change <id>]... [--agent <id>]... [--model <id>]...
                 [--by <list>] [--json]
```

Reports every token and cost the factory has spent in this workspace. The total covers all changes, quick tasks and archived runs. The command reads every ledger: the live `.factory/usage/<id>.json` and, when artifacts are tracked, the committed `factory-records/usage/<id>.json`. The live ledger wins for an id. The command enforces nothing.
- `--since` and `--until` are inclusive UTC days (`YYYY-MM-DD`).
- `--change`, `--agent` and `--model` accept a repeatable flag or a comma list.
- `--by` selects the tables: `change`, `agent`, `model` and `day`. The default is `change,agent,model`. `--json` always includes every dimension.
- The human report shows the total (tokens, cache reads, output, cost), sessions, changes, the period, retry overhead and wasted re-reads.
- The command lists a corrupt ledger on stderr and skips it; the rest still aggregates. Missing usage is not an error: `usage` prints `no usage recorded yet`.
- `usage` reads state only. It works without a valid config and never blocks a run.
- For each change or quick task, the human report prints a `budget <id>:` line with spent tokens and cost, the effective cap, spent percentage, a warning marker at `tokens.budgets.warnAt` and the pause reason (`budget`). Changes use `tokens.budgets.change`; quick tasks use `tokens.budgets.quick`. A ledger with run state is always treated as a change, even when its id starts with `quick-`; the id prefix is only a fallback for ledgers without run state.

The JSON shape is versioned (`version: 1`). It contains `totalTokens`, `sessions`, `changes`, `byChange`, `sessionsByChange`, `byAgent`, `byModel`, `byDay`, `retryOverhead`, `wastedReads`, `filters`, `corrupt` and a `budgets` map keyed by change id whose entries carry `spent`, `cap`, `percent`, `warning` and `pausedReason`.

## artifacts

```
loomwright artifacts sync <change-id>
loomwright artifacts sync --all [--dry-run] [--json]
```

Copies the records of a finished change out of the gitignored `.factory/` into the committed `factory-records/` tree. The records then survive a fresh clone and another machine:
- `factory-records/reports/<id>.md` — the final close report;
- `factory-records/approvals/<id>.json` — approver, spec commit and pass count;
- `factory-records/usage/<id>.json` — the token/cost ledger, with `wastedReads` stored in it because the logs it comes from stay local.

The command requires `"artifacts": { "mode": "git" }` in `factory.config.jsonc`. The default `"local"` keeps everything in `.factory/` and makes `sync` exit 4. `--all` backfills every id that still has local records in one commit. `--dry-run` writes and commits nothing.
- `close`, `land` and `quick` call it automatically. `land` records before its cleanup deletes the local approval.
- The command compares the content first, so re-running writes nothing and makes no commit. It commits each changed record as `docs(factory): record <id>` with a `Change-Id` trailer, in its own commit, so unrelated staged work is untouched.
- The command never copies logs, paused reports (they embed gate output), context packs, drafts, snapshots or run state.
- `doctor` reports the record count. When the mode is `git` but the directory is gitignored or missing, it warns.

## retry

```
loomwright retry <change-id> --task <id> [--add-touch <glob>]... [--answer <text> | --answer-file <path>]
```

After a human fix, use it. It resets a failed task's retry budget and un-cancels the dependent tasks that the failure cancelled. Continue with `resume`.
- `--add-touch <glob>` appends a glob to the task's `touches` (repeatable). It refuses absolute paths, backslashes and `..` segments (exit 2). Use it when a task failed with a scope violation on a file it legitimately needs.
- `--answer <text>` records an operator answer. `--answer-file <path>` reads the answer from a file (relative to the current directory, trimmed). Give one of them, not both. The next attempt's prompt shows every answer. Use it to answer a task that ended `blocked:`.
- The command stores both amendments in the run state (`tasks[].touches`, `tasks[].answers`) and records them as a `task.amended` event; nothing hand-edits the context pack.
- Before `approve`, `retry` refuses (exit 4). Until then `openspec/changes/<id>/tasks.md` is the task plan, so edit that file instead. See [Which file holds the task plan](#which-file-holds-the-task-plan).
- Every `task.retried` event carries the failure in `error` (500 characters at most). The console retry line shows it, with a `loomwright status <id> --task <n>` hint when it was cut.
- When the next attempt of a kept task worktree starts, the factory rebases the worktree onto the current head of `change/<id>`. The next attempt then sees a commit you made meanwhile. See [Operator commits on a change branch](#operator-commits-on-a-change-branch).

## abort

```
loomwright abort <change-id>
```

Stops the change safely. The driver finishes in-flight merges and interrupts agents. The command keeps branches and worktrees, releases the active-change lock and removes the change from the queue. It does not start the next queued change automatically.

## discard

```
loomwright discard <change-id> [--force]
```

Removes a change that is not going to land. It removes the `openspec/changes/<id>/` folder, the local `change/<id>` and `change/<id>--<task>` branches in every repo, the worktrees, drafts, context packs, run state and the queue and active entries. It is the clean way out of a change someone started wrong; `abort` keeps everything.

Before it removes anything, the command copies the run state, events, context packs, approval and change folder to `.factory/discarded/<id>-<timestamp>/`. It then prints that path.
- An approved change needs `--force`; an unapproved one does not.
- A change that a live process drives cannot be discarded, even with `--force`. Stop it first (`abort`).
- An unreadable config does not stop the command; it then handles the branches in the workspace root only.
- The command pushes nothing. Logs, usage and reports stay under `.factory/`.

## refine

```
loomwright refine "<request>"
```

Asks a few scope, out-of-scope, verification and constraint questions. It then writes a refined request to `.factory/requests/<slug>.md`. It designs or implements nothing. Feed the file to `run --request`.

## quick

```
loomwright quick "<task>" [--repo <name>] [--agent <id>] [--no-review] [--max-cost <usd>] [--verbose|--quiet]
```

Runs the no-OpenSpec path. It creates a `task/<slug>` branch (prefix from `workflow.quick.branchPrefix`), implements the task, runs the repository gates, runs one review pass and makes one local commit. It still applies the factory's edit scope, secret rules and gates. It skips only the spec and approval hash. The branch stays checked out.

`--max-cost <usd>` is a one-off quick cost cap: a positive number that overrides `tokens.budgets.quick.maxCost` for this invocation and enables cost enforcement for that cap even when `tokens.mode` is `"report"`. Exceeding it stops the quick task with a budget failure and exits with exit code 6 (a budget pause). A zero, negative or non-numeric value exits 2 and names `--max-cost`.

## run

```
loomwright run "<request>" [--request <file>] [--request-file <file>] [--no-interactive] [--rewords] [--max-cost <usd>] [--verbose|--quiet]
```

Starts a change and runs it up to spec approval. `--request` reads the request from a file (for example a file written by `refine`). `--request-file` does the same and is the flag to use for a request with backticks, quotes or `$`, which a shell would mangle on the command line. It refuses a positional request or `--request` next to it. See [Requests with backticks or quotes](#requests-with-backticks-or-quotes).
`--max-cost <usd>` is a one-off change cost cap: a positive number that overrides `tokens.budgets.change.maxCost` for this invocation and enables cost enforcement for that cap even when `tokens.mode` is `"report"`. The run state records the one-off cap so `resume` keeps it. Exceeding it pauses the change with reason `budget`, writes `.factory/reports/<id>-paused.md` and exits with exit code 6 (a budget pause). A zero, negative or non-numeric value exits 2 and names `--max-cost`.
1. Run intake with the orchestrator: change id, summary and likely repos.
2. Create `change/<id>` in the AI repo before design.
3. Run explorers per likely repo in parallel.
4. Let the architect write `openspec/changes/<id>/`.
5. Validate the change with the CLI.
6. If the validation fails, let the architect repair the change.

`--rewords` accepts rewords while this change runs. The setting is `workflow.rewords` in `factory.config.jsonc` (default off).

If the intake orchestrator or architect lists `openQuestions` in its handoff and stdin is a terminal, the CLI asks the questions. It sends the answers back to the same session and lets the agent update the request or spec. It writes the Q&A to `openspec/changes/<id>/questions.md` and `.factory/clarifications/<id>.md`.

`workflow.refine` gates asking. `workflow.clarifyRounds` (default 2) caps the rounds per phase; the factory records questions beyond the cap as unanswered. `--no-interactive`, or no TTY, records the questions without asking and continues. The factory removed `run --interactive`: use `refine` + `--request` for a pre-run interview.

While a prompt waits, the heartbeat reports `waiting for your answer (<step>, <n> question[s]) · <wait elapsed> · <question first line>` instead of counting the session as running. It repeats the capped first question line and does not count the wait toward the session's elapsed time or `agent.finished.durationMs`.

Before a design/adopt prompt waits (when a run exists), the run state records every question as `pending` and announces it with a `question.raised` event with status `pending`. `status` prints an awaiting-answer line naming the step, question count and `loomwright tui (Q)`. `events` prints the pending line.

`workflow.clarifyTimeoutMinutes` (integer 0–1440, default 0 = disabled) bounds the wait per question. On timeout, the prompt closes. The factory records the current and remaining questions as `unanswered` and keeps earlier answers. The CLI prints a hint naming `loomwright tui (Q)` and continues as `--no-interactive` does, with no clarify follow-up turn when the round has no answered or skipped question.

On Ctrl-C or SIGTERM during a clarify wait tied to a change, the CLI prints `answer in loomwright tui (Q), then loomwright resume <id>`. It cancels the prompt, settles pending questions to `unanswered`, rewrites the clarification files and stops resumable in the current phase (exit code 6). Before a change id exists, intake keeps the generic `interrupt: stopping safely` message.

When another change occupies the AI-repo checkout, the factory drafts the new change in `.factory/drafts/<id>`. Exit 0 means it awaits approval. Exit 6 means the spec does not validate yet.

Every agent call prints when it starts (step, agent, model) and when it ends (outcome, duration, tokens). Gates and dependency installs print when they run. A 30-second heartbeat lists what is still running. `--verbose` adds one line per tool call and every gate start. `--quiet` keeps only phase banners, merges, failures and the summary. The same flags work on `approve`, `resume` and `quick`.

## approve

```
loomwright approve <change-id> [--no-continue] [--verbose|--quiet]
```

Validates the change and commits the spec (`docs(spec): <id>`). It records the approval in `.factory/approvals/<id>.json`: the approver (git `user.email`), the spec commit and a content hash with task checkboxes normalised out.

It then continues automatically: activation, implementation, review and tests, contracts, full suite, close. If another change is active, the factory queues this change and starts it when the active change closes.

When the pipeline finishes the change, the output ends with `next: loomwright land <id>`.

`approve` is the initial gate only. Once implementation has started, `reapprove` (hand edit) or `reword` (architect applies review findings) accepts a spec edit.

By default, review runs once per touched repo. `workflow.reviewRounds` (1–10) raises that count. After a round with `must`/`should` code findings, every touched repo gets another reviewer-only pass on the full `base..change/<id>` diff until a pass is clean or the change reaches the cap. The last fix round always runs. At the cap, the remaining findings stay in the report and the pipeline proceeds. The tester still runs once per repo.

## reword

```
loomwright reword <change-id> [--finding <n,...>] [--prompt <text>] [--dry-run]
```

An implementer cannot fix review findings that point at `openspec/changes/<id>/`. They do not become tasks. They pause the change and appear in the pause output (and in the run state as `specFindings`).

The factory tells reviewers to set `file` to that spec path when the fix is wording, even if the mismatch shows in a code file. If a reviewer misses that and the resulting `review-fix` task blocks with a reason naming `openspec`, the factory moves its finding into `specFindings`, drops the impossible task and pauses the same way instead of failing the change.

`reword` runs one architect session over the change folder to apply the findings. The architect may change only wording and clarity: the task list (ids, deps, touches and count) must stay as approved, and the architect may not write outside the change folder.

After each architect turn, the factory validates the change with the same check the commit uses: OpenSpec strict plus the proposal and `tasks.md` checks. If issues remain, the factory sends them back to the same session as a follow-up prompt, up to `gates.maxRetries` rounds (default 3, maximum 10; `0` disables the rounds).

It feeds every issue back verbatim. An `omits scenario(s)` issue carries extra guidance: the requirement and scenario(s) still exist and the architect must keep them, and deleting or renaming them is not a fix.

Intermediate edits stay on disk; the factory commits or re-stamps nothing until the change validates. On success, the factory commits the result on `change/<id>` as `docs(spec): reword <id>` and re-stamps the approval with the new commit and hash (same approver; the factory keeps the replaced hash in `history`).

An exhausted loop restores the change folder byte-for-byte, keeps the findings and fails with `does not validate` and the remaining issues. The scope audit, the task-DAG check and the final validation still run after the rounds. A failed, blocked or structural attempt restores the change folder and keeps the findings.

`--dry-run` gets the same rounds, then shows the diff and restores. Continue with `loomwright resume <id>`.

When the run's mode is on and its own driver is alive, `reword` only queues the request. It writes one `reword` command to `.factory/commands/<id>/`, prints the driver pid and exits 0. The driver applies the normal reword rules, including the same repair rounds, at the next phase boundary between phase steps. It does not interrupt an in-flight task, gate or agent turn. The prompt and `--finding` numbers travel with the queued command.

If another change holds the active lock, or if the run has the mode off, the existing refusal applies. While the driver is alive, the factory still refuses `reapprove`.
- `--finding <n,...>` applies only the listed findings (1-based, as shown at the pause). The others stay recorded, so the change stays paused and a second `reword` can apply them.
- `--prompt <text>` adds an instruction for the architect.
- `--dry-run` runs the architect, shows the diff, then restores the spec and keeps the findings.

## reapprove

```
loomwright reapprove <change-id> [--dry-run] [--resume] [--allow-plan-change] [--verbose|--quiet]
```

Validates the current spec, commits any edit in `openspec/changes/<id>/` on `change/<id>` (same `docs(spec): reword <id>` subject) and records a new approval. The approval has the new spec commit and hash, the same approver, and the old hash kept in `history`. The run keeps its tasks and their progress, unlike `approve`, which reloads the task DAG.

The approved task plan (ids, repos, deps, touches) must not change unless you pass `--allow-plan-change`; otherwise start a new change for a new plan.

The command shows the diff it is accepting. Use it after you edit the spec by hand; use `reword` to let the architect apply review findings.

`--dry-run` validates and shows the diff without committing or re-stamping.
- `--resume` continues the change in the same command, in the same process and driver lock, right after re-approving (exit 6 when it pauses, like `resume`). You cannot combine `--resume` with `--dry-run`. A separate `resume` straight after `reapprove` or `retry` also works: if a runtime's shutdown fails, the exited command no longer holds the driver lock.
- `--allow-plan-change` replaces the unmerged tasks with those in the edited `tasks.md` and branches the repos the new plan adds. Merged tasks must still be in `tasks.md` with the same repo; otherwise `reapprove` refuses and lists the problems. `--dry-run` prints how many tasks the plan would add, replace and remove. Without the flag, the command refuses a changed plan.

## resume

```
loomwright resume <change-id> [--rewords] [--raise-budget <tokens|cost>] [--verbose|--quiet]
```

Continues a paused, aborted, interrupted or queued change from its last consistent state. `--rewords` turns the mode on for that run before driving; a later resume without the flag keeps it. The command re-checks the spec against its approval first. Any edit other than a task checkbox voids the approval (`reapprove` accepts an intended edit). A change paused on spec findings stays paused until `reword` or `reapprove` clears them.

When a change paused for `budget`, plain `resume` recomputes ledger totals and refuses with exit 4 (precondition) when the exceeded change cap is still over, naming the cap and `--raise-budget`; it starts no agent work and changes no phase. If the paused cap is a one-off `run --max-cost` cap, the refusal and pause report name that one-off cap and omit raising `tokens.budgets.change.maxCost`, which the run ignores. `--raise-budget <tokens|cost>` lifts that change-level cap for this run only, records the choice in run state and emits a `budget.raised` event with the limit and previous cap; the configured cap in `factory.config.jsonc` stays untouched. Any value other than `tokens` or `cost` is a usage error (exit 2) naming `tokens` and `cost`. Raising the wrong limit still exits 4 when the exceeded cap is unchanged. Plain `resume` (with or without `--raise-budget`) also refuses with exit 4 while a failed task's spend is still over `tokens.budgets.task`, naming the task cap, the config key and the retry command without changing the phase or pause report; raise the cap above the task's cumulative spend in `factory.config.jsonc`, then retry the failed task and resume: `loomwright retry <id> --task <n>`, then `loomwright resume <id>`. A budget pause report is written to `.factory/reports/<id>-paused.md` with the cap, spend by role and task, and the exact recovery steps: `loomwright resume <id> --raise-budget <tokens|cost>` for a change cap, or the task cap raise, `loomwright retry <id> --task <n>` and `loomwright resume <id>` for a task cap. The final `.factory/reports/<id>.md` stays reserved for `done`.

Before it drives, `resume` compares the config's `gates` section with the change's gate snapshot. On a difference, it prints ``⚠ gate settings differ from the snapshot; run `loomwright gates refresh <id>` to use them``. It never changes the snapshot itself.

A run that paused on a failed artifact step (`artifact <name> failed: …`) or on a commit timeout retries that step first. A run that reaches `done` ends with `next: loomwright land <id>`. A change that is already done prints the same hint: `land` deletes the run state, so a `done` state means the change has not been landed yet.

When `resume` picks up a run, it normalizes to `unanswered` a stale `pending` clarification that a process left when it stopped without settling it, and it rewrites both clarification files. `resume` then asks the question again; only `answered` and `skipped` records filter a question out.

After Ctrl-C during a clarify wait, answer the question in `loomwright tui (Q)` and run `resume`. `resume` uses the recorded answer and does not ask the question again.

## graph

```
loomwright graph [--full] [--json]
```

Builds or incrementally updates the one workspace graph (`graphify-out/`, gitignored) over the AI repo and every submodule. `--full` rebuilds it from scratch. The pipeline updates the graph after every task merge (serialised and coalesced), so you rarely need to run it by hand. Graphify always runs with `GRAPHIFY_NO_AUTO_REFRESH=1 GRAPHIFY_BACKEND=none`.

## bench

```
loomwright bench ponytail [--runs N] [--case ID[,ID]] [--levels lite,full,ultra] [--yes] [--json]
```

Runs each bench case (`slugify`, a new function; `paginate-fix`, a fix in existing code) N times (default 3) with and without the Ponytail add-on, on your configured models. `--levels` compares several Ponytail levels against "without"; `--case` picks cases.

It compares tokens, lines changed, first-attempt gate pass rate, retries, scenario test coverage and review findings as medians with min–max. Tokens count every run; the other metrics count only runs that finished, and the table shows how many did.

Results go to `docs/bench/ponytail-<date>.md` and `.json`, saved after every run (`"complete": false` until the end).

The command makes real model calls, so it prints an estimate first and asks for confirmation. `--yes` skips the question.

```
loomwright bench run [--suite <name>] [--task <id>[,<id>]] [--repeat <1-20>] [--max-cost <usd>] [--dir <path>] [--yes] [--json]
```

Runs the golden tasks of a suite (default `golden`, ten fixed changes) one by one. Each task runs in a throwaway workspace with the models pinned in `bench.config.jsonc`; the command does not read your `factory.config.jsonc`. The bench directory defaults to `packages/core/test/bench` in a Loomwright checkout, so outside one `--dir` is required.

`--task` picks tasks of the suite. `--repeat` runs each task that many times (default 1; use 3 to compare).

Before it prints the estimate, it checks the tools the tasks need (`bun`, `go`, `helm`, …), so a missing tool never costs a confirmation. It then asks for confirmation unless you pass `--yes`.

`--max-cost` refuses to start when the estimate is above the cap or a pinned model has no price. It also interrupts a running turn when spend reaches the cap during a run and stops starting further runs. Stopping at the cap keeps exit code 1 and sets `"stoppedReason": "cost-cap"`.

The command writes results to `docs/bench/<utc-date>-<suite>[-n].json` and `.md` and rewrites them after every run (`"complete": false` and `"stoppedReason": "cost-cap"` when stopped at the cap, `"interrupted"` after Ctrl-C). `--suite ponytail` is not accepted here; use `bench ponytail`.

Exit codes: 0 done (failed tasks included), 1 stopped at the cost cap, 2 usage (unknown suite or task, `--repeat` out of range, `--suite ponytail`), 3 invalid bench config, 4 precondition (no bench directory, missing tool, no confirmation, estimate over the cap, or an unpriced model with a cap).

```
loomwright bench compare <runA> <runB> [--json]
```

Compares two results, each a file path or a stem in `docs/bench/` (`2026-12-11-golden`). It prints a table per task and an aggregate with A, B and the change of every metric. It marks rows past the thresholds as `REGRESSION`, and warns when the models, the repeat count or the suite differ. Exit 0 means no regression, 1 a regression, 2 an unknown run or usage error.

```
loomwright bench list [--dir <path>] [--json]
```

Lists the suites (including `ponytail`), the golden tasks (id, fixture, difficulty, repos) and the results in `docs/bench/` with suite, date and whether they completed. Exit 4 when there is no bench directory.

How to add a task, the payload `.txt` convention, how to read `compare` and what the cost cap does: `docs/bench/README.md`. ADR 0060 records why.

## Multi-repo operator guide

This guide covers the workflow around a change in a submodule workspace and the config keys that make several repos work together. ADR 0057 records why the factory builds each piece this way.

### Which file holds the task plan

Before `approve`, `openspec/changes/<id>/tasks.md` is the task plan. Edit it freely, then run `approve`. After `approve`, the plan lives in the run state (`.factory/runs/<id>.json`). Editing `tasks.md` no longer changes the running tasks, and `resume` voids the approval for an edit other than a checkbox. To change the plan after approval:
- `loomwright retry <id> --task <n> --add-touch "src/new/**"` widens one task's `touches`;
- `loomwright reapprove <id> --allow-plan-change` re-plans the unmerged tasks from an edited `tasks.md`, keeps the merged tasks and branches repos the new plan adds. Add `--resume` to continue in the same command.

### Answering a blocked task

A task that ends `blocked: <reason>` waits for a decision only you can make. Answer it and requeue it in one step:

```
loomwright retry <id> --task <n> --answer "Use the existing /v2 route; do not add a new one."
loomwright retry <id> --task <n> --answer-file answer.md
loomwright resume <id>
```

`retry <id> --task <n> --answer` stores the text on the task, resets its retry budget and shows the answer to the next attempt. Use `--answer-file` for an answer with quotes or several lines. `loomwright status <id> --task <n>` shows the answers a task has. `loomwright events <id> --task <n>` shows its events.

### Operator commits on a change branch

In a submodule workspace, each repo has its own `change/<id>` branch inside `repos/<repo>`. To add a commit of your own (a fix the agents could not make, a lockfile), check `change/<id>` out in `repos/<repo>`, commit there and leave the checkout on that branch:

```
git -C repos/backend switch change/add-search
git -C repos/backend commit -am "fix: regenerate the lockfile"
loomwright retry add-search --task 2.1     # or resume
```

When the next attempt of a kept task worktree starts, it rebases onto the new head (uncommitted work travels along as a `git stash -u`).

If the factory cannot replay the stale work, it saves that work to `.factory/runs/<id>/stale/<task>-<attempt>.patch`. It resets the worktree to the head and emits a `task.rebased` event that says so.

The AI repo then shows the submodule pointer as modified. Do not commit it by hand: `loomwright land <id> --yes` commits the matching pointer bump on the AI repo's `change/<id>` and merges. Without `--yes` it asks; without a terminal it refuses.

### Cross-repo artifacts

When a consumer repo vendors a build output of a provider (a packed library, a generated client), declare it instead of asking agents to copy files. The factory builds in a temporary worktree of the provider's `change/<id>` head and copies the output into each consumer's `change/<id>` branch. It runs these steps itself, never inside an agent session.

```jsonc
{
  "crossRepoArtifacts": [
    {
      "name": "engine-tgz",
      "provider": "engine",
      "build": "bun pm pack",
      "output": "*.tgz",
      "when": { "changed": ["src/**", "package.json"] },
      "consumers": [{ "repo": "server", "to": "vendor/", "after": "bun install" }]
    }
  ]
}
```

- `output` is one glob relative to the provider. `to` is a directory in the consumer. `after` runs in the consumer after the copy. `when.changed` limits the step to provider commits that touch those globs (default `["**"]`).
- **Lockfile integrity is the job of the `after` command.** Copying a tarball does not refresh `bun.lock` or `package-lock.json`; `bun install` (or the equivalent) does. The commit that lands in the consumer then includes the new lockfile.
- The step runs inside the provider task's merge, before that task counts as merged, so a dependent consumer task cannot start on stale files. It runs again whenever the provider's head moves, keyed on the recorded provider head; identical output makes no commit. If a re-sync does commit, it clears the gate results of the consumer's unmerged tasks and its last full-suite result.
- If `build` or `after` fails, the run pauses (exit 6) with ``artifact <name> failed: `<command>` exited with <code>``. The failure spends no retry budget; fix the cause and run `resume`.
- Before the full suite, the factory re-runs every step against the current provider heads. If a consumer's vendored files drifted, it gets a re-sync commit, an `artifact.drift` event and `⚠ artifact <name> drifted in <repo>`. Its suite runs on the synced content.

### Contracts: pin and direction

`contracts[].pin` tells the factory that a consumer holds a pinned copy of the contract and reads only part of the code from it. By default, every consumer task must depend on the provider tasks that change a contract. A pin narrows that rule, for that consumer only, to tasks that touch the pin:

```jsonc
{
  "contracts": [
    {
      "kind": "openapi",
      "provider": "api",
      "path": "openapi.yaml",
      "consumers": ["client"],
      "pin": { "client": { "to": "contracts/openapi.yaml", "reads": ["src/api/**"] } }
    }
  ]
}
```

A `client` task whose `touches` overlap `contracts/openapi.yaml` or `src/api/**` still has to come after the `api` tasks that change `openapi.yaml`. A `client` task that touches neither is free to run in parallel. A consumer without a pin keeps the strict rule. A pin also acts as an artifact step with no build: the artifact step copies the contract file to `to` in the consumer on provider merges. `pin` keys must be listed in `consumers`.

`contracts[].direction` is only for `json-schema` contracts. It says how consumers use the schema, which decides which changes are breaking:

```jsonc
{
  "kind": "json-schema",
  "provider": "api",
  "path": "schemas/event.json",
  "consumers": ["worker"],
  "direction": "output"
}
```

`"input"` (the default) means consumers write data that the schema must accept, so tightening the schema breaks them. `"output"` means consumers read data that the schema describes, so widening the schema (a new enum value, a new possible type) breaks them. A breaking-change message names the direction it was judged in and points at `direction` and `allowBreaking`.

### Gates for one repo or one phase

`gates.extra[].repos` limits an extra gate to the listed repos, in task and full mode. `phases` limits when the gate runs. An e2e gate that is too slow for every task and only makes sense in `client`:

```jsonc
{
  "gates": {
    "extra": [
      // written as: { name: "e2e", command: "bun run test:e2e", phases: ["full"], repos: ["client"] }
      { "name": "e2e", "command": "bun run test:e2e", "phases": ["full"], "repos": ["client"] }
    ]
  }
}
```

`phases: ["full"]` keeps the gate out of the per-task gates and runs it with the full suite only. `loomwright gates refresh <id>` makes a running change pick up a gate edit.

### Commit subjects

`commits.subjectMaxLength` is an integer from 20 to 200, default `72`:

```jsonc
{ "commits": { "subjectMaxLength": 72 } }
```

Task, quick and review-fix commits share one subject pipeline. The factory strips a known Conventional Commit prefix (`<type>:` or `<type>(<scope>):`). An explicit type wins and a configured scope wins. An area or package prefix (`<area>: <text>`) becomes the scope when no scope is configured.

The factory caps the assembled subject, including type, emoji and scope, at `commits.subjectMaxLength` on a word boundary by default (a single long token is cut hard, with no ellipsis). When the subject is cut, the full title is placed in the commit body before trailers.

Review-fix commits with a stored finding use `fix(<path>): <first clause>`, where `<path>` is the finding's file path and `<first clause>` is the first sentence of the problem. The full finding (severity, what, problem, fix, impact, location) goes in the commit body. If the finding has no file, the commit omits the scope; a configured scope still wins. Fix follow-ups without a finding fall back to the title-based `fix` subject.

Existing configs without the key keep working. The key is optional with default `72`, with no schema-version bump or migration.

### Commit signing

`commits.sign` is `"inherit"` (default) or `false`:

```jsonc
{ "commits": { "sign": false } }
```

`"inherit"` keeps the git config's signing. `false` makes every factory git command run with `commit.gpgsign=false` and `tag.gpgsign=false`. Commits, merges and rebases are then unsigned, and a locked signer cannot stall them.

A factory commit, merge or rebase that times out (default 120 seconds) is not a task failure. The task goes back to pending with its gate results kept and its retry budget untouched, and the run pauses (exit 6) with `commit signing timed out in <repo> (commit.gpgsign=…, gpg.format=…)`. Unlock the signer, or set `sign` to `false`, then run `resume`.

`doctor` makes a test signed commit to catch this early.

### OpenSpec warnings that must not block

`openspec.nonBlockingWarnings` lists substrings (case-insensitive) of OpenSpec validation warnings that must not stop `approve`, `reapprove`, `reword` or the design check:

```jsonc
{ "openspec": { "nonBlockingWarnings": ["very long"] } }
```

A matching warning prints as `⚠ openspec warning (non-blocking): …`. Errors and other warnings still block. The factory tells the architect to keep each requirement under 500 characters, which avoids the common one. The factory records the installed OpenSpec version in the lock and the run. `doctor` and `reapprove` warn when it changes.

### Requests with backticks or quotes

A request on the command line goes through the shell. The shell runs backticks and expands `$`. Put the request in a file and use `--request-file`:

```
loomwright run --request-file request.md
```

The request is the file's text, trimmed. Use the file for any request that contains backticks, quotes or code.
