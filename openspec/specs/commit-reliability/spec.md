# commit-reliability Specification

## Purpose
TBD - created by archiving change fix-multi-repo-operator-quirks. Update Purpose after archive.

## Requirements

### Requirement: Commit signing control
The config SHALL accept `commits.sign: "inherit" | false`, defaulting to `"inherit"`, which keeps git's own signing settings. With `false`, every commit the factory creates MUST run with `commit.gpgsign=false` and `tag.gpgsign=false`. This covers task, spec, artifact, pointer, merge and rebase commits.

#### Scenario: Signing disabled with a hanging signer
- **WHEN** a fixture repo has `commit.gpgsign=true` and a `gpg.program` stub that never returns, and `commits.sign` is `false`
- **THEN** a task commit succeeds and the commit has no signature

#### Scenario: Inherit keeps signing
- **WHEN** `commits.sign` is absent and the fixture's `gpg.program` stub signs successfully
- **THEN** the task commit was made with the stub signer

### Requirement: Commit timeouts pause with a reason
When a factory `git commit` (or merge or rebase commit) times out, the factory SHALL raise a commit-timeout error and must not count it as a task failure. The error names the repo and the effective `commit.gpgsign`, `gpg.format`, `gpg.program` and `gpg.ssh.program` settings. The task MUST go back to pending with its gates kept, and the run MUST pause (exit code 6) with that reason.

#### Scenario: Locked signer during a task commit
- **WHEN** a task passes its gates and its commit times out because the `gpg.program` stub hangs
- **THEN** the run pauses with a reason containing `commit signing timed out` and the stub's path, the task's `failures` is unchanged, the task is pending with `gatesPassed: true`, and no `task.retried` event was emitted

#### Scenario: Resume after unlocking
- **WHEN** the stub is replaced with one that signs and the operator runs `resume`
- **THEN** the task commits and merges without running its agent again

### Requirement: Doctor checks commit signing
When the effective git config enables `commit.gpgsign` and `commits.sign` is `"inherit"`, `doctor` SHALL make a signed commit in a temporary repository with the same signing settings and a timeout of at most 15 seconds. It MUST report a failing check with the cause and suggest `commits.sign: false` or unlocking the signer.

#### Scenario: Signer hangs during doctor
- **WHEN** `commit.gpgsign=true` and the `gpg.program` stub hangs
- **THEN** `doctor` reports a failed `commit signing` check that names the program and suggests `commits.sign: false`, and leaves no temporary repository behind

#### Scenario: Signing not enabled
- **WHEN** `commit.gpgsign` is unset
- **THEN** `doctor` reports the `commit signing` check as skipped

### Requirement: Retries show the error
Every `task.retried` event SHALL carry the failure message in `error`, truncated to 500 characters. The console retry line MUST show it after the attempt counter. A truncated console line MUST end with a hint to run `loomwright status <id> --task <n>`.

#### Scenario: Post-gate error is visible
- **WHEN** a task passes its gates and then fails with `Error: merge base missing for change/x`
- **THEN** the `task.retried` event has `error` containing `merge base missing`, and the console line reads `↻ [<task>] error; retrying (attempt 2/4): Error: merge base missing for change/x`

#### Scenario: Long error is truncated with a hint
- **WHEN** the error message is 2,000 characters long
- **THEN** the event's `error` is 500 characters long, and the console line ends with `see \`loomwright status <id> --task <task>\``

### Requirement: Reconnect before pausing on an unreachable runtime
When the opencode server is unreachable, the runtime SHALL retry the connection with exponential backoff (1, 2, 4, 8 and 16 seconds) before it raises the transient error that counts toward pausing. The backoff MUST stop early on abort.

#### Scenario: Server comes back during backoff
- **WHEN** the stub server refuses the first two connections and accepts the third
- **THEN** the turn completes, no `task.transient` event is emitted, and the run does not pause

#### Scenario: Server stays down
- **WHEN** the stub refuses every connection
- **THEN** after five retries the runtime raises `opencode server unreachable`, and the scheduler handles it as today

#### Scenario: Abort during backoff
- **WHEN** the run is aborted while the runtime waits to reconnect
- **THEN** the wait ends within one second, and the task is reported interrupted
