# Design — render-complete-config

## Context

`renderInitialConfig` builds the first `factory.config.jsonc` from detection, but several newer blocks and keys are absent from it (`crossRepoArtifacts`, `openspec`, nested `models` defaults, `commits.sign`, and some comments). `init` writes the config only when it is absent and `update` only applies `schemaVersion` migrations, so existing workspaces never receive those optional blocks or comments even though the schema defaults them. Completion must preserve every existing value, comment, key order and array item, and stay idempotent.

## Decisions

### D1: One canonical source in `packages/core/src/config/render.ts`

Define the canonical block metadata (key order, default value or detection-driven value builder, and explanatory comment) once in `render.ts`. `renderInitialConfig(detection)` uses it with detection values; `completeConfigText(text)` uses the same definitions with schema defaults. Labels for blocks whose values have no schema default (`$schema`) come from the same table.

Completion only inserts blocks and keys that are safe to default: schema-defaulted blocks/keys and `$schema`. It does not fabricate required input keys or optional keys without defaults (`schemaVersion`, `layout`, `repos`, flat `models` roles, `models.contractReviewer`, repo `defaultBranch`/`subPaths`, optional contract/agent fields). Input must be a JSON object with a numeric `schemaVersion`; malformed JSONC or a missing `schemaVersion` throws `ConfigError`.

Rejected alternative: make completion a new `schemaVersion` migration. That would force a version bump and rewrite configs at migration time, while optional defaults are already readable at v4; completion must also apply to current v4 configs that lack newer keys. Keep `CONFIG_SCHEMA_VERSION` at 4 and `MIGRATIONS` unchanged.

Rejected alternative: derive defaults by introspecting the Zod schema. Building and testing the canonical table against `FactoryConfig.parse` defaults is simpler and keeps the comments next to their values.

### D2: Comment-aware insertions through `jsonc.ts`

Add a small insert/comment helper to `packages/core/src/config/jsonc.ts` built on `jsonc-parser` (`parseTree`/`modify` and text edits), so missing keys and comment lines are inserted in place while untouched bytes stay identical. Never parse the whole file, deep-merge and call `JSON.stringify`.

Completion walks the canonical tree in order:

- Missing object block or key: insert default value before the parent's closing brace, carrying the canonical comment for a newly inserted top-level block.
- Existing object block: recurse to add missing nested defaults, leaving existing siblings alone.
- Existing block whose canonical comment is absent: insert the comment beside the block, keeping custom comments; skip if the canonical comment line is already present so a second run is a no-op.
- Existing arrays and array items: leave untouched; a missing array gets its schema-default array.

Rejected alternative: repeated `setJsonc` calls only. `modify` inserts values but cannot attach comments, and setting a whole block would replace custom content.

### D3: `init` completes existing configs

Load the existing text (`loadConfig(root).text`), run `completeConfigText`, and write only when the text differs. The `keepOpenspec` first-install path still sets `unmanaged` on the fresh rendered text. `init --plan` reports `would write factory.config.jsonc` when the config is new or completion changes it; it writes nothing. The existing install commit already includes `factory.config.jsonc` in `INSTALL_PATHS`, so a completion commit needs no new path. `init` does not migrate `schemaVersion`; an older config keeps its version until `update`.

### D4: `update` completes after migration and tracks the config

In `planUpdate`, compute `finalText = completeConfigText(migration.text)` and parse the config from it. When `finalText !== original`, add a synthetic `{ path: CONFIG_FILE, action: "update" }` to `changes`; `touched` derives from `changes`, so `factory.config.jsonc` joins `touched`, backup, and rollback. `formatPlan` and `--dry-run` therefore show `update: factory.config.jsonc`, and `--dry-run --json` already masks `configText` and lists change paths/actions. The CLI already writes `plan.configText` and backups `plan.touched`; on an unchanged config the bytes are identical and `commitInstall` makes no commit, so the no-op path stays clean.

### D5: Docs and changeset

Document the behavior in the configuration guide, update guide and CLI reference, extend `test/docs.test.ts`, and ship a `minor` changeset (new user-visible behavior on `init`/`update`, no schema change).

## Contract changes

None. No config schema, default, validation, CLI option, event or Helm contract changes. The only new export is `completeConfigText` from the core config render module; `UpdatePlan` keeps its shape, with config changes reported through existing `changes`/`touched`.

## Risks

- Completion may insert a large block of defaulted keys on the first `update` of an old workspace. That is the intended one-time diff; custom values and comments stay intact.
- Comment insertion must match indentation and not move existing lines; tests should assert presence and idempotency rather than brittle full-file formatting beyond stable one-line assertions.
- `init` on a pre-v4 config preserves `schemaVersion` and only completes keys; `loadConfig` accepts v2–v4, and `update` performs the migration to 4.
- Existing tests in `packages/core/test/runtime-config.test.ts` and `context-v3.test.ts` assert exact one-line `runtime`/`workflow`/`commits` fragments; keep those blocks single-line where they are today.
- No new test files are planned, so `test/timings.json` needs no refresh.
