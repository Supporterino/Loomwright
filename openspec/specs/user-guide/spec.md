# user-guide Specification

## Purpose

TBD - created by archiving change write-ste-user-guide. Update Purpose after archive.

## Requirements

### Requirement: Guide entry page

`docs/guide/index.md` SHALL give a one-page overview of Loomwright, name the audience (new users) and link with relative paths to `install.md`, `workspaces.md`, `change-flow.md`, `refinement-and-quick-tasks.md`, `configuration.md`, `update.md` and `troubleshooting.md`. It SHALL link to `../cli.md` for the command reference.

#### Scenario: the entry page links every guide page

- **WHEN** `docs/guide/index.md` is read
- **THEN** it links to `install.md`, `workspaces.md`, `change-flow.md`, `refinement-and-quick-tasks.md`, `configuration.md`, `update.md` and `troubleshooting.md` with relative links
- **AND** it names the audience and links to `../cli.md`

### Requirement: Install page covers requirements and setup

`docs/guide/install.md` SHALL state the requirements from `README.md` (macOS or Linux,
Node ≥ 20 or Bun ≥ 1.3, git ≥ 2.31, opencode 2.x ≥ 2.1.2 and < 3.0.0, OpenSpec 1.x-2.x
≥ 1.10.0 and < 3.0.0, Graphify 0.9.x ≥ 0.9.93) and give numbered steps for
`bunx @loomwright/cli init` (or `npx @loomwright/cli init`), `loomwright doctor` and
`loomwright completion`.

#### Scenario: install steps use the documented requirements

- **WHEN** `docs/guide/install.md` is read
- **THEN** it contains `macOS`, `Linux`, `20`, `1.3`, `2.31`, `2.1.2`, `3.0.0`, `1.10.0` and `0.9.93`
- **AND** it contains `bunx @loomwright/cli init`, `npx @loomwright/cli init`, `loomwright doctor` and `loomwright completion`
- **AND** the steps are a numbered list with one action per step
- **AND** it links to `../cli.md` for the flag tables

### Requirement: Install page covers adopting an existing OpenSpec workspace

`docs/guide/install.md` SHALL document `loomwright adopt` with `--all`, `--dry-run`,
`--normalize` and `--preserve-progress`. It SHALL state that `init` leaves
`openspec/changes/` untouched, that all-checked changes use `openspec archive <id>`, and
that `--normalize` spends tokens and requires a clean AI repo.

#### Scenario: adopt flags and prerequisites are covered

- **WHEN** `docs/guide/install.md` is read
- **THEN** it contains `loomwright adopt`, `--all`, `--dry-run`, `--normalize` and `--preserve-progress`
- **AND** it states that `init` leaves `openspec/changes/` untouched and that all-checked changes use `openspec archive <id>`
- **AND** it states that `--normalize` spends tokens and requires a clean AI repo

### Requirement: Workspaces page covers layouts and factory-owned files

`docs/guide/workspaces.md` SHALL describe the `single` layout (`repos: [{ "path": "." }]`)
and the `submodules` layout with code repos under `repos/` and one `orchestration` repo at
`"."`. It SHALL name the factory-owned paths `.opencode/`, `.factory/`, `factory-records/`,
`openspec/specs/`, `factory.config.jsonc`, `factory.lock.json` and `AGENTS.md`.

#### Scenario: both layouts and factory-owned paths are documented

- **WHEN** `docs/guide/workspaces.md` is read
- **THEN** it names `single`, `submodules`, `repos/` and `orchestration`
- **AND** it names `.opencode/`, `.factory/`, `factory-records/`, `openspec/specs/`, `factory.config.jsonc`, `factory.lock.json` and `AGENTS.md`
- **AND** it states that agents may not edit those paths

### Requirement: Workspaces page covers branches and cross-repo contracts

`docs/guide/workspaces.md` SHALL state that `change/<id>` exists in the AI repo and each
touched submodule, that `repoint` replaces provisional pointer bumps after submodule MRs
merge upstream, and that contracts between repos (OpenAPI, JSON Schema, Helm
`values.schema.json`, proto) are checked by a deterministic gate and one cross-repo
review. It SHALL link `../cli.md` for flags.

