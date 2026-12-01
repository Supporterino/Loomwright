# reword-repair Specification

## Purpose

TBD - created by archiving change feed-reword-validator-feedback. Update Purpose after archive.

## Requirements

### Requirement: Reword validation issues are fed back in the same session

After a successful reword turn, the factory SHALL validate the change with `checkDesign`, the check the commit uses. When issues remain, it MUST send one follow-up prompt containing every issue verbatim to the same architect session, without committing, re-stamping the approval, clearing findings or rolling back between rounds. Earlier edits SHALL stay on disk. The feedback MUST be prompt text only: the architect gains no shell and `reword` gains no option.

#### Scenario: a deleted scenario is restored from validator feedback

- **WHEN** an approved change's delta has a `MODIFIED` requirement whose current spec has the scenario `Healthy service`, and the architect's first turn removes that scenario
- **THEN** OpenSpec rejects the change with an `omits scenario(s)` issue
- **AND** the second architect turn in the same session receives a prompt containing that issue and the scenario name
- **AND** that turn restores the scenario under the same requirement name
- **AND** the reword then validates, commits and re-stamps the approval

#### Scenario: a valid first turn gets no follow-up

- **WHEN** the architect's first reword turn leaves a change that passes `checkDesign`
- **THEN** no repair prompt is sent
- **AND** the session has exactly one architect turn
- **AND** the reword commits and re-stamps the approval as today

#### Scenario: a non-scenario issue is fed back too

- **WHEN** `checkDesign` reports an issue that is not an `omits scenario(s)` failure (for example a missing proposal section or a tasks.md problem)
- **THEN** the next repair prompt contains that issue verbatim
- **AND** the scenario-retention guidance is not added

### Requirement: Repair rounds are bounded by the retry budget

The loop SHALL stop when the change validates or after `gates.maxRetries` follow-up rounds (default 3, maximum 10). An exhausted budget SHALL restore the change folder byte-for-byte, keep the findings, and throw the existing `does not validate` error listing the remaining issues.

#### Scenario: the round cap rolls back byte-for-byte

- **WHEN** the architect's first turn and each of `gates.maxRetries` follow-up turns leave the change invalid
- **THEN** the architect receives exactly `gates.maxRetries` repair prompts
- **AND** the change folder matches its pre-reword bytes
- **AND** the approval hash is unchanged and the findings are still recorded
- **AND** the command fails with the existing `does not validate` error naming the remaining issues

### Requirement: A blocked or failed attempt ends the repair loop

A blocked or failed architect handoff, or a failed turn, SHALL end the loop and keep the existing error and rollback behaviour. No repair prompt SHALL be sent after it.

#### Scenario: a blocked handoff ends the loop

- **WHEN** the architect's first turn reports `status: "blocked"` and edits the spec
- **THEN** no repair prompt is sent
- **AND** the change folder is restored and the existing `could not reword` error names the blocked reason

#### Scenario: a failed handoff ends the loop

- **WHEN** the architect's first turn reports `status: "failed"` and edits the spec
- **THEN** no repair prompt is sent
- **AND** the change folder is restored and the existing `could not reword` error reports `the architect reported failed`
- **AND** nothing is committed, the approval hash is unchanged and the findings are kept

### Requirement: Scenario-omission feedback says the scenarios must be retained

When any fed-back issue contains the OpenSpec phrase `omits scenario(s)`, the repair prompt SHALL add a fixed block. It MUST state that the requirement and scenario(s) named by the validator still exist and must be retained in the `MODIFIED` block, and that deleting or renaming them is not a fix. A wording change MUST keep the scenario heading and edit its body; new scenarios may be added alongside. Without that phrase the block MUST NOT be sent.

#### Scenario: the omission block names the scenario to keep

- **WHEN** the issues contain `MODIFIED "Health endpoint" omits scenario(s) the current spec still has: "Healthy service"`
- **THEN** the repair prompt contains `Health endpoint`, `Healthy service` and an instruction that the scenario must be retained
- **AND** it says deleting or renaming the scenario is not a fix
- **AND** it says a wording change keeps the heading and edits the body

#### Scenario: other issues get no scenario block

- **WHEN** the issues are only `proposal.md lacks a "## Why" section`
- **THEN** the repair prompt lists that issue
- **AND** it contains no scenario-retention instruction

### Requirement: Repair rounds do not weaken the reword contract

After the loop the existing checks SHALL still run: the scope audit rejects edits outside `openspec/changes/<id>/`, the task-DAG signature is compared with the approved plan, and final validation gates the commit. A DAG change SHALL roll back and throw the existing `changed the approved task DAG` error even if validation was repaired.

#### Scenario: a repaired attempt still cannot change the task DAG

- **WHEN** the architect's repair round fixes the validation issue and also edits a task's `touches` glob
- **THEN** the validation passes but the DAG check fails
- **AND** the change folder is restored and the command reports `changed the approved task DAG`
- **AND** the approval and findings are unchanged

### Requirement: Dry run and queued rewords use the same repair rounds

`--dry-run` SHALL run the same repair rounds, then show the diff, restore the change folder, commit nothing and keep the findings. A queued reword applied by a live driver SHALL use the same loop because it calls the same code path; no separate flag or state is added.

#### Scenario: dry run repairs and then restores

- **WHEN** `loomwright reword <id> --dry-run` starts from a scenario-omission failure and the repair round restores the scenario
- **THEN** the diff shown includes the restored scenario
- **AND** the change folder is restored to its pre-reword bytes
- **AND** no commit is made, the approval hash is unchanged and the findings are kept

#### Scenario: a queued reword gets the same rounds

- **WHEN** a `reword` command queued for a live driver hits the same validator failure
- **THEN** the driver applies the same repair rounds before reporting success or failure
- **AND** a failed queued reword still removes the command file and leaves run state and approval as they were
