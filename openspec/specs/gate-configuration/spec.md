# gate-configuration Specification

## Purpose
TBD - created by archiving change fix-multi-repo-operator-quirks. Update Purpose after archive.

## Requirements

### Requirement: Refresh a change's gate snapshot
`loomwright gates refresh <id>` SHALL rewrite `.factory/runs/<id>/snapshot/gates.json` from the current config and profiles, emit a `gates.refreshed` event with the old and new snapshot hashes, and print what changed. It MUST refuse with exit code 4 while a live driver holds the change, or when the change is unapproved or done.

#### Scenario: Fixed gate command takes effect
- **WHEN** change `x` is paused, and the operator changes `gates.overrides.server.test` in `factory.config.jsonc` and runs `loomwright gates refresh x`
- **THEN** the snapshot's `gates.overrides.server.test` equals the new command, a `gates.refreshed` event is stored, and the next task gate in `server` runs the new command

#### Scenario: Refresh while driven
- **WHEN** a live driver holds `x`
- **THEN** `gates refresh x` exits with code 4 and the snapshot is unchanged

### Requirement: Resume warns about gate drift
`resume` SHALL print a warning when the config's `gates` section differs from the change's snapshot, naming `loomwright gates refresh <id>`. It MUST NOT change the snapshot.

#### Scenario: Config edited after approval
- **WHEN** the config's `gates.maxRetries` changed after approval and the operator runs `resume x`
- **THEN** the output contains `gate settings differ from the snapshot` and `loomwright gates refresh x`, and the snapshot is unchanged

#### Scenario: No drift
- **WHEN** the config's gates equal the snapshot
- **THEN** `resume` prints no gate drift warning

### Requirement: Repo-scoped extra gates
A `gates.extra` entry SHALL accept an optional `repos` list of repo names. With `repos`, the gate MUST run only in those repos, in both task and full mode. Without it, the gate runs in every repo as today. Unknown repo names MUST fail config validation.

#### Scenario: Prisma gate only in server
- **WHEN** an extra gate `prisma-drift` has `repos: ["server"]` and the full suite runs in `server` and `client`
- **THEN** the gate plan for `server` includes `prisma-drift`, and the plan for `client` does not

#### Scenario: Unknown repo
- **WHEN** an extra gate has `repos: ["sevrer"]`
- **THEN** loading the config fails with exit code 3 and an issue naming `sevrer`

### Requirement: Doctor notes Prisma TypedSQL drift gates
`doctor` SHALL warn when an extra gate or generated contract runs `prisma generate` without `--sql` in a repo whose `schema.prisma` enables the `typedSql` preview feature, and its outputs cover the generated `sql` directory. The warning MUST suggest a database-backed script or excluding `sql/**` from the outputs.

#### Scenario: TypedSQL with plain generate
- **WHEN** `server/prisma/schema.prisma` has `previewFeatures = ["typedSql"]` and an extra gate runs `bunx prisma generate` with outputs `src/generated/prisma/**`
- **THEN** `doctor` shows a warning naming the gate, `typedSql` and `sql/**`

#### Scenario: No TypedSQL
- **WHEN** the schema has no `typedSql`
- **THEN** `doctor` shows no Prisma warning

### Requirement: Doctor ignores shell reserved words and builtins
The doctor's missing-tool scan SHALL NOT report POSIX shell reserved words or special builtins as missing executables. This includes `continue`, `break`, `return`, `shift`, `case`, `esac`, `in`, `eval`, `exec`, `source`, `.`, `unset`, `trap`, `wait`, `read` and `local`.

#### Scenario: Loop with continue
- **WHEN** a gate command is `for f in a b; do test -f $f || continue; done`
- **THEN** `gateExecutables` returns no names, and `doctor` reports no missing tool

#### Scenario: Real missing tool still reported
- **WHEN** a gate command is `if true; then not-a-real-linter-xyz; fi`
- **THEN** `doctor` reports `not found: not-a-real-linter-xyz`