#### Scenario: branch model and contracts are described

- **WHEN** `docs/guide/workspaces.md` is read
- **THEN** it contains `change/<id>`, `repoint` and `values.schema.json`
- **AND** it names the contract kinds `OpenAPI`, `JSON Schema`, `Helm` and `proto`
- **AND** it links to `../cli.md`

### Requirement: Change flow page covers the flow and approval gate

`docs/guide/change-flow.md` SHALL present the flow as numbered steps: `loomwright run "<request>"`,
`loomwright approve <id>`, implement, review with contracts and the full suite, and close.
It SHALL state that spec approval is the only human gate, that commits stay local, and that
`loomwright land <id>` merges locally.

#### Scenario: the change flow lists each step

- **WHEN** `docs/guide/change-flow.md` is read
- **THEN** it contains `loomwright run` and `loomwright approve <id>`
- **AND** it names implementation, review, contracts, full suite and close
- **AND** it states that approval is the only human gate and that nothing is pushed
- **AND** it contains `loomwright land <id>`

### Requirement: Change flow page covers status and recovery commands

`docs/guide/change-flow.md` SHALL list the status and recovery commands with their purpose:
`status`, `usage`, `events`, `retry <id> --task <n>`, `resume <id>`, `reword <id>`,
`reapprove <id>`, `abort <id>`, `gate <id>`, `repoint <id>`, `land <id>` and
`artifacts sync <id>`. Every command example SHALL use `loomwright` and link `../cli.md`.

#### Scenario: every status and recovery command is listed

- **WHEN** `docs/guide/change-flow.md` is read
- **THEN** it contains `loomwright status`, `loomwright usage`, `loomwright events`, `loomwright retry <id> --task <n>`, `loomwright resume <id>`, `loomwright reword <id>`, `loomwright reapprove <id>`, `loomwright abort <id>`, `loomwright gate <id>`, `loomwright repoint <id>`, `loomwright land <id>` and `loomwright artifacts sync <id>`
- **AND** it links to `../cli.md` for the flags

### Requirement: Change flow page lists the exit codes

`docs/guide/change-flow.md` SHALL list the exit codes `0` Ok, `1` Failure, `2` Usage,
`3` ConfigInvalid, `4` Precondition, `5` GateFailed, `6` Paused and `10` Drift, and link
`../cli.md#exit-codes`.

#### Scenario: the exit code list is complete

- **WHEN** `docs/guide/change-flow.md` is read
- **THEN** it contains `0`, `1`, `2`, `3`, `4`, `5`, `6` and `10` with the names `Ok`, `Failure`, `Usage`, `ConfigInvalid`, `Precondition`, `GateFailed`, `Paused` and `Drift`
- **AND** it links to `../cli.md#exit-codes`

### Requirement: Refinement and quick tasks page covers the commands

`docs/guide/refinement-and-quick-tasks.md` SHALL document `loomwright refine`,
`loomwright run --request`, `loomwright quick`, agent-raised `openQuestions`,
`--no-interactive`, `workflow.clarifyTimeoutMinutes` (default `0`, disabled) and the
TUI answer flow `answer in loomwright tui (Q), then loomwright resume <id>`. It SHALL
state that spec approval remains the only hard gate.

#### Scenario: refinement and quick task commands are documented

- **WHEN** `docs/guide/refinement-and-quick-tasks.md` is read
- **THEN** it contains `loomwright refine`, `loomwright run --request`, `loomwright quick`, `openQuestions`, `--no-interactive` and `clarifyTimeoutMinutes`
- **AND** it states that `0` disables the timeout and that spec approval remains the only hard gate
- **AND** it contains `loomwright tui (Q)` and `loomwright resume <id>`
- **AND** it links to `../cli.md`

### Requirement: Configuration page lists every key and default

`docs/guide/configuration.md` SHALL list every `factory.config.jsonc` key with its default. The defaults SHALL match `packages/core/src/config/schema.ts`. The table SHALL include `codeMode.enabled` with default `false`. It SHALL explain the JSONC editing and update rules: the editor schema at `.opencode/schemas/factory.config.schema.json`, comment-preserving `update` migrations and `unmanaged` files.

