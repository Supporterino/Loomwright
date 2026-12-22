# readme-slimming Specification

## Purpose

TBD - created by archiving change slim-readme-into-docs. Update Purpose after archive.

## Requirements

### Requirement: README is a short landing page

`README.md` SHALL be a short landing page with the mark, `# Loomwright`, the tagline, the `Renamed from ai-factory` note, the `brand/BRAND.md` link, the CI badge, the summary, the docs-site link, the quickstart and a links table. It MUST NOT duplicate guide or reference sections such as Install, Layouts, The flow, Configuration reference, Updating, Troubleshooting, Development or Releasing.

#### Scenario: README keeps the landing content

- **WHEN** `README.md` is read
- **THEN** it contains `brand/icons/mark-on-light-512.png`, `# Loomwright`, `Spec in. Woven software out.`, `Renamed from ai-factory`, `brand/BRAND.md`, the CI badge for `https://github.com/Supporterino/Loomwright/actions/workflows/ci.yml` and the docs-site URL `https://supporterino.github.io/Loomwright/`
- **AND** it contains `bunx @loomwright/cli init`, `npx @loomwright/cli init`, `loomwright doctor`, `@loomwright/cli@<new> update`, `@loomwright/cli@<new> rollback` and `deprecated alias`
- **AND** it links `docs/guide/index.md`, `docs/cli.md`, `docs/architecture.md`, `docs/decisions/` and `CHANGELOG.md`

#### Scenario: README removes duplicated sections

- **WHEN** the headings of `README.md` are read
- **THEN** it has no `## Install`, `## Layouts`, `## The flow`, `## Watching and driving from the terminal`, `## Configuration reference`, `## Updating`, `## Ponytail`, `## Troubleshooting`, `## Adding a language profile`, `## Development` or `### Releasing` section
- **AND** the brand header stays within the first 15 lines

### Requirement: Troubleshooting page

`docs/guide/troubleshooting.md` SHALL hold the README Troubleshooting table, the logs and run-state line, a numbered procedure and a link to `../cli.md`. It SHALL preserve every symptom, fix, command, path and default from the README table.

#### Scenario: troubleshooting content moves

- **WHEN** `docs/guide/troubleshooting.md` is read
- **THEN** it contains the config schemaVersion, unavailable model, `no format gate`, `gate is not check-only`, spec changed after approval, stalled change, active-change crash, update conflict, Ponytail modified, pre-push hook, Tauri, sandbox `Operation not permitted`, gate-change, missing submodule, signing and graph re-read rows
- **AND** it contains `.factory/logs/<id>/`, `.factory/runs/<id>.json` and `../cli.md`

#### Scenario: troubleshooting page meets the guide rules

- **WHEN** `docs/guide/troubleshooting.md` is read
- **THEN** it has a numbered step matching `^1\. ` and links `../cli.md`
- **AND** it has no line starting with an `ai-factory` command and every relative link resolves

### Requirement: Development page

`docs/development.md` SHALL hold the README Development section: the commands, the package layout (`packages/protocol`, `packages/core`, `packages/cli`), the test-suite description, the manual E2E note and the CI description. It SHALL preserve every command, path and version fact.

#### Scenario: development content moves

- **WHEN** `docs/development.md` is read
- **THEN** it contains `bun install`, `bun run check`, `bun run build`, `bun run changeset`, `AI_FACTORY_E2E=1 bun test packages/cli/test/opencode-runtime.e2e.test.ts`, `bun scripts/e2e-transcript.ts single` and `packages/cli/dist/cli.js`
- **AND** it names `packages/protocol`, `packages/core`, `packages/cli`, `docs/e2e/` and ADR-0023
- **AND** it contains `Ubuntu and macOS`, `Node 20.3, 22 and 24` and `2.1.2 and 2.2.0`
- **AND** it has no backticked `src/` or `test/` path

### Requirement: Language profile page

`docs/adding-a-language-profile.md` SHALL hold the README "Adding a language profile" steps 1–7. It SHALL preserve every path, file name, command and fact, including `LANGUAGES`, `PROFILES`, `cacheEnv`, the citation comments and the test and changeset steps.

#### Scenario: language profile steps move

- **WHEN** `docs/adding-a-language-profile.md` is read
- **THEN** it contains steps for `LANGUAGES` in `packages/core/src/config/schema.ts`, detection in `packages/core/src/detect/languages.ts`, `templates/standards/<id>.md`, `PROFILES` in `packages/core/src/profiles/index.ts` and `cacheEnv` in `packages/core/src/gates/install.ts`
- **AND** it keeps `<!-- Sources: [key] Title — URL -->`, `## Summary`, `<!-- factory -->`, `packages/core/test/detect-units.test.ts`, `packages/core/test/gates-resolve.test.ts`, `bun run changeset`, `loomwright update` and `loomwright detect --apply`
- **AND** it has no backticked `src/` or `test/` path

