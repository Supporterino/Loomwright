# operator-cli Specification

## Purpose
TBD - created by archiving change fix-multi-repo-operator-quirks. Update Purpose after archive.

## Requirements

### Requirement: CLI output is complete when piped
The CLI executable SHALL write all of its stdout and stderr output before the process exits, including when either stream is a pipe.

#### Scenario: Large events output through a pipe
- **WHEN** a change's event log has 5,000 lines and `loomwright events <id>` runs with stdout piped to another process
- **THEN** the reader receives exactly 5,000 lines, the same as the JSONL file

#### Scenario: Error details through a pipe
- **WHEN** a command fails with a `PreconditionError` carrying three details and stderr is a pipe
- **THEN** the reader receives the `error:` line followed by all three detail lines

### Requirement: Events filtered by task
`loomwright events <id> --task <n>` SHALL print only the stored lines whose event data names task `<n>`: `data.task.id`, `data.task` when it is a string, or `data.tasks` containing it. It MUST work with `--from` and `--follow`.

#### Scenario: Filter one task's events
- **WHEN** the event log holds `task.started`, `gate.report` and `task.failed` events for `test-server` and events for other tasks
- **THEN** `events <id> --task test-server` prints exactly the `test-server` lines, unchanged and in order

#### Scenario: Task with no events
- **WHEN** `--task 9.9` names a task with no events
- **THEN** the command prints nothing and exits with code 0

### Requirement: Discard a change
`loomwright discard <id>` SHALL remove an unapproved change: its OpenSpec change folder, local `change/<id>` branches in every repo, worktrees, drafts, context packs, run state, and its queue and active entries. Before removing anything, it MUST archive the run state, events, context packs and change folder under `.factory/discarded/<id>-<timestamp>/`. An approved change MUST need `--force`.

#### Scenario: Discard an unapproved change
- **WHEN** change `h1` is awaiting approval and the operator runs `loomwright discard h1`
- **THEN** `openspec/changes/h1`, `.factory/runs/h1.json`, `.factory/context/h1` and every local `change/h1` branch are gone, `.factory/discarded/h1-<timestamp>/` holds copies of them, and `loomwright status` no longer lists `h1`

#### Scenario: Approved change without force
- **WHEN** change `h1` is approved and the operator runs `loomwright discard h1`
- **THEN** the command exits with code 4, mentions `--force`, and removes nothing

#### Scenario: Change being driven
- **WHEN** a live driver process holds `h1`
- **THEN** `discard h1 --force` exits with code 4 and removes nothing

### Requirement: Land commits matching pointer bumps
When `land` finds the AI repo dirty only in submodule gitlinks, and each dirty gitlink equals the head of that submodule's `change/<id>` branch, `land` SHALL offer to commit them as `chore(submodules): point to change/<id> heads` with a `Change-Id` trailer. It MUST commit without asking under `--yes` and refuse without a TTY or `--yes`.

#### Scenario: Operator fix left the pointer dirty
- **WHEN** `repos/server` is checked out at `change/h1`'s head, which is not committed in the AI repo, and the operator runs `loomwright land h1 --yes`
- **THEN** a pointer commit is made on the AI change branch first, and the land completes

#### Scenario: Pointer differs from the change branch
- **WHEN** the dirty gitlink of `repos/server` names a commit that is not `change/h1`'s head
- **THEN** `land` exits with code 4, names `repos/server`, and makes no commit

#### Scenario: No TTY and no --yes
- **WHEN** gitlinks match but stdin is not a TTY and `--yes` is absent
- **THEN** `land` exits with code 4, and the message suggests `--yes`

### Requirement: Run request from a file
`loomwright run` SHALL accept `--request-file <path>`, which reads the request text from the file. It MUST NOT be combined with a positional request.

#### Scenario: Request with backticks
- **WHEN** `request.md` contains `` Use `bun add` here `` and the operator runs `loomwright run --request-file request.md`
- **THEN** the run's `request` equals the file's trimmed content, backticks included

#### Scenario: Both request forms
- **WHEN** the operator passes a positional request and `--request-file`
- **THEN** the command exits with code 2

### Requirement: Budget flags and exit codes
`run`, `quick` and `bench run` SHALL accept `--max-cost <usd>`, and `resume` SHALL accept
`--raise-budget <tokens|cost>`. Invalid values SHALL exit 2; a resume refused because a cap is
still exceeded SHALL exit 4; a budget pause SHALL exit 6; bench run stopping at its cap SHALL
exit 1. Command help and `docs/cli.md` SHALL list these flags and the exit-code meanings.

#### Scenario: Invalid budget flags exit 2
- **WHEN** `loomwright resume h1 --raise-budget budget`, `loomwright run "x" --max-cost 0` or `loomwright quick "x" --max-cost abc` runs
- **THEN** each command exits `2` and names the offending flag

#### Scenario: Resume refusal exits 4
- **WHEN** `loomwright resume h1` is refused because the configured change cap is still exceeded
- **THEN** the command exits `4` with a message naming the cap and `--raise-budget`

#### Scenario: Budget pause exits 6
- **WHEN** a change pauses because a task or change budget cap was exceeded
- **THEN** `run`, `approve` or `resume` driving it exits `6`

### Requirement: Land refuses while forge pull requests are open

When `forge.enabled` is true and `.factory/forge/<id>.json` has any PR whose state is not `merged`, `loomwright land <id>` SHALL refuse with exit 4, name the unpublished PRs and suggest `loomwright forge sync <id>` or `--local`. `--local` SHALL bypass that check. A change with no forge state, or whose PRs are all merged, SHALL land as before. The check MUST use stored state only, with no network call and no git fetch.

#### Scenario: An open pull request refuses land
- **WHEN** `h1` was published with `forge` PR #12 open and `loomwright land h1` runs
- **THEN** the command exits 4, names `#12` and `server`, suggests `forge sync` and `--local`, and nothing is merged or deleted

#### Scenario: --local merges anyway
- **WHEN** `loomwright land h1 --local` runs while PR #12 is open
- **THEN** the change is merged and cleaned up exactly as in the local-only flow

#### Scenario: Merged pull requests do not block
- **WHEN** every stored PR for `h1` is `merged` and `loomwright land h1` runs
- **THEN** the change lands without `--local`

#### Scenario: Forge enabled but never published
- **WHEN** `forge.enabled` is true and `.factory/forge/h1.json` does not exist and `loomwright land h1` runs
- **THEN** the change lands as before

#### Scenario: A dry run reports the refusal too
- **WHEN** `loomwright land h1 --dry-run` runs with an open PR
- **THEN** the command exits 4 and names `--local` without printing a plan

#### Scenario: Land help documents the flag
- **WHEN** `loomwright land --help` and `docs/cli.md` are read
- **THEN** both document `--local` and the open-PR refusal