#### Scenario: every README key appears with its default

- **WHEN** `docs/guide/configuration.md` is read
- **THEN** it contains `$schema`, `schemaVersion`, `layout`, `repos[]`, `models.*`, `instructions.*`, `skills.*`, `mcp.roles.*`, `agents[]`, `routing[]`, `gates.*`, `contracts[]`, `commits.*`, `workflow.*`, `release.detect`, `parallel.*`, `runtime.*`, `tokens.*`, `addons.ponytail.*`, `logs.*`, `artifacts.*`, `graph.exclude`, `security.sandbox`, `websearch`, `codeMode.enabled` and `unmanaged[]`
- **AND** it shows defaults such as `4`, `"conventional"`, `72`, `3`, `2`, `1`, `true`, `false`, `"report"`, `"opencode"`, `"auto"`, `"local"`, `14`, `60`, `8000` and `80`
- **AND** it names `.opencode/schemas/factory.config.schema.json` and `unmanaged`
- **AND** it states that `update` migrates the config while keeping comments and never touches `unmanaged` files

#### Scenario: the code mode row shows its default

- **WHEN** the `codeMode.enabled` row of `docs/guide/configuration.md` is read
- **THEN** the row contains `codeMode.enabled` and `false`

### Requirement: Configuration page covers keys the README table omits

`docs/guide/configuration.md` SHALL list `workflow.rewords` (default `false`), `commits.sign` (default `"inherit"`), `crossRepoArtifacts[]` (default `[]`), `openspec.nonBlockingWarnings` (default `[]`), `gates.extra[].cwd` (default `"."`) and `gates.extra[].repos` in its main keys table. It MUST NOT carry a note that the `README.md` table omits these keys.

#### Scenario: omitted keys are documented and the mismatch is noted

- **WHEN** `docs/guide/configuration.md` is read
- **THEN** the main keys table has rows for `workflow.rewords`, `commits.sign`, `crossRepoArtifacts[]`, `openspec.nonBlockingWarnings`, `gates.extra[].cwd` and `gates.extra[].repos` with their defaults
- **AND** the page does not say that the `README.md` configuration table omits these keys

### Requirement: Update page covers update, rollback and moving machines

`docs/guide/update.md` SHALL show `bunx @loomwright/cli@<new> update --dry-run`,
`bunx @loomwright/cli@<new> update` and `bunx @loomwright/cli@<new> rollback` as numbered
steps, and give the moving-to-another-machine steps: clone with `--recurse-submodules`, run
`loomwright init` and `loomwright doctor`, and list what does not travel.

#### Scenario: update commands and machine move steps are present

- **WHEN** `docs/guide/update.md` is read
- **THEN** it contains `bunx @loomwright/cli@<new> update --dry-run`, `bunx @loomwright/cli@<new> update` and `bunx @loomwright/cli@<new> rollback`
- **AND** it contains `git clone --recurse-submodules`, `loomwright init` and `loomwright doctor`
- **AND** it states that worktrees, run state, session context, opencode's database, caches and logs do not travel
- **AND** it links to `../cli.md`

### Requirement: Update page covers Ponytail and links the bench

`docs/guide/update.md` SHALL give the Ponytail overview: vendored at `v5.3.2@16352ac2`,
injected only into implementer and reviewer prompts, `addons.ponytail.shortcutComments`
`"report"` or `"forbid"`, and `enabled: true` provisional pending `loomwright bench ponytail`.
It SHALL link to `../bench/README.md`.

#### Scenario: Ponytail overview links the bench

- **WHEN** `docs/guide/update.md` is read
- **THEN** it contains `Ponytail`, `v5.3.2@16352ac2`, `addons.ponytail`, `shortcutComments` and `loomwright bench ponytail`
- **AND** it links to `../bench/README.md`

### Requirement: Guide pages follow the STE style and link reference pages

Every `docs/guide/*.md` page SHALL follow `docs/writing-style.md` with active voice,
numbered steps (one action each), short sentences, present tense, condition before action
and stable terms. Command examples SHALL use `loomwright` or `@loomwright/cli`, never
`ai-factory`. Relative links SHALL resolve, and pages SHALL link `../cli.md` or other
reference pages instead of copying flag tables.

