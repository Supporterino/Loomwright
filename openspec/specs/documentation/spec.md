# documentation Specification

## Purpose
TBD - created by archiving change rebrand-to-loomwright. Update Purpose after archive.

## Requirements

### Requirement: README presents the Loomwright brand

`README.md` SHALL open with the mark image, the `# Loomwright` wordmark and the tagline `Spec in. Woven software out.`, and SHALL include a "Renamed from ai-factory" note linking to `brand/BRAND.md`. Every install, run and update example SHALL use `loomwright` and `@loomwright/cli`.

#### Scenario: the README header carries the brand

- **WHEN** the top of `README.md` is read
- **THEN** it contains `brand/icons/mark-on-light-512.png`, `# Loomwright` and `Spec in. Woven software out.`
- **AND** it links to `brand/BRAND.md` and mentions `Renamed from ai-factory`

#### Scenario: README commands use the new package and binary

- **WHEN** `README.md` is read
- **THEN** the install, `init`, `doctor` and `update` examples use `@loomwright/cli` and `loomwright`
- **AND** the rename note documents that the `ai-factory` binary still works as a deprecated alias

### Requirement: Current-facing docs use Loomwright

`docs/architecture.md`, `docs/cli.md`, `docs/plan.md` and `docs/fleet-update.sh` SHALL name the product Loomwright and SHALL show `loomwright` in every command example.

#### Scenario: the CLI reference names the new package

- **WHEN** `docs/cli.md` is read
- **THEN** its first paragraph says `loomwright [-C <dir>] <command> [options]` and `@loomwright/cli`
- **AND** no command synopsis starts with `ai-factory`

#### Scenario: the architecture and plan name Loomwright

- **WHEN** `docs/architecture.md` and `docs/plan.md` are read
- **THEN** the architecture intro names Loomwright and the diagram label is `Loomwright CLI`
- **AND** `docs/plan.md` starts `# Loomwright v1 build plan`

#### Scenario: the fleet update example uses the new package

- **WHEN** `docs/fleet-update.sh` is read
- **THEN** it calls `bunx "@loomwright/cli@${version}"`
- **AND** its rollback hint says `loomwright rollback`

### Requirement: E2E transcripts are classified by recorded version

Every file under `docs/e2e/` SHALL be classified by the version in its
`Recorded <date> with … (<product> <version>)` header. A transcript recording a version at or
below `0.12.0` is historical: it MUST NOT contain `Loomwright`. A transcript recording a newer
version is current: it MAY contain `Loomwright`, and the suite MUST accept it without an edit to
`test/docs.test.ts`. A file under `docs/e2e/` whose header carries no parseable version SHALL be
treated as historical. The recorder's header line SHALL come from one shared helper used by both
`scripts/e2e-transcript.ts` and the test, so the recorded format and the classification cannot
drift. `docs/e2e/single.md` and `docs/e2e/submodules.md` SHALL be re-recorded with the current
recorder after the guard bundle is regenerated, so both transcripts record the current version
and the fixed guard. Files under `docs/decisions/`, `docs/research/` and `docs/audit/` SHALL stay
strict at every version.

#### Scenario: the recorder's header classifies as current

- **WHEN** the shared header helper is called for the `single` layout with version `1.0.0` and
  the result is classified
- **THEN** the line contains `bun scripts/e2e-transcript.ts single` and `(Loomwright 1.0.0)`
- **AND** the transcript is classified as current, not historical

#### Scenario: the re-recorded transcripts are current

- **WHEN** `docs/e2e/single.md` and `docs/e2e/submodules.md` are read
- **THEN** each header records a version above `0.12.0` and names the layout it was recorded
  with
- **AND** each may contain `Loomwright` and `$ loomwright …`
- **AND** `bun test test/docs.test.ts` passes without editing the scan

#### Scenario: a pre-rename transcript stays historical

- **WHEN** a transcript whose header records `(ai-factory 0.2.0)` is classified
- **THEN** its recorded version is `0.2.0` and it is historical
- **AND** the scan reports nothing when its body does not name `Loomwright`

#### Scenario: a current transcript may name the product

- **WHEN** the scan is given a transcript whose header records `(Loomwright 1.0.0)` and whose
  body names `Loomwright`
- **THEN** it reports no violation

#### Scenario: a historical transcript naming the product fails

- **WHEN** the scan is given a transcript whose header records `(ai-factory 0.2.0)` and whose
  body names `Loomwright`
- **THEN** it reports that file as a violation

#### Scenario: a transcript without a version is history

- **WHEN** the scan is given a file under `docs/e2e/` with no `Recorded … (<version>)` line and
  a body naming `Loomwright`
- **THEN** it reports that file as a violation

#### Scenario: decisions, research and audit stay strict

- **WHEN** the scan is given a file under `docs/decisions/`, `docs/research/` or `docs/audit/`
  that names `Loomwright`
- **THEN** it reports that file as a violation, whatever version the name suggests

#### Scenario: the real tree passes

- **WHEN** `bun test test/docs.test.ts` runs on the repository
- **THEN** every historical transcript and every strict directory file passes the scan
- **AND** the suite holds at least its current number of tests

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

### Requirement: Commit subject settings are documented

