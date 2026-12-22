## Why

New schema keys (`crossRepoArtifacts`, `openspec`, nested `models` defaults, `commits.sign`) and explanatory comments never reach existing workspaces: `init` writes `factory.config.jsonc` only when it is absent, and `update` only runs `schemaVersion` migrations. Owners therefore never see optional blocks that already default silently. Both commands should render or complete the full config while preserving every custom value and comment.

## What Changes

- Extend `renderInitialConfig` in `packages/core/src/config/render.ts` to render one canonical full config with every schema block and default, including `crossRepoArtifacts`, `openspec.nonBlockingWarnings`, `instructions.workspace`/`repos`, nested `models` defaults and `commits.sign`, with a short `//` comment on every block that needs explanation (`parallel`, `tokens`, `addons`, `logs`, `runtime`, `crossRepoArtifacts`, `openspec`).
- Add `completeConfigText` in `packages/core/src/config/render.ts`. It takes existing JSONC text and inserts missing blocks, keys, nested defaults and canonical comments from the same canonical source using `packages/core/src/config/jsonc.ts`, keeping custom values, comments, order and array items.
- Make `init` complete an existing `factory.config.jsonc` on re-run, write it only when completion changes the text, and report `would write factory.config.jsonc` from `--plan` in that case.
- Make `update` complete the migrated config, add `factory.config.jsonc` to `touched` and the plan when the text changes (even with no migration), and cover it in `--dry-run` and `rollback`. Keep `schemaVersion` at `4` with no new migration.
- Add tests in `test/config.test.ts`, `packages/cli/test/init.test.ts`, `packages/cli/test/update.test.ts` and `test/docs.test.ts`; update `docs/guide/configuration.md`, `docs/guide/update.md` and `docs/cli.md`; add a minor changeset.

## Capabilities

### New Capabilities

- `config-completion`: canonical full config rendering, comment-preserving completion of existing JSONC, idempotency, `init`/`update` integration, touched/dry-run/rollback tracking, schema-version stability and the changeset.

### Modified Capabilities

- `user-guide`: the configuration and update pages explain config completion, comments, idempotency and rollback coverage.
- `documentation`: the CLI reference documents config completion for `init`, `update` and `rollback`, and the docs tests assert it.

## Impact

- Repo: `loomwright` only.
- APIs: new export `completeConfigText` from `packages/core/src/config/render.ts`; `UpdatePlan.changes`/`touched` and `formatPlan` report `factory.config.jsonc` as an `update` when its text changes; no new CLI flag or option.
- Config contract: `CONFIG_SCHEMA_VERSION` stays `4`; no schema, default or validation change and no new migration.
- Data: existing workspaces get missing keys, defaults and comments in `factory.config.jsonc` on the next `init` or `update`; existing custom values and comments stay unchanged. `update` backs up and `rollback` restores the config when it changes.
- Docs/tests: `test/config.test.ts`, `packages/cli/test/init.test.ts`, `packages/cli/test/update.test.ts`, `test/docs.test.ts`, `docs/guide/configuration.md`, `docs/guide/update.md`, `docs/cli.md` and `.changeset/render-complete-config.md`.
