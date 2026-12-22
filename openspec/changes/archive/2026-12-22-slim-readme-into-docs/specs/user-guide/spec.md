## MODIFIED Requirements

### Requirement: Guide entry page

`docs/guide/index.md` SHALL give a one-page overview of Loomwright, name the audience (new users) and link with relative paths to `install.md`, `workspaces.md`, `change-flow.md`, `refinement-and-quick-tasks.md`, `configuration.md`, `update.md` and `troubleshooting.md`. It SHALL link to `../cli.md` for the command reference.

#### Scenario: the entry page links every guide page

- **WHEN** `docs/guide/index.md` is read
- **THEN** it links to `install.md`, `workspaces.md`, `change-flow.md`, `refinement-and-quick-tasks.md`, `configuration.md`, `update.md` and `troubleshooting.md` with relative links
- **AND** it names the audience and links to `../cli.md`

### Requirement: Configuration page lists every key and default

`docs/guide/configuration.md` SHALL list every `factory.config.jsonc` key with its default. The defaults SHALL match `packages/core/src/config/schema.ts`. It SHALL explain the JSONC editing and update rules: the editor schema at `.opencode/schemas/factory.config.schema.json`, comment-preserving `update` migrations and `unmanaged` files.

#### Scenario: every README key appears with its default

- **WHEN** `docs/guide/configuration.md` is read
- **THEN** it contains `$schema`, `schemaVersion`, `layout`, `repos[]`, `models.*`, `instructions.*`, `skills.*`, `mcp.roles.*`, `agents[]`, `routing[]`, `gates.*`, `contracts[]`, `commits.*`, `workflow.*`, `release.detect`, `parallel.*`, `runtime.*`, `tokens.*`, `addons.ponytail.*`, `logs.*`, `artifacts.*`, `graph.exclude`, `security.sandbox`, `websearch` and `unmanaged[]`
- **AND** it shows defaults such as `4`, `"conventional"`, `72`, `3`, `2`, `1`, `true`, `false`, `"report"`, `"opencode"`, `"auto"`, `"local"`, `14`, `60`, `8000` and `80`
- **AND** it names `.opencode/schemas/factory.config.schema.json` and `unmanaged`
- **AND** it states that `update` migrates the config while keeping comments and never touches `unmanaged` files

### Requirement: Configuration page covers keys the README table omits

`docs/guide/configuration.md` SHALL list `workflow.rewords` (default `false`), `commits.sign` (default `"inherit"`), `crossRepoArtifacts[]` (default `[]`), `openspec.nonBlockingWarnings` (default `[]`), `gates.extra[].cwd` (default `"."`) and `gates.extra[].repos` in its main keys table. It MUST NOT carry a note that the `README.md` table omits these keys.

#### Scenario: omitted keys are documented and the mismatch is noted

- **WHEN** `docs/guide/configuration.md` is read
- **THEN** the main keys table has rows for `workflow.rewords`, `commits.sign`, `crossRepoArtifacts[]`, `openspec.nonBlockingWarnings`, `gates.extra[].cwd` and `gates.extra[].repos` with their defaults
- **AND** the page does not say that the `README.md` configuration table omits these keys
