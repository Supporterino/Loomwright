## ADDED Requirements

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
