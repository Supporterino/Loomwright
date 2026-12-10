## ADDED Requirements

### Requirement: Operator workflow reference for multi-repo changes
`docs/cli.md` SHALL document every new command and flag from this change, and every new config key with an example: `discard`, `gates refresh`, `retry --add-touch/--answer/--answer-file`, `status --task`, `events --task`, `reapprove --resume/--allow-plan-change`, `land --yes`, `run --request-file`, `crossRepoArtifacts`, `contracts[].pin`, `contracts[].direction`, `gates.extra[].repos`, `commits.sign` and `openspec.nonBlockingWarnings`.

#### Scenario: Every new flag and key is documented
- **WHEN** `docs/cli.md` is read
- **THEN** it contains `loomwright discard`, `gates refresh`, `--add-touch`, `--answer-file`, `--allow-plan-change`, `--request-file`, `crossRepoArtifacts`, `pin`, `direction`, `commits.sign` and `nonBlockingWarnings`

### Requirement: Which file holds the task plan
The docs SHALL state that `openspec/changes/<id>/tasks.md` is the task plan before approval, and that the run state is the task plan after it. They MUST name `retry --add-touch` and `reapprove --allow-plan-change` as the supported ways to change it after approval.

#### Scenario: Plan-source section
- **WHEN** `docs/cli.md` is read
- **THEN** a section names `tasks.md` as the plan before approval and `retry --add-touch` for after approval

### Requirement: Operator answers and commits are documented
The docs SHALL describe how to answer a `blocked:` task (`retry --answer`). They SHALL describe how to add an operator commit to a change branch in a submodule workspace: commit inside `repos/<repo>` while `change/<id>` is checked out there, then let `land` commit the matching pointer bump.

#### Scenario: Answer and operator-commit guidance
- **WHEN** `docs/cli.md` is read
- **THEN** it contains `retry <id> --task <n> --answer` and a paragraph about operator commits that names `repos/<repo>` and `change/<id>`

### Requirement: Gate and request examples
The docs SHALL show an extra e2e gate limited to the full suite (`phases: ["full"]`) with `repos`. They SHALL also recommend `--request-file` for requests that contain backticks or quotes.

#### Scenario: Examples present
- **WHEN** `docs/cli.md` is read
- **THEN** it contains `phases: ["full"]` inside a `gates.extra` example, and a note that recommends `--request-file` for requests with backticks

### Requirement: Decision record for the operator fixes
A new ADR `docs/decisions/0057-multi-repo-operator-fixes.md` SHALL record the artifact-sync, rebase-on-attempt, commit-timeout and output-flush decisions. It MUST be listed in `docs/decisions/README.md`.

#### Scenario: ADR indexed
- **WHEN** `docs/decisions/README.md` is read
- **THEN** it has a row linking `0057-multi-repo-operator-fixes.md`
