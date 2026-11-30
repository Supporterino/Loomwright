# rewords-mode Specification

## Purpose

TBD - created by archiving change add-rewords-mode. Update Purpose after archive.

## Requirements

### Requirement: The rewords mode is opt-in and persisted per run

The workspace SHALL expose a boolean setting `workflow.rewords` whose default is `false`.
A run SHALL carry its own boolean `rewords` field, defaulting to `false` so existing run
files keep parsing. `loomwright run` SHALL initialise the field from the setting, and the
`--rewords` flag SHALL force it on for that run. `loomwright resume --rewords` SHALL set the
field before driving. The setting MUST NOT enable the mode for an existing run that already
has `rewords: false`.

#### Scenario: the mode is off by default

- **WHEN** a workspace has no `workflow.rewords` key and `loomwright run "add health"` runs
- **THEN** the new run's state contains `rewords: false`
- **AND** `loomwright reword <id>` behaves exactly as before

#### Scenario: a workspace setting enables new runs

- **WHEN** `factory.config.jsonc` sets `workflow.rewords: true` and a new change is started
- **THEN** the new run's state contains `rewords: true`
- **AND** runs created before the setting changed keep their recorded value

#### Scenario: the per-invocation flag wins

- **WHEN** the setting is `false` and `loomwright run "add health" --rewords` runs
- **THEN** the new run's state contains `rewords: true`

#### Scenario: resume can turn the mode on

- **WHEN** an idle run has `rewords: false` and `loomwright resume <id> --rewords` runs
- **THEN** the run state is updated to `rewords: true` before the change is driven
- **AND** a later resume without the flag keeps it on

### Requirement: A reword requested while the run is driven is queued

With `rewords: true`, `loomwright reword <id>` SHALL accept a request while that run's own driver
is alive. It MUST NOT start an architect session or write the spec; it SHALL write one `reword`
inbox command with the optional prompt and 1-based finding numbers, report that it is queued, and
exit `0`. Another change holding the active lock, or `rewords: false`, SHALL keep the existing
refusal.

#### Scenario: a live driver accepts a queued reword

- **WHEN** a run with `rewords: true` is implementing under pid 4242 and
  `loomwright reword <id> --prompt "tighten the impact wording"` runs
- **THEN** exactly one `reword` command file names the run, the prompt and no findings
- **AND** the command prints that the reword is queued for pid 4242 and exits `0`
- **AND** no architect session starts in the calling process and the spec is unchanged

#### Scenario: finding selection is carried with the queued request

- **WHEN** the run has three recorded findings and the caller passes `--finding 1,3`
- **THEN** the queued command carries the finding numbers `1,3`

#### Scenario: another change still blocks the reword

- **WHEN** a different change holds the active lock and its driver is alive
- **THEN** `loomwright reword <id>` is refused with the existing active-change message
- **AND** no command file is written

#### Scenario: without the mode the live driver still blocks

- **WHEN** a run has `rewords: false` and its driver is alive
- **THEN** `loomwright reword <id>` is refused with the "stop it first" message
- **AND** no command file is written

### Requirement: The live driver applies queued rewords at a safe point

The driver SHALL consume `reword` commands between phase steps, where it consumes pause and
answer commands, and MUST NOT interrupt an in-flight task, gate or agent turn. It SHALL apply the
existing reword rules, remove the file after the effect is persisted, and on failure report the
reason, remove the file and keep the run usable.

#### Scenario: a queued reword is applied between phases

- **WHEN** a reword command is waiting while the driver finishes `implementing`
- **THEN** after that phase step ends the driver applies the reword, commits the spec and
  re-stamps the approval before the next phase step
- **AND** the command file is removed and the run continues or pauses as its phase dictates

#### Scenario: a failed queued reword is reported once

- **WHEN** the queued reword would change a task id, dep or `touches` glob
- **THEN** the driver reports that a reword may only change wording, removes the command file
- **AND** the run state and approval are left as they were

### Requirement: The mode never widens what a reword may edit

Enabling `rewords` SHALL change only when a reword is accepted. It MUST NOT let a reword
change task ids, repos, deps or `touches`, edit outside the change folder, bypass approval,
or run concurrently with an in-flight task. The `reapprove` command SHALL keep requiring an
idle driver.

#### Scenario: the task plan stays immutable in the mode

- **WHEN** a queued reword rewrites a task title and also changes a `touches` glob
- **THEN** the reword is rejected and the spec is rolled back
- **AND** the approved task plan is unchanged

#### Scenario: reapprove is not covered by the mode

- **WHEN** a run with `rewords: true` has a live driver and `loomwright reapprove <id>` runs
- **THEN** it is refused with the existing "stop it first" message