### Requirement: Releasing page

`docs/releasing.md` SHALL start with `# Releasing`, hold the README Releasing intro and numbered steps 1–5, link `releasing-checklist.md`, and preserve `RELEASE_ENABLED`, ADR-0029, Node 24 and Node >=20.3.

#### Scenario: releasing content moves

- **WHEN** `docs/releasing.md` is read
- **THEN** it starts with `# Releasing` and contains `1. Create \`release/vX.Y.Z\``, `bun run release:version`, `packages/cli/CHANGELOG.md`, `packages/core/src/version.ts`, `bun run check` and `5. Merge the PR`
- **AND** it contains `releasing-checklist.md`, `RELEASE_ENABLED`, `ADR-0029`, `Node 24` and `Node >=20.3`
- **AND** it does not contain `after publishing 0.2.0`

### Requirement: Navigation and cross-links for moved pages

`zensical.toml` SHALL list `guide/troubleshooting.md` in Guide and `development.md`, `adding-a-language-profile.md` and `releasing.md` in Development. `docs/index.md` SHALL link the new pages, `docs/guide/index.md` SHALL link `troubleshooting.md`, and `docs/releasing-checklist.md` SHALL link `releasing.md#releasing`.

#### Scenario: nav and indexes link the moved pages

- **WHEN** `zensical.toml` is read
- **THEN** the Guide nav lists `guide/troubleshooting.md` after `guide/update.md`
- **AND** the Development nav lists `development.md`, `adding-a-language-profile.md` and `releasing.md` after `writing-style.md`
- **AND** every nav path exists under `docs/`

#### Scenario: landing page, guide index and checklist link the moved pages

- **WHEN** `docs/index.md`, `docs/guide/index.md` and `docs/releasing-checklist.md` are read
- **THEN** `docs/index.md` links `guide/troubleshooting.md`, `development.md`, `adding-a-language-profile.md` and `releasing.md`
- **AND** `docs/guide/index.md` links `troubleshooting.md`
- **AND** `docs/releasing-checklist.md` links `releasing.md#releasing` and not `../README.md#releasing`

### Requirement: Docs tests follow the slim README

`test/docs.test.ts` SHALL keep the README brand, header, badge, docs-site and landing-link assertions, and SHALL read the new and moved pages for the config, waiting-state, TUI, events, runtime, override-precedence, package-path and 2.x-floor assertions. It SHALL expect eight files under `docs/guide/`.

#### Scenario: docs tests repoint the moved assertions

- **WHEN** `test/docs.test.ts` is read
- **THEN** it keeps the README header, commands, badge and docs-site assertions
- **AND** it reads `docs/guide/configuration.md` for the config rows, docs/guide/troubleshooting.md for the doctor override row, `docs/guide/refinement-and-quick-tasks.md` for the waiting state, `docs/guide/change-flow.md` for `loomwright events`, `docs/tui.md` for the TUI facts, and `docs/development.md`, `docs/adding-a-language-profile.md` and `docs/releasing.md` for the package paths
- **AND** the guide-page check expects 8 pages and includes `docs/guide/troubleshooting.md` in the style and link loop

### Requirement: Release docs test follows the move

`test/rename-cleanup-docs.test.ts` SHALL read `docs/releasing.md` for the release-step assertions and `docs/releasing-checklist.md` for the checklist assertions, including the link `releasing.md#releasing`. The badge and old-URL assertions SHALL stay on `README.md`.

#### Scenario: release test reads the moved page

- **WHEN** `test/rename-cleanup-docs.test.ts` is read
- **THEN** its release assertions read `docs/releasing.md` and check `releasing-checklist.md`, `RELEASE_ENABLED`, `ADR-0029` and steps 1 and 5
- **AND** it asserts `docs/releasing-checklist.md` contains `releasing.md#releasing` and not `../README.md#releasing`
- **AND** its badge and old-URL assertions still read `README.md`

### Requirement: Docs-only move scope

The change SHALL edit `README.md`, `zensical.toml`, `docs/**` and the two docs test files only. It MUST NOT edit `docs/cli.md`, `docs/tui.md`, `docs/events.md`, `docs/deprecations.md`, `docs/runtime-adapters.md`, `docs/decisions/`, `ARCHITECTURE.md`, product source, package manifests or changesets.

#### Scenario: only docs, site config and tests change

- **WHEN** the change diff is read outside `openspec/changes/slim-readme-into-docs/` and `factory-records/`
- **THEN** it contains only `README.md`, `zensical.toml`, files under `docs/` and the two docs test files
- **AND** `docs/cli.md`, `docs/tui.md`, `docs/events.md`, `docs/deprecations.md`, `docs/runtime-adapters.md`, `docs/decisions/`, `ARCHITECTURE.md`, product source, package manifests and changesets have no diff