`docs/guide/configuration.md` SHALL document `commits.subjectMaxLength` with its default in the `commits` row, and `docs/cli.md` SHALL describe the subject formatting rules: stripped Conventional Commit and area prefixes, the 72-character default cap with the full title in the body, and review-fix subjects `fix(<path>): <first clause>` with the full finding in the body. ADR-0061 SHALL record these rules and be listed in `docs/decisions/README.md`.

#### Scenario: README lists the config key

- **WHEN** `docs/guide/configuration.md` is read
- **THEN** its `commits` configuration row contains `subjectMaxLength` and the default `72`

#### Scenario: CLI reference explains the subject rules

- **WHEN** `docs/cli.md` is read
- **THEN** it contains `commits.subjectMaxLength`, the default `72`, the full title in the body rule, and `fix(<path>):` for review-fix subjects

#### Scenario: ADR-0061 is indexed

- **WHEN** `docs/decisions/README.md` is read
- **THEN** it has a row linking `0061-task-commit-subjects.md`

### Requirement: CLI reference documents config completion

`docs/cli.md` SHALL state that `init` completes an existing `factory.config.jsonc` on every run and that `init --plan` reports `would write factory.config.jsonc` when completion changes the text. It SHALL state that `update` migrates and completes the config even when no migration runs, reports it in `--dry-run`, and that `rollback` restores the previous config.

#### Scenario: CLI reference documents init completion

- **WHEN** the `## init` section of `docs/cli.md` is read
- **THEN** it states that an existing `factory.config.jsonc` is completed with missing keys and comments
- **AND** it says `init --plan` reports `would write factory.config.jsonc`

#### Scenario: CLI reference documents update and rollback completion

- **WHEN** the `## update` and `## rollback` sections of `docs/cli.md` are read
- **THEN** they state that `update` completes the migrated config even when no migration runs
- **AND** they state that `--dry-run` reports it and `rollback` restores the previous config

### Requirement: Docs tests assert config completion documentation

`test/docs.test.ts` SHALL assert the config completion wording in `docs/guide/configuration.md`, `docs/guide/update.md` and `docs/cli.md` and the minor changeset, without weakening existing assertions.

#### Scenario: docs tests cover config completion

- **WHEN** `bun test test/docs.test.ts` runs
- **THEN** the assertions for configuration completion, update completion and rollback, CLI init/update/rollback completion and the changeset pass

### Requirement: ADR-0065 records the backend threat model and trade-offs

`docs/decisions/0065-linux-and-container-sandbox-backends.md` SHALL start `# 0065 — ` and
have `## Context`, `## Decision` and `## Consequences`, be listed in
`docs/decisions/README.md`, and MUST NOT contain `Loomwright`. It SHALL extend or supersede
ADR-0026 and cover the threat model (not a root-equivalent boundary), protected and
unprotected behaviour (network exfiltration under `"allow"`, reachable `$HOME`/temp, no
Windows), backend trade-offs and macOS network support.

#### Scenario: the ADR exists, is valid and indexed

- **WHEN** `docs/decisions/0065-linux-and-container-sandbox-backends.md` and `docs/decisions/README.md` are read
- **THEN** the ADR starts `# 0065 — `, has Context, Decision and Consequences, and names `sandbox-exec`, `bwrap`, `docker`, `podman` and ADR-0026
- **AND** the index contains a row linking `0065-linux-and-container-sandbox-backends.md`
- **AND** the ADR does not contain `Loomwright`

#### Scenario: the ADR states the limits honestly

- **WHEN** the ADR is read
- **THEN** it says the sandbox is not a boundary against a malicious model with root-equivalent access
- **AND** it says `security.network: "allow"` permits network exfiltration and that Windows has no backend
- **AND** it states that macOS does not enforce `security.network` beyond the existing port-22 and helper denies

### Requirement: Architecture, changeset and docs tests record the new backends

`docs/architecture.md` SHALL describe the OS sandbox as macOS `sandbox-exec`, Linux `bwrap`
and opt-in Docker/Podman containers, and update the known limits.
`.changeset/add-linux-sandbox-backends.md` SHALL mark `@loomwright/cli` minor,
`templates/plugin/factory-plugin.txt` SHALL be regenerated, and `test/docs.test.ts` SHALL
assert the new config keys, ADR-0065 and changeset without weakening existing assertions.

#### Scenario: architecture page names every backend family

- **WHEN** `docs/architecture.md` is read
- **THEN** the enforcement matrix or OS sandbox bullet names `sandbox-exec`, `bwrap` and Docker/Podman
- **AND** the known limits no longer say there is no sandbox outside macOS

#### Scenario: the changeset is minor

- **WHEN** `.changeset/add-linux-sandbox-backends.md` is read
- **THEN** its frontmatter contains `"@loomwright/cli": minor`
- **AND** its body mentions bubblewrap, containers and `security.network`

#### Scenario: the plugin bundle is current and docs tests assert the change

- **WHEN** the test suite checks `templates/plugin/factory-plugin.txt` and `test/docs.test.ts`
- **THEN** the committed bundle matches a fresh `bun run build:plugin`
- **AND** the docs tests assert `security.network`, `security.container.image`, ADR-0065 and the changeset