#### Scenario: guide pages satisfy the style and link rules

- **WHEN** every file under `docs/guide/` is read
- **THEN** procedures are numbered lists with one action per step
- **AND** every command example uses `loomwright` or `@loomwright/cli` and no example starts with `ai-factory`
- **AND** every relative Markdown link resolves to an existing file under `docs/`
- **AND** each page links to a reference page such as `../cli.md` instead of copying a flag table

### Requirement: Configuration page explains config completion

`docs/guide/configuration.md` SHALL state that `init` and `update` write the complete `factory.config.jsonc`, adding missing keys, blocks and comments while keeping existing values and comments, and that repeated runs on a complete config are idempotent.

#### Scenario: configuration page documents completion

- **WHEN** `docs/guide/configuration.md` is read
- **THEN** it states that `init` and `update` complete `factory.config.jsonc` by adding `missing keys` and `comments`
- **AND** it states that existing values and comments are kept and that repeated runs are idempotent

### Requirement: Update page explains config completion and rollback

`docs/guide/update.md` SHALL state that `update` migrates and then completes `factory.config.jsonc`, adding missing keys, blocks and comments even when no migration runs, keeping existing values and comments, and covering the config in its backup and `rollback`.

#### Scenario: update page documents completion and rollback

- **WHEN** `docs/guide/update.md` is read
- **THEN** it contains `missing keys`, `comments` and `even when no migration runs`
- **AND** it states that `rollback` restores the previous config from the update backup

### Requirement: Configuration guide lists sandbox settings

`docs/guide/configuration.md` SHALL list `security.sandbox` values `"auto"`, `"bubblewrap"`,
`"docker"`, `"podman"`, `"macos"`, `"off"`, `security.network` values `"allow"`,
`"install-only"`, `"deny"` (default `"allow"`, not enforced on macOS), and
`security.container.image` default `loomwright/toolchains:latest` plus the writable
`.factory/cache` paths.

#### Scenario: configuration guide lists the new keys and defaults

- **WHEN** the `security.sandbox`, `security.network` and `security.container.image` rows of `docs/guide/configuration.md` are read
- **THEN** the sandbox row contains every accepted value and `"auto"`
- **AND** the network row contains `"allow"`, `"install-only"`, `"deny"` and says macOS does not enforce it
- **AND** the container row contains `loomwright/toolchains:latest` and says the image must contain the toolchains
- **AND** the guide names the writable `.factory/cache` directories

### Requirement: Troubleshooting guide covers Linux sandbox denials

`docs/guide/troubleshooting.md` SHALL extend the `Operation not permitted` row with the Linux
denial texts `Permission denied` and `Read-only file system`, name `security.sandbox` and
ADR-0065, and keep the macOS guidance.

#### Scenario: troubleshooting covers Linux denial text

- **WHEN** `docs/guide/troubleshooting.md` is read
- **THEN** the `Operation not permitted` row mentions `Permission denied`, `Read-only file system`, `security.sandbox` and ADR-0065
- **AND** it still covers the macOS `Operation not permitted` guidance

### Requirement: Install guide names sandbox prerequisites

`docs/guide/install.md` SHALL mention `bubblewrap` as the Linux sandbox prerequisite and say
that a container backend image must contain the repository toolchains.

#### Scenario: install page mentions the Linux and container prerequisites

- **WHEN** `docs/guide/install.md` is read
- **THEN** it mentions `bubblewrap` as the Linux sandbox prerequisite
- **AND** it mentions that a container backend image must contain the toolchains

### Requirement: Docs tests cover the new sandbox keys

`test/docs.test.ts` SHALL include `security.network`, `security.container.image` and the new
`security.sandbox` values in its configuration key assertions without weakening existing
documentation checks.

#### Scenario: docs tests include the new keys

- **WHEN** `test/docs.test.ts` is read
- **THEN** its configuration key list contains `security.network`, `security.container.image` and the new sandbox values
- **AND** existing documentation assertions remain without weakening
