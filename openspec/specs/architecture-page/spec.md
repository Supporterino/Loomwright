# architecture-page Specification

## Purpose

TBD - created by archiving change move-architecture-page. Update Purpose after archive.

## Requirements

### Requirement: Architecture page in the docs

`docs/architecture.md` SHALL hold the architecture content moved from root `ARCHITECTURE.md` and start with `# Architecture`. It SHALL keep the `## Components`, `### Files in a workspace`, `## Pipeline state machine`, `### Task state machine`, `## Enforcement matrix`, `## Git model`, `### Submodule worktree commands`, `## Agents and the runtime` and `## Updates` sections.

#### Scenario: the architecture page holds the moved content

- **WHEN** `docs/architecture.md` is read
- **THEN** it starts with `# Architecture`
- **AND** it contains the Components, workspace files, pipeline state machine, task state machine, Enforcement matrix, Git model, Submodule worktree commands, Agents and the runtime and Updates sections
- **AND** it contains the Components flowchart and the pipeline and task `stateDiagram-v2` diagrams

### Requirement: Architecture page writing style

`docs/architecture.md` SHALL follow `docs/writing-style.md`: active voice, present tense, short sentences, imperative steps with one action each, condition before action and one stable term per concept. The rewrite SHALL split long paragraphs and SHALL change prose only without changing a technical fact.

#### Scenario: the architecture page follows the STE rules

- **WHEN** `docs/architecture.md` is compared with `docs/writing-style.md`
- **THEN** its prose uses active voice, present tense and short sentences
- **AND** procedures are imperative steps with one action per step
- **AND** conditions come before actions and each concept keeps one term

### Requirement: Architecture facts are preserved

`docs/architecture.md` SHALL keep every technical fact, table row, command, path, Mermaid diagram source and state machine transition from the pre-move `ARCHITECTURE.md`. It MUST NOT update stale architecture claims or change the diagram structure or component boundaries in this change.

#### Scenario: technical facts and diagrams are preserved

- **WHEN** `docs/architecture.md` is compared with the pre-move `ARCHITECTURE.md`
- **THEN** every table row, command, path, Mermaid diagram source and state machine transition is unchanged except prose wording and the three relative link targets
- **AND** no stale architecture claim is updated and the diagram structure is unchanged

### Requirement: Architecture page relative links

`docs/architecture.md` SHALL rewrite the moved page's three links as docs-relative targets: `[docs/decisions/](decisions/)`, `[docs/cli.md](cli.md)` and `[CHANGELOG.md](../CHANGELOG.md)`. Every relative link target SHALL resolve to an existing path from `docs/`.

#### Scenario: the moved page links resolve

- **WHEN** the Markdown links in `docs/architecture.md` are resolved from `docs/`
- **THEN** they are `decisions/`, `cli.md` and `../CHANGELOG.md`
- **AND** each target exists

### Requirement: Architecture package anchors are preserved

`docs/architecture.md` SHALL keep `Loomwright is a CLI` in its first 5 lines, `subgraph cli[Loomwright CLI]`, `packages/cli/src/`, `packages/cli/dist/cli.js`, `packages/core/src/pipeline/`, `packages/core/src/plugin/entry.ts`, `packages/core/src/migrations/NNN-*.ts` and `cli → core → protocol`. It MUST NOT contain a backticked `src/` path.

#### Scenario: package paths and diagram label are preserved

- **WHEN** `docs/architecture.md` is read
- **THEN** its first 5 lines contain `Loomwright is a CLI` and the diagram contains `subgraph cli[Loomwright CLI]`
- **AND** it contains `packages/cli/src/`, `packages/cli/dist/cli.js`, `packages/core/src/pipeline/`, `packages/core/src/plugin/entry.ts`, `packages/core/src/migrations/NNN-*.ts` and `cli → core → protocol`
- **AND** it has no backticked `src/` path

### Requirement: Architecture event and plugin anchors are preserved

`docs/architecture.md` SHALL keep `.factory/events/`, `.factory/events/<id>.jsonl`, `.factory/commands/`, `live-driver`, `packages/core/src/events/` and `.opencode/plugins/factory.js`.

#### Scenario: event stream and plugin anchors are preserved

- **WHEN** `docs/architecture.md` is read
- **THEN** it contains `.factory/events/`, `.factory/events/<id>.jsonl`, `.factory/commands/`, `live-driver`, `packages/core/src/events/` and `.opencode/plugins/factory.js`

### Requirement: Root ARCHITECTURE.md redirects

Root `ARCHITECTURE.md` SHALL be a short redirect that links to `docs/architecture.md`. It MUST NOT carry the architecture content. Existing references to the root path SHALL resolve through the redirect.

#### Scenario: root ARCHITECTURE.md redirects to the docs page

- **WHEN** root `ARCHITECTURE.md` is read
- **THEN** it links to `docs/architecture.md`
- **AND** it does not contain the Components diagram
- **AND** `test/docs.test.ts` asserts the redirect target

### Requirement: README architecture link follows the slim rule

`README.md` SHALL link to `docs/architecture.md` when the README is already slim. When the README is not slim, the existing link to root `ARCHITECTURE.md` SHALL stay and SHALL resolve through the redirect.

#### Scenario: the README link follows the slim rule

- **WHEN** `README.md` and the presence of the root redirect are read
- **THEN** the README links to `docs/architecture.md` if it is slim and to `ARCHITECTURE.md` otherwise
- **AND** the linked target exists

### Requirement: Architecture change test coverage

`test/docs.test.ts` SHALL read `docs/architecture.md` for the architecture assertions and keep every existing assertion. README assertions that moved to a new docs page with the slim README SHALL be repointed to that page and named in the guard's retired list. The test SHALL check root `ARCHITECTURE.md` links `docs/architecture.md`, `architecture.md` in the Reference nav tokens and landing links, and the `docs/plan.md` `bun scripts/build-plugin.ts` assertion.

#### Scenario: docs tests cover the moved page and site nav

- **WHEN** `test/docs.test.ts` is read
- **THEN** its architecture content assertions read `docs/architecture.md`
- **AND** it asserts that root `ARCHITECTURE.md` links to `docs/architecture.md`
- **AND** the Reference nav token sequence and the landing page link list include `architecture.md`
- **AND** every previously existing assertion, including the `docs/plan.md` `bun scripts/build-plugin.ts` assertion, is present or, when its README target moved, repointed to the new docs page and named in the guard's retired list

### Requirement: Architecture move scope

The change SHALL edit `ARCHITECTURE.md`, `docs/architecture.md`, `zensical.toml`, `docs/index.md` and `test/docs.test.ts` only; `README.md` changes only under the slim-README link rule. It MUST NOT edit `docs/decisions/`, `docs/research/`, `docs/audit/`, `docs/e2e/`, `AGENTS.md`, `.opencode/`, product source, package manifests or changesets. Outside `openspec/changes/move-architecture-page/` and `factory-records/`, the diff SHALL contain only those edited files.

#### Scenario: only docs, site config and tests change

- **WHEN** the change diff is read
- **THEN** outside `openspec/changes/move-architecture-page/` and `factory-records/` it contains only `ARCHITECTURE.md`, `docs/architecture.md`, `zensical.toml`, `docs/index.md`, `test/docs.test.ts` and, if the slim rule applies, `README.md`
- **AND** no ADR, research, audit, E2E doc, `AGENTS.md`, `.opencode/`, source file, package manifest or changeset changes
