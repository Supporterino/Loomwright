# Tasks — render-complete-config

Core config rendering and completion first, then the `init` and `update` commands, then docs, changeset and docs assertions.

## 1. loomwright
- [x] 1.1 Render the canonical complete config with every schema block, nested default and explanatory comment in `renderInitialConfig`, keeping the header and existing single-line blocks; add tests in `test/config.test.ts`
  - repo: loomwright
  - deps: none
  - touches: packages/core/src/config/render.ts, test/config.test.ts
- [x] 1.2 Add comment-preserving `completeConfigText` and its `jsonc.ts` insert/comment helper: fill missing blocks, keys, nested defaults and missing canonical comments, preserve custom values, comments, order, arrays and `schemaVersion`, reject malformed JSONC or a missing `schemaVersion`, and stay idempotent; add tests in `test/config.test.ts`
  - repo: loomwright
  - deps: 1.1
  - touches: packages/core/src/config/render.ts, packages/core/src/config/jsonc.ts, test/config.test.ts
- [x] 1.3 Complete an existing `factory.config.jsonc` in `init` only when the text changes, keep `keepOpenspec` on first install, report `would write factory.config.jsonc` in `--plan` when new or completed, and add init tests for completion, plan, idempotency and preserved custom values/comments
  - repo: loomwright
  - deps: 1.2
  - touches: packages/cli/src/commands/init.ts, packages/cli/test/init.test.ts
- [x] 1.4 Complete the migrated config in `planUpdate`, add `factory.config.jsonc` to `changes`/`touched` when the text changes even with no migration, and add update tests for completion with and without migration, dry-run output, rollback and idempotency
  - repo: loomwright
  - deps: 1.2
  - touches: packages/core/src/update/update.ts, packages/cli/test/update.test.ts
- [x] 1.5 Update `docs/guide/configuration.md`, `docs/guide/update.md` and `docs/cli.md` for config completion, dry-run and rollback; add `.changeset/render-complete-config.md` with a minor `@loomwright/cli` bump; add the matching assertions in `test/docs.test.ts`
  - repo: loomwright
  - deps: 1.3, 1.4
  - touches: docs/guide/configuration.md, docs/guide/update.md, docs/cli.md, test/docs.test.ts, .changeset/render-complete-config.md
