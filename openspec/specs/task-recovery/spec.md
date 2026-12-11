# task-recovery Specification

## Purpose
TBD - created by archiving change fix-multi-repo-operator-quirks. Update Purpose after archive.

## Requirements

### Requirement: Attempts start on the current change-branch head
Before each implementation attempt in an existing task worktree, the factory SHALL check whether the task branch contains the current head of the repo's `change/<id>` branch. If not, it MUST rebase the task branch onto that head and keep uncommitted work. The task's `base` field, the `task.started` event and the attempt history entry MUST record the base commit.

#### Scenario: Retried task sees the operator's fix
- **WHEN** task `test-server` failed, the operator commits a fix to `server`'s `change/<id>`, then runs `retry` and `resume`
- **THEN** the next attempt's worktree contains the fix commit, its uncommitted files are still present, and `task.started` has `base` equal to the new change-branch head

#### Scenario: Worktree already current
- **WHEN** the task branch already contains the change-branch head
- **THEN** no rebase runs and no `task.rebased` event is emitted

#### Scenario: Conflicting stale work is saved and reset
- **WHEN** the rebase, or restoring the uncommitted work, conflicts
- **THEN** the factory aborts the rebase, writes the stale work to `.factory/runs/<id>/stale/<task>-<attempt>.patch`, resets the worktree to the change-branch head, and emits `task.rebased` with `outcome: "reset"` and the patch path

### Requirement: Operator amendments on retry
`loomwright retry <id> --task <n>` SHALL accept repeatable `--add-touch <glob>` and exactly one of `--answer <text>` or `--answer-file <path>`. Added globs MUST be appended to the task's touches without duplicates. The answer MUST be stored in the task's `answers` list. A `task.amended` event MUST record both, and the next attempt's prompt MUST show them.

#### Scenario: Widen touches and answer
- **WHEN** failed task `2.1` has touches `["src/http/**"]` and the operator runs `loomwright retry <id> --task 2.1 --add-touch src/sim.ts --answer "Use the v2 schema"`
- **THEN** the run state shows touches `["src/http/**","src/sim.ts"]` and one answer `Use the v2 schema`, a `task.amended` event lists both, and the next attempt's prompt has an `Operator answers` section containing `Use the v2 schema` and lists `src/sim.ts` as an operator-added touch

#### Scenario: Answer from a file
- **WHEN** the operator runs `retry <id> --task 2.1 --answer-file answer.md` and `answer.md` contains two lines
- **THEN** the stored answer equals the file's content with surrounding whitespace trimmed

#### Scenario: Both answer flags
- **WHEN** the operator passes `--answer` and `--answer-file` together
- **THEN** the command exits with code 2 and the run state is unchanged

#### Scenario: Unsafe glob
- **WHEN** `--add-touch` is `../other/**` or an absolute path
- **THEN** the command exits with code 2, names the glob, and the run state is unchanged

### Requirement: Task plan source before approval
Before approval, `retry` SHALL refuse with exit code 4 and a message saying that `openspec/changes/<id>/tasks.md` is the task plan until `approve`, and that the run state's tasks are used after approval.

#### Scenario: Retry before approval
- **WHEN** change `x` is awaiting approval and the operator runs `loomwright retry x --task 1.1 --add-touch src/a.ts`
- **THEN** the command exits with code 4, and stderr names `openspec/changes/x/tasks.md`

### Requirement: Full task detail in status
`loomwright status <id> --task <n>` SHALL print the task's id, title, repo, kind, status, failures, its full `lastError` without truncation, the handoff `risks` and `openQuestions`, touches, deps, worktree path, branch, base commit, operator answers and its last five history entries.

#### Scenario: Blocked task detail
- **WHEN** task `2.1` failed with a 900-character `blocked:` reason and its handoff has one risk and one open question
- **THEN** the output contains the full 900-character reason, the risk, the question, the touches and the worktree path `.factory/worktrees/<id>/server/2.1`

#### Scenario: Unknown task
- **WHEN** the operator runs `status <id> --task 9.9` and the run has no task `9.9`
- **THEN** the command exits with code 2 and names `9.9`

#### Scenario: Task without a change id
- **WHEN** the operator runs `loomwright status --task 2.1`
- **THEN** the command exits with code 2

### Requirement: Test tasks report implementation gaps as findings
When a `test` task's handoff lists a `must` or `should` finding whose `file` matches none of the repo profile's test globs, the factory SHALL add one `fix-<repo>-gap-<k>` task (kind `review-fix`) per finding, make the test task depend on them, and set the test task back to pending without spending its retry budget. The factory MUST do this at most twice per test task.

#### Scenario: Missing response becomes a fix task
- **WHEN** task `test-server` hands off a `must` finding for `src/http/openapi.ts` ("omits the '400' response")
- **THEN** the run has a pending task `fix-server-gap-1` with that finding and a context pack, `test-server` is pending, depends on `fix-server-gap-1` and has `failures` unchanged

#### Scenario: Third gap round
- **WHEN** `test-server` reports implementation gaps a third time
- **THEN** no new fix task is added, and the test task fails with a `blocked:` reason listing the findings

#### Scenario: Findings in test files only
- **WHEN** a test task's findings all name files that match the test globs
- **THEN** no fix task is added

### Requirement: Batched test-only review fixes and scenario tags
When one review pass yields several code findings for one repo that all name files that match the repo's test globs, the factory SHALL create one fix task for them. The `tester`, `reviewer` and `implementer` prompts MUST say that a `scenario: <name>` comment or tag in a test counts as citing that scenario.

#### Scenario: Three rename findings make one task
- **WHEN** a review of `client` returns three `should` findings, all in `test/*.test.ts`
- **THEN** exactly one task `fix-client-<round>-1` is added, and its context pack lists all three findings

#### Scenario: Mixed findings stay separate
- **WHEN** a review returns one finding in `src/a.ts` and two in test files
- **THEN** two fix tasks are added: one for the source finding and one for both test findings

#### Scenario: Prompts mention scenario tags
- **WHEN** the agent templates are rendered
- **THEN** `tester.md`, `reviewer.md` and `implementer.md` each contain `scenario: <name>`
