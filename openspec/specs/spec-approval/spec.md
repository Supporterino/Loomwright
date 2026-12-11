# spec-approval Specification

## Purpose
TBD - created by archiving change fix-multi-repo-operator-quirks. Update Purpose after archive.

## Requirements

### Requirement: Validation issues are always shown
`approve` and `reapprove` SHALL print every validation issue as its own stderr line under the `does not validate` error.

#### Scenario: Reapprove lists the long-requirement warnings
- **WHEN** the stubbed `openspec validate --strict --json` reports two warning-level issues `Requirement text is very long (>500 characters)` and `reapprove <id>` runs
- **THEN** stderr contains `error: <id> does not validate` followed by two lines that each contain `Requirement text is very long`, and the exit code is 4

### Requirement: Non-blocking OpenSpec warnings
The config SHALL accept `openspec.nonBlockingWarnings`, a list of case-insensitive substrings (default empty). A warning-level issue whose message contains one of them MUST NOT block `approve`, `reapprove` or the design check. It MUST be printed as a `⚠ openspec warning (non-blocking)` line. Error-level issues always block.

#### Scenario: Matching warning passes
- **WHEN** `openspec.nonBlockingWarnings` is `["very long"]` and the only issue is the warning `Requirement text is very long (>500 characters)`
- **THEN** `reapprove` succeeds and prints `⚠ openspec warning (non-blocking): …very long…`

#### Scenario: Errors still block
- **WHEN** the same option is set and the validator also reports an error-level issue
- **THEN** `reapprove` exits with code 4 and lists the error

#### Scenario: Default config keeps strict behaviour
- **WHEN** the option is absent and a warning is reported
- **THEN** `approve` exits with code 4 as before

### Requirement: OpenSpec version drift is visible
`init` and `update` SHALL record the installed OpenSpec version as `tools.openspec.installed` in `factory.lock.json`. `approve` MUST record it in the run's `toolVersions.openspec`. `doctor` MUST warn when the installed version differs from the lock. `reapprove` MUST warn when it differs from the run, naming both versions.

#### Scenario: OpenSpec updated mid-run
- **WHEN** a change was approved with OpenSpec `2.2.1`, the stub now reports `2.3.0`, and the operator runs `reapprove <id>`
- **THEN** the output contains `OpenSpec changed from 2.2.1 to 2.3.0 since approval`

#### Scenario: Doctor reports lock drift
- **WHEN** the lock records `installed: "2.2.1"` and the stub reports `2.3.0`
- **THEN** `loomwright doctor` shows a warning check naming both versions and suggesting `loomwright update`

#### Scenario: Old lock without the field
- **WHEN** `factory.lock.json` has no `tools.openspec.installed`
- **THEN** the lock parses, and `doctor` reports no OpenSpec drift warning

### Requirement: Architect knows the requirement length limit
The architect prompt SHALL state that each requirement's text must stay under 500 characters, and that longer requirements should be split.

#### Scenario: Rendered architect prompt
- **WHEN** the agents are rendered
- **THEN** the architect agent file contains `500 characters`

### Requirement: Resume right after reapprove or retry
`loomwright resume <id>` SHALL succeed when started right after `reapprove <id>` or `retry <id> --task <n>` has exited, with no delay. `reapprove --resume` MUST re-approve and then drive the change in the same process.

#### Scenario: Back-to-back reapprove and resume
- **WHEN** a test runs `reapprove <id>` and then, as soon as it returns, `resume <id>` against the scripted runtime
- **THEN** `resume` drives the change without a busy, lock or runtime-unreachable error

#### Scenario: Back-to-back retry and resume
- **WHEN** a test runs `retry <id> --task 1.1` and then `resume <id>` at once
- **THEN** task `1.1` starts an attempt in that `resume`

#### Scenario: Reapprove with --resume
- **WHEN** the operator runs `loomwright reapprove <id> --resume`
- **THEN** the approval is re-stamped and the change continues to its next pause or completion in the same command

### Requirement: Re-approval with a plan change
`reapprove --allow-plan-change` SHALL accept a changed task plan. Merged tasks MUST keep their state and must still appear in `tasks.md` with the same repo. Every other task MUST be replaced from `tasks.md`. Repos added by the plan MUST get their `change/<id>` branch. A missing or changed merged task MUST be refused.

#### Scenario: Add a repo after approval
- **WHEN** task `1.1` (repo `server`) is merged and the edited `tasks.md` keeps `1.1` and adds `0.1` (repo `engine`) and changes pending task `2.1`'s touches
- **THEN** `reapprove <id> --allow-plan-change` re-stamps the approval, `1.1` stays merged, `0.1` is pending, `2.1` has the new touches, and `engine` has a `change/<id>` branch

#### Scenario: Merged task removed
- **WHEN** the edited `tasks.md` drops merged task `1.1`
- **THEN** the command exits with code 4, names `1.1`, and the run state is unchanged

#### Scenario: Without the flag
- **WHEN** the plan changed and `--allow-plan-change` is absent
- **THEN** `reapprove` exits with code 4 as before, and the message mentions `--allow-plan-change`
