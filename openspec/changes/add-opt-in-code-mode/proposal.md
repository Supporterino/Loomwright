## Why

opencode implements Code Mode through the `execute` tool (`@opencode/codemode`), which lets an agent call tools by writing one JavaScript program instead of issuing each tool call. Loomwright denies `execute` for every agent, so Code Mode is never available. This change adds an opt-in config switch that grants `execute` only to the agents that can use it safely, while leaving default permissions and rendered output unchanged.

## What Changes

- Add top-level `codeMode: { enabled: boolean }` (strict object, default `false`) to the config schema, the generated editor schema and the initial config renderer; no `schemaVersion` bump or migration.
- Extend the permission rule builders so enabled Code Mode appends an `execute` allow for built-in roles other than the orchestrator and for custom agents only with `web: true` and a non-orchestrator phase; disabled output stays exactly as today.
- Pass `config.codeMode.enabled` through `roleAccess` and `customAgentAccess` so rendered `.opencode/agents/*.md` frontmatter and pipeline `SessionSpec.permissions` allow `execute` together.
- Document the key and default in `README.md` (a bullet mention) and `docs/guide/configuration.md` (the configuration table row); `packages/cli/README.md` is a build copy of `README.md` made by `scripts/prepare-package.ts` and is not edited directly. Add ADR `0064-code-mode.md` with its index row, and add a minor changeset.
- Add tests for config defaults, validation and schema output, permission rules, rendered agents and session permissions, and the docs key list.

## Capabilities

### New Capabilities

- `code-mode`: opt-in `codeMode.enabled` switch and the `execute` permission rules for opencode Code Mode.

### Modified Capabilities

- `user-guide`: the configuration page key list includes `codeMode.enabled` with its default.

## Impact

- Repo: `loomwright`. No API, contract, event or data migration changes; `CONFIG_SCHEMA_VERSION` stays `4`.
- Default configs render the same `.opencode/agents/*.md` rules and pipeline session permissions as before. Enabled configs change the rendered permission rules on the next render or `loomwright update`.
- Plugin `tool.execute.before` guards, secret/path denies and `alwaysDeny` lists are unchanged.
- The opencode floor stays `>= 2.1.2 < 3.0.0`; no `OPENCODE_FEATURES` entry is added.
