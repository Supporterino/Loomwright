# Change: add a rewords mode for re-wording a change while it runs

## Why

`loomwright reword` already applies review findings to an approved spec, but only while the
change is idle: the command refuses when its own driver is alive, and the TUI shows `w` inert
with the driver's pid. A reviewer who spots a wording problem during implementation must stop
the run, reword, and resume, even though re-wording only touches the spec and never the task
plan. The requester wants an explicit mode that permits rewords during a run.

## What Changes

- Add an opt-in workspace setting `workflow.rewords` (default `false`) and a per-run
  `rewords` flag stored in the run state, so the CLI and the TUI read one value.
- Add `--rewords` to `loomwright run` and `loomwright resume`, listed in help and shell
  completion.
- With the mode on, `loomwright reword <id>` issued while that run's own driver is alive
  queues a `reword` command in the run's command inbox instead of running a second architect
  session against the same branch.
- The live driver applies a queued reword at its next safe point (between phase steps), with
  the existing wording-only, validate, commit and re-stamp behaviour.
- Add a run-view toggle (`M`) in the TUI that flips the selected run's mode and persists it;
  the TUI's `w` availability uses the mode, and replay keeps refusing every write key.
- Document the setting, flag, toggle and the safe-point semantics; add an ADR and a changeset.

## Capabilities

### New Capabilities

- `rewords-mode`: the opt-in setting, the per-run persistence, queued rewords and the
  driver's safe-point application.

### Modified Capabilities

- `cli-arguments`: `run` and `resume` advertise and accept `--rewords`.
- `factory-tui`: `w` availability honours the rewords mode; a new `M` toggle manages it.

## Impact

- Repo: `loomwright` (`.`) only; no other code repos.
- Config: new defaulted `workflow.rewords` key; `CONFIG_SCHEMA_VERSION` stays `4` because a
  defaulted key needs no migration.
- Run state: new defaulted `rewords` field in `.factory/runs/<id>.json`; existing run files
  keep parsing and read as `false`.
- Protocol: one new `reword` literal in the closed `Command` union (with optional prompt and
  1-based finding numbers).
- CLI: `run --rewords`, `resume --rewords`, and queued-mode output from `reword`.
- TUI: run-view `M` toggle, footer hint, help line, and `w` availability change.
- Contracts: none configured, so no contract change.
