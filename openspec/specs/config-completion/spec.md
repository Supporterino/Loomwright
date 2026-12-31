# config-completion Specification

## Purpose

TBD - created by archiving change render-complete-config. Update Purpose after archive.

## Requirements

### Requirement: Canonical full config rendering

`renderInitialConfig` SHALL render every `FactoryConfig` block and defaulted key, including `crossRepoArtifacts`, `openspec.nonBlockingWarnings`, `instructions.workspace`/`repos`, `models.roles`/`repos`/`agents`/`fallback` and `commits.sign`. It SHALL keep `schemaVersion` at `4`, the `// Loomwright workspace config.` header and a short `//` comment on each non-self-explanatory block (`parallel`, `tokens`, `addons`, `logs`, `runtime`, `crossRepoArtifacts`, `openspec`).

#### Scenario: fresh render contains every block and default

- **WHEN** `renderInitialConfig` renders a `Detection`
- **THEN** the parsed text contains `crossRepoArtifacts: []`, `openspec: { nonBlockingWarnings: [] }`, `models` with `roles: {}`, `repos: {}`, `agents: {}` and `fallback: []`, `instructions: { workspace: [], repos: {} }` and `commits.sign: "inherit"`
- **AND** `schemaVersion` is `4` and the text starts with `// Loomwright workspace config.`

#### Scenario: blocks that need explanation get a comment

- **WHEN** the fresh rendered text is read
- **THEN** each of the `parallel`, `tokens`, `addons`, `logs`, `runtime`, `crossRepoArtifacts` and `openspec` blocks is preceded by a `//` comment line
- **AND** the header and existing block comments stay in place

#### Scenario: existing one-line assertions still hold

- **WHEN** `renderInitialConfig` renders a workspace
- **THEN** the `runtime` line contains `"runtime": { "kind": "opencode", "turnTimeoutMinutes": 60 }`
- **AND** the `workflow` line contains `"clarifyTimeoutMinutes": 0` and the `commits` line contains `"subjectMaxLength": 72`

### Requirement: Completion adds missing blocks, keys and comments

`completeConfigText` in `packages/core/src/config/render.ts` SHALL take existing JSONC config text and insert every missing defaulted block, key and nested default from the canonical config with schema defaults, plus a missing `$schema`. A newly inserted top-level block SHALL carry its canonical `//` comment, and an existing block missing that comment SHALL gain it without removing its existing comments.

#### Scenario: partial config gains missing blocks, nested defaults and comments

- **WHEN** `completeConfigText` receives a schemaVersion 4 config with custom values that lacks `crossRepoArtifacts`, `openspec`, `commits.sign`, `models.roles`, `models.repos`, `models.agents`, `models.fallback` and `instructions.repos`
- **THEN** the result contains those keys with the schema defaults and the canonical `//` comments for the new top-level blocks
- **AND** the result loads through `loadConfig` at `schemaVersion` 4

#### Scenario: an existing block gains its missing comment

- **WHEN** an existing `parallel` block has no canonical comment and has a custom `// team note` comment above it
- **THEN** completion adds the canonical `parallel` comment and keeps `// team note`
- **AND** completing the result again does not add a second copy of the canonical comment

### Requirement: Completion preserves custom content

`completeConfigText` SHALL preserve the existing `schemaVersion`, every custom value, existing comment, key order and array item. It SHALL edit through `packages/core/src/config/jsonc.ts` without re-serializing the whole file with `JSON.stringify`, MUST NOT reset an existing value to a schema default, and SHALL throw `ConfigError` when the input is malformed JSONC or lacks a `schemaVersion`.

#### Scenario: custom values, comments, order and arrays stay unchanged

- **WHEN** the input has custom model ids, repos, instructions, gates, contracts, agents, workflow values, `unmanaged` entries, array items and `// team note` comments
- **THEN** completion keeps every custom value, comment, array item and existing key order
- **AND** no existing value is reset to its default

#### Scenario: missing nested keys are filled without touching siblings

