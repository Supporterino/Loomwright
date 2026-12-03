# Design: rewords mode

## Context

`reword` is an approved-state recovery command: it runs one architect session over
`openspec/changes/<id>/`, refuses to change the task DAG, validates, commits and re-stamps the
approval. Today it also refuses while the run's own driver is alive (`claimActive` returns
`running`) and while another change holds the active lock (`busy`). The TUI mirrors that rule in
`view-model.ts::rewordAvailability`.

The request is a flag plus a TUI toggle for "a new mode which allows rewords during the run of a
change". The intake questions about the meaning of "rewords", the toggle location and the default
were not answered. This design takes the narrowest reading that still delivers a usable mode:
"rewords" means the existing re-word-the-approved-spec workflow, the mode is opt-in, and it changes
only *when* a reword is accepted — never what a reword may edit.

## Decisions

### Decision: mode state lives on the run, seeded from config

`workflow.rewords: boolean` (default `false`) is a workspace default; `RunState.rewords: boolean`
(default `false`) is the value the CLI and TUI read. `run` copies the setting; `run --rewords` and
`resume --rewords` force it on for that run; the TUI toggles the run field. One value avoids the
CLI and TUI disagreeing, which the existing `w` comment warns about.

Rejected: config-only (the TUI cannot write config today, and a per-run toggle would need a new
config-write command); run-state-only (no workspace default and no way to opt in at `run` without
another flag).

`CONFIG_SCHEMA_VERSION` stays `4`: a defaulted key is readable by older and newer code alike and
needs no migration. Existing run files read `rewords: false` through the zod default.

### Decision: while driven, reword is queued through the existing command inbox

A live driver owns the change branch and its worktrees, so a second process must not run an
architect session concurrently. With the mode on, `reword` writes a `reword` command to
`.factory/commands/<id>/` (the same inbox as `pause` and `answer`) and exits `0` with a queued
notice. The driver consumes it in `drive.ts::consumeCommands`, which runs between phase steps, so
an in-flight task, gate or agent turn is never interrupted.

Rejected: running the architect inline from the second process (branch and worktree races);
removing the ownership check only (same race); a separate daemon or socket (new machinery for one
command).

A consumed reword calls the existing `reword()` path. Because `consumeCommands` runs between phase
steps, a request sent during `implementing` is applied when that phase ends or pauses; this is the
deliberate "safe point" semantics. The command file is removed after success; on a precondition or
validation failure the driver reports the reason, removes the file and keeps the run usable.
Leaving a failed file would re-deliver it at every step.

### Decision: TUI toggle is a run-view key, not a settings screen

`M` flips the selected run's `rewords` field through a new `Factory.setRewords(changeId, enabled)`
write (a state write like `abort`/`retry`, not pipeline work). The footer and help show
`M rewords on|off`; replay refuses `M`. No settings screen exists today and adding one is a larger,
unrelated surface.

Rejected: toggling from the new-run dialog only (does not cover a change already running, which is
the request); a separate settings panel.

`w` availability becomes: phase accepted AND (no live driver OR `rewords: true`), except that
another change holding the active lock stays inert in every mode. The launcher argv is unchanged —
the run state carries the mode, so the child reads it.

### Decision: `--rewords` is a per-command flag

`run` and `resume` accept `--rewords`. It is not a global flag: the global parser (`main.ts`) only
holds `-C`/`-V`/`-h`, and completion is derived from each command's options. There is no
`--no-rewords`; the mode is opt-in and the TUI toggle turns it off per run.

Rejected: a global `--rewords` before the command (unusual for a workflow setting and awkward with
completion); a new `rewords on|off` command (more surface than the requested flag).

## Contract changes

- `packages/protocol/src/command.ts`: add
  `{ command: "reword", runId, prompt?: string, finding?: number[] }` to the closed union. No
  `PROTOCOL_VERSION` change: additive command literal, and older readers reject unknown names
  rather than misreading them.
- No external contracts are configured (`factory.config.jsonc` has none).

## Risks

- **Interpretation risk.** "Rewords" could mean rewards/reinforcement or re-wording a running
  request. This change assumes the existing reword workflow; if the requester meant a different
  feature the spec will not match. Recorded as an open question.
- **Latency.** A reword sent during `implementing` may wait until the phase ends or pauses. That is
  safe but not instant; the spec states it rather than promising preemption.
- **Key choice.** `M` is free on the run screen today but is a new binding; users must learn it.
  Help, footer and the ADR record it.
- **Existing runs.** They read `rewords: false`; a user must enable the mode explicitly (TUI `M` or
  `resume --rewords`). This is intentional but may surprise.
- **TUI frame fixtures.** Adding the footer hint changes frames for open runs; frame fixtures must
  be regenerated with the task, not hand-edited ad hoc.
- The mode does not extend to `reapprove`, which keeps requiring an idle driver.

## Assumptions recorded for review

- The mode is opt-in and off by default.
- The toggle is per run in the run view, not a workspace settings screen.
- A queued reword applies at the next phase boundary; the run is not preempted mid-task.
