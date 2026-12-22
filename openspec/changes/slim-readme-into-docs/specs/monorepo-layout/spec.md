## MODIFIED Requirements

### Requirement: Tests and documentation follow the packages

Tests SHALL live under `packages/core/test` or `packages/cli/test`; repo-level suites, `test/setup.ts`, `test/helpers.ts` and `test/fixtures/**` SHALL stay at the root; end-to-end fixtures stay shared. `docs/architecture.md`, `docs/cli.md`, `docs/plan.md`, `docs/development.md`, `docs/adding-a-language-profile.md`, `docs/releasing.md` and ADR-0043 SHALL use the new package paths. Historical material MUST keep its existing text.

#### Scenario: moved tests sit with their package

- **WHEN** the test tree is listed
- **THEN** `packages/core/test/` contains the engine tests, for example `tasks.test.ts` and `gates-resolve.test.ts`
- **AND** `packages/cli/test/` contains the command tests, for example `cli-usage.test.ts` and `completion.test.ts`
- **AND** every moved test reaches its own package through `../src/`; none imports the removed root `src/`

#### Scenario: shared fixtures and setup stay at the root

- **WHEN** the test tree is listed
- **THEN** `test/setup.ts`, `test/helpers.ts` and `test/fixtures/workspaces.ts` still exist at their root paths
- **AND** `bunfig.toml` still preloads `./test/setup.ts`
- **AND** the total number of tests is not lower than the baseline

#### Scenario: current-facing docs use the new paths

- **WHEN** `README.md`, `docs/architecture.md`, `docs/cli.md`, `docs/plan.md`, `docs/development.md`, `docs/adding-a-language-profile.md` and `docs/releasing.md` are read
- **THEN** they name `packages/core/src`, `packages/cli/src` and `packages/protocol` where they name source paths
- **AND** the `docs/development.md`, `docs/adding-a-language-profile.md` and `docs/releasing.md` paths and the `docs/architecture.md` "Where" column use the new paths
- **AND** the README brand header, the `docs/architecture.md` opening and the CLI reference's first paragraphs still pass their existing tests

#### Scenario: ADR-0043 records the layout and the rule

- **WHEN** `docs/decisions/0043-bun-workspaces.md` and the decisions index are read
- **THEN** the ADR is the next free number, records the package layout, the `cli → core → protocol` rule and the plugin placement, and uses the new package paths
- **AND** the index has a row for it
- **AND** the file does not contain the capitalised product name, so the historical scan stays valid

#### Scenario: historical material is untouched

- **WHEN** `docs/decisions/0042-fewer-git-processes.md`, `docs/e2e/single.md` and `test/fixtures/install-0.12.0.json` are read
- **THEN** their text is unchanged by this change
- **AND** historical material under `docs/decisions/`, `docs/research/`, `docs/e2e/`, `docs/audit/` and the `install-*.json` snapshots keeps its existing text