- **WHEN** `models` has custom flat entries, `commits` has a custom `style`, `instructions` has custom `workspace` paths and `gates` has custom overrides
- **THEN** completion adds the missing nested defaults such as `commits.sign: "inherit"` and `models.fallback: []`
- **AND** the custom siblings remain unchanged

#### Scenario: malformed input and missing schemaVersion are rejected

- **WHEN** `completeConfigText` receives malformed JSONC
- **THEN** it throws `ConfigError` naming the line and column parse errors
- **AND** calling it with `{}` throws `ConfigError` naming `schemaVersion`

### Requirement: Completion is idempotent

`completeConfigText` SHALL be idempotent: a second call on its own output MUST return identical text byte for byte, and calling it on text already produced by `renderInitialConfig` MUST return that text unchanged.

#### Scenario: completing twice changes nothing

- **WHEN** `completeConfigText` runs twice on the same partial config
- **THEN** the second result equals the first

#### Scenario: a rendered config is already complete

- **WHEN** `completeConfigText` runs on `renderInitialConfig(detection)`
- **THEN** it returns the input unchanged

### Requirement: init writes or completes the config

`loomwright init` SHALL write a fresh complete config when `factory.config.jsonc` is absent. On an existing config it SHALL write `completeConfigText` of the current text only when that changes the file, keeping custom values, comments and `unmanaged` entries. A second run on a complete config SHALL make no write and no commit.

#### Scenario: fresh init writes the complete config

- **WHEN** `loomwright init` runs on a workspace without `factory.config.jsonc`
- **THEN** the file parses through `loadConfig` at `schemaVersion` 4 and contains every canonical block and comment

#### Scenario: re-running init completes an existing partial config

- **WHEN** an installed workspace has a committed schemaVersion 4 config with custom values, a comment and missing newer keys and `loomwright init` runs
- **THEN** the config gains the missing keys, defaults and comments with custom values and comments kept
- **AND** the init commit includes `factory.config.jsonc`

#### Scenario: init on a complete config is a no-op

- **WHEN** `loomwright init` runs twice on the same workspace
- **THEN** the second run leaves `factory.config.jsonc` byte-identical and makes no commit

### Requirement: init plan reports a pending config completion

`loomwright init --plan` SHALL print `would write factory.config.jsonc` whenever the config is new or completion changes the existing text, and SHALL write nothing.

#### Scenario: init plan reports a pending config completion

- **WHEN** `loomwright init --plan` runs on a workspace whose existing config is missing keys
- **THEN** stdout contains `would write factory.config.jsonc`
- **AND** the file on disk is unchanged

#### Scenario: init plan stays quiet for a complete config

- **WHEN** `loomwright init --plan` runs on a workspace whose config is already complete
- **THEN** stdout does not contain `would write factory.config.jsonc`
- **AND** the file on disk is unchanged

### Requirement: update completes the migrated config

`loomwright update` SHALL migrate `factory.config.jsonc` through pending `schemaVersion` steps and then complete the migrated text with `completeConfigText`. When the final text differs from the file on disk it SHALL add `factory.config.jsonc` to `touched` and report it as an `update` in the plan's changes; otherwise it SHALL keep it out of the plan. Completion SHALL run even when no migration applies.

#### Scenario: update completes a current config with no migration

- **WHEN** a workspace has a committed schemaVersion 4 config missing newer keys and `loomwright update` runs
- **THEN** the config gains the missing keys, defaults and comments with custom values and comments kept
- **AND** the update commit includes `factory.config.jsonc`

#### Scenario: migration and completion happen in one update

- **WHEN** `loomwright update` runs on an older snapshot config
- **THEN** pending migrations apply first, the config is then completed, and the migration list and custom comments are kept

#### Scenario: update on a complete config is a no-op

- **WHEN** `loomwright update` runs twice on a completed workspace
- **THEN** the second run leaves `factory.config.jsonc` byte-identical and prints `already up to date`

### Requirement: Update plan, dry-run and rollback cover the completed config

