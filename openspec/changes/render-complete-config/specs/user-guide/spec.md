## ADDED Requirements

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
