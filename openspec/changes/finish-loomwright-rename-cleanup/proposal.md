## Why

The `ai-factory` -> Loomwright rename left old names behind. The README CI badge points at the old repository. The pre-push hook, the agent environment variable, several `AI_FACTORY_*` variables and the managed-block markers still use the old name. The `ai-factory` alias is called "deprecated", but no removal date is set and nothing warns users who still call it. The first-publish steps exist only as prose in the README, so nobody can publish without already knowing how. This change gives every old name a Loomwright replacement, announces that the old names go away in 2.0.0, migrates existing installs in place, and writes the release steps down as a checklist.

## What Changes

- README CI badge (image and link) points at the `Supporterino/Loomwright` `ci.yml` workflow.
- New `docs/deprecations.md`. Each deprecated surface gets one row: what it is, its replacement, the version that first deprecated it (`1.0.1`) and the version that removes it (`2.0.0`). The doc also lists the remaining `ai-factory` references, grouped as intentional or fixed.
- When the CLI is invoked as `ai-factory`, it prints one deprecation line to stderr naming `2.0.0`. Stdout and the exit code do not change. Setting `LOOMWRIGHT_NO_DEPRECATION_WARNINGS=1` suppresses the line.
- The agent marker variable becomes `LOOMWRIGHT_AGENT`. The factory sets both names, and the pre-push hook blocks when either one is set.
- The pre-push hook marker becomes `# loomwright-hook v1` and the chained hook becomes `pre-push.loomwright-chained`. `update` (and `init`) rewrite an old hook in place and rename the old chained file, so no duplicate is left.
- New names for the remaining variables:
  - `LOOMWRIGHT_GRAPH` and `LOOMWRIGHT_WORKSPACE`: the factory sets both the new and the old name; prompts and templates use the new name.
  - `LOOMWRIGHT_E2E`, `LOOMWRIGHT_STRESS`, `LOOMWRIGHT_<TOOL>_BIN`, `LOOMWRIGHT_COMMIT_TIMEOUT_MS` and `LOOMWRIGHT_DOCTOR_SIGN_TIMEOUT_MS`: the factory reads both names, and the new name wins when both are set.
- The shell policy protects `LOOMWRIGHT_*` exactly as it protects `AI_FACTORY_*`.
- New markers for blocks the factory writes:
  - Managed blocks (`AGENTS.md`, `.gitignore`), the clarification block in `questions.md` and the shell-completion block in rc files use `loomwright` markers.
  - When an existing old-marker block is found, it is rewritten in place, so no duplicate is left.
- Internal strings that nothing depends on are renamed: temp-dir prefixes, the atomic-write suffix, the push-blocking URL scheme, CI temp paths and code comments.
- The `repository.url`, `homepage` and `bugs.url` in both manifests point at `Supporterino/Loomwright`, so npm trusted publishing matches the repository. The manifests already contain these values, and `test/config.test.ts` asserts them. This change brings the `package-identity` spec in line and keeps the test as the guard.
- New `docs/releasing-checklist.md` with the first-publish steps in order. The README "Releasing" section links to it and gets shorter.
- New ADR for the deprecation policy, and a patch changeset that announces the deprecations and the 2.0.0 removal.
- Nothing is removed. The alias, the old variables and the old markers all keep working until 2.0.0.

## Capabilities

### New Capabilities

- `legacy-name-deprecation`: how old `ai-factory` names are deprecated, warned about, kept working and migrated until 2.0.0.
- `release-readiness`: the CI badge, the first-publish checklist, the README release section and the release changeset.

### Modified Capabilities

- `package-identity`: the "Package URLs stay unchanged for now" requirement is replaced by "Package URLs point at the Loomwright repository". Both `bin` entries stay.

## Impact

- Repo `loomwright` only.
- Code: `packages/core` (git hooks, runtime env, tools, signing, render, managed sync, clarify, shell policy), `packages/cli` (bin entry, completion), `templates/` (agent prompts and the plugin bundle).
- CI: `.github/workflows/e2e.yml` sets `LOOMWRIGHT_E2E`. The temp paths in `ci.yml` and `release.yml` are cosmetic changes.
- Data and migration:
  - Existing pre-push hooks, managed blocks, `questions.md` blocks and completion rc blocks are rewritten on the next `update`, `init`, clarification write or `completion install`.
  - Lock hashes follow the existing block-update rules (ADR-0014).
- Contracts: none configured. The env var names are a user-facing interface; old names stay valid until 2.0.0.
- Protected files are not edited (`AGENTS.md`, `.opencode/`, `factory.lock.json`, …). They pick up the new names after a manual `bun run build` and `loomwright update` on the base branch, which is listed as a manual follow-up.
