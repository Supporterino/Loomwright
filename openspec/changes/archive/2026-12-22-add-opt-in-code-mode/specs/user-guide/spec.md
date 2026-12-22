# user-guide Specification

## MODIFIED Requirements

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