When completion or migration changes the config text, `planUpdate` SHALL include `factory.config.jsonc` in `touched` so `update` backs it up and `rollback` restores the exact previous bytes. `update --dry-run` SHALL report the config update and write nothing, and `--dry-run --json` SHALL include its path and `update` action without its text.

#### Scenario: dry-run reports the config update without writing

- **WHEN** `loomwright update --dry-run` runs on a workspace whose config would be completed
- **THEN** stdout contains `update: factory.config.jsonc` and the file is unchanged
- **AND** `--dry-run --json` lists `{ "path": "factory.config.jsonc", "action": "update" }` in `changes` and `factory.config.jsonc` in `touched` and contains no config text

#### Scenario: rollback restores the pre-update config

- **WHEN** `loomwright update` completes a config change and `loomwright rollback` runs
- **THEN** `factory.config.jsonc` is byte-identical to its content before the update

### Requirement: Schema version and migration list stay unchanged

Config completion SHALL NOT change `CONFIG_SCHEMA_VERSION`, add a migration, rename or remove a key, or change validation. `CONFIG_SCHEMA_VERSION` MUST stay `4` and `MIGRATIONS` MUST keep `1→2`, `2→3` and `3→4`. Inserted defaulted keys SHALL use the schema defaults from `packages/core/src/config/schema.ts`, a missing `$schema` SHALL get the canonical schema path, and completed configs SHALL load through `loadConfig`.

#### Scenario: schema and migration list are unchanged

- **WHEN** `CONFIG_SCHEMA_VERSION` and `MIGRATIONS` are read
- **THEN** the version is `4` and the migration pairs are `[1, 2]`, `[2, 3]` and `[3, 4]`

#### Scenario: inserted keys match schema defaults

- **WHEN** a partial config is completed and parsed through `loadConfig`
- **THEN** each inserted defaulted key equals the value `FactoryConfig.parse` produces for that key
- **AND** a config missing `$schema` gains `./.opencode/schemas/factory.config.schema.json`

### Requirement: Release changeset covers config completion

The change SHALL add `.changeset/render-complete-config.md` marking `@loomwright/cli` as `minor` with a summary of the complete config render and completion on `init` and `update`.

#### Scenario: the changeset records a minor bump

- **WHEN** `.changeset/render-complete-config.md` is read
- **THEN** its frontmatter contains `"@loomwright/cli": minor`
- **AND** its body mentions `factory.config.jsonc`, `init` and `update`

### Requirement: Security keys render and complete without migration

`renderInitialConfig` SHALL render `security.sandbox: "auto"`, `security.network: "allow"`
and `security.container.image: "loomwright/toolchains:latest"` with a comment naming the auto
order and explicit backends. `completeConfigText` SHALL add missing security keys to an
existing schemaVersion 4 config while keeping values and comments. `CONFIG_SCHEMA_VERSION`
MUST stay `4`, `MIGRATIONS` MUST stay unchanged, and the generated editor schema MUST carry
the enums and defaults.

#### Scenario: fresh render shows the security defaults and comment

- **WHEN** `renderInitialConfig` renders a detection
- **THEN** the parsed config has `security.sandbox` `"auto"`, `security.network` `"allow"` and `security.container.image` `"loomwright/toolchains:latest"`
- **AND** the `security` block has a `//` comment naming the auto order and explicit backends

#### Scenario: completion adds security keys to an older config

- **WHEN** `completeConfigText` receives a schemaVersion 4 config with `security: { sandbox: "off" }` and a comment
- **THEN** the result adds `network: "allow"` and `container: { image: "loomwright/toolchains:latest" }`
- **AND** the existing `sandbox: "off"` value and comments stay unchanged
- **AND** completing the result again changes nothing

#### Scenario: schema version, migrations and editor schema

- **WHEN** `CONFIG_SCHEMA_VERSION`, `MIGRATIONS` and the generated `.opencode/schemas/factory.config.schema.json` are inspected
- **THEN** the version is `4` and migrations remain `1→2`, `2→3` and `3→4`
- **AND** the schema carries the sandbox enum including `bubblewrap`, `docker`, `podman` and `macos`, the network enum and the container image default
