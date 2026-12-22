# reference-pages Specification

## Purpose

TBD - created by archiving change rewrite-reference-pages-ste100. Update Purpose after archive.

## Requirements

### Requirement: Reference pages follow the STE style

The six reference pages (`docs/cli.md`, `docs/tui.md`, `docs/events.md`,
`docs/deprecations.md`, `docs/runtime-adapters.md` and `docs/bench/README.md`) SHALL follow
`docs/writing-style.md`: active voice, imperative numbered steps with one action each, short
sentences, present tense, condition before action and stable terms. Long paragraphs SHALL be
split.

#### Scenario: reference pages use the STE rules

- **WHEN** the six reference pages are read
- **THEN** long paragraphs are split into short sentences in active present tense
- **AND** procedures are numbered imperative steps with one action per step
- **AND** conditions come before actions and each concept keeps one term

### Requirement: CLI reference keeps its facts and test anchors

`docs/cli.md` SHALL keep every command synopsis, flag, config key, default, exit code, path,
table meaning, fenced example and link target unchanged. It SHALL keep every heading, line start
and exact phrase asserted by `test/docs.test.ts`, including the first paragraph, `## tui`,
`### Which file holds the task plan`, `### Operator commits on a change branch`,
`### Requests with backticks or quotes`, and no line starting `ai-factory `.

#### Scenario: CLI facts and anchors are preserved

- **WHEN** `docs/cli.md` is read
- **THEN** its command synopses, flags, config keys, defaults, exit codes, paths, tables, fenced examples and link targets are unchanged
- **AND** it keeps the headings, line starts and exact phrases asserted by `test/docs.test.ts`, and no line starts `ai-factory `
- **AND** `test/docs.test.ts` passes without weakening

### Requirement: TUI reference keeps keys, flags and test anchors

`docs/tui.md` SHALL keep every key-table row, flag, exit code, command, path, code fence and
link target unchanged. It SHALL keep every heading and exact phrase asserted by
`test/docs.test.ts`, including the `l`, `L` and `w` rows, the reword and landing text, the `q`
row and the follow-up list.

#### Scenario: TUI keys and anchors are preserved

- **WHEN** `docs/tui.md` is read
- **THEN** its key table, flags, exit codes, commands, paths, code fences and link targets are unchanged
- **AND** it keeps the headings and exact phrases asserted by `test/docs.test.ts`
- **AND** `test/docs.test.ts` passes without weakening

### Requirement: Event stream reference keeps its contract and test anchors

`docs/events.md` SHALL keep every topic, event name, payload field, table, JSON/JSONL fence,
path, command and link target unchanged. It SHALL keep every heading and exact phrase asserted
by `test/docs.test.ts`, including the sequence, redaction, inbox and waiting-state text.

#### Scenario: event stream facts and anchors are preserved

- **WHEN** `docs/events.md` is read
- **THEN** its topics, event names, payload fields, tables, code fences, paths, commands and link targets are unchanged
- **AND** it keeps the exact phrases asserted by `test/docs.test.ts`
- **AND** `test/docs.test.ts` passes without weakening

### Requirement: Deprecations reference keeps its table, warning and sections

`docs/deprecations.md` SHALL keep the surface/replacement table rows with `1.6.1` and `2.0.0`,
the warning code block, `LOOMWRIGHT_NO_DEPRECATION_WARNINGS=1`, the
`## Internal names kept for now` section and the ``## Remaining `ai-factory` references``
section with its `### Intentional` and `### Fixed` groups.

#### Scenario: deprecation rows and sections are preserved

- **WHEN** `docs/deprecations.md` is read
- **THEN** every surface row still names its replacement with `1.6.1` and `2.0.0`
- **AND** the warning block and suppression variable are unchanged
- **AND** the internal-name and remaining-reference sections keep their headings and groups
- **AND** `bun test test/rename-cleanup-docs.test.ts` passes without weakening

### Requirement: Runtime adapter guide keeps its terms and anchors

`docs/runtime-adapters.md` SHALL keep the terms and anchors asserted by `test/docs.test.ts`,
including `#capabilities`, `#ask`, `#model-id-parsing`, `StubRuntime`, `.opencode/agents`,
`.opencode/opencode.jsonc`, `plugin`, `standards`, `opencode-specific`, the lowercase
`generalis` word and the ADR 0063 link.

#### Scenario: runtime adapter terms and anchors are preserved

- **WHEN** `docs/runtime-adapters.md` is read
- **THEN** it contains the lifecycle, turns, cancellation, events, permission, MCP, skills, model-id parsing, listings, capabilities, availability, doctor, ask, registry, stub-testing and checklist terms
- **AND** it keeps the `#capabilities`, `#ask` and `#model-id-parsing` anchors and the ADR 0063 link
- **AND** `test/docs.test.ts` passes without weakening

### Requirement: Bench guide keeps commands, tables and links

`docs/bench/README.md` SHALL keep every command block, table, field name, default, exit-code
sentence, `.txt` rule, `--repeat 3` text, result path and link unchanged, including ADR 0060,
`.github/workflows/bench.yml`, `packages/core/test/bench/tasks/<id>/` and
`packages/core/test/bench/bench.config.jsonc`.

#### Scenario: bench commands, tables and links are preserved

- **WHEN** `docs/bench/README.md` is read
- **THEN** its command blocks, tables, field names, defaults, exit-code sentences and links are unchanged
- **AND** it contains `.txt`, `--repeat 3`, `docs/bench/<utc-date>-<suite>[-n].json` and `.md`, the bench workflow, ADR 0060, the task path and `bench.config.jsonc`
- **AND** `test/docs.test.ts` passes without weakening

### Requirement: Relative links between reference pages stay valid

The six reference pages SHALL keep every relative Markdown link target unchanged so links
between `docs/cli.md`, `docs/tui.md`, `docs/events.md`, `docs/deprecations.md`,
`docs/runtime-adapters.md`, `docs/bench/README.md` and the guide pages still resolve.

#### Scenario: relative links still resolve

- **WHEN** the six reference pages are read
- **THEN** every relative Markdown link target is unchanged from the pre-rewrite page
- **AND** each target resolves to an existing file in the workspace
- **AND** `zensical build --clean` succeeds

### Requirement: Scope is limited to the reference pages and their link test

The change SHALL edit only the six reference pages and add relative-link assertions plus the
scenario tests or tags for the other requirements to `test/docs.test.ts`; this test edit is in
scope. It SHALL NOT weaken existing assertions or edit
`README.md`, `docs/architecture.md`, `docs/plan.md`, `docs/guide/`, `docs/decisions/`,
`docs/research/`, `docs/audit/`, `docs/e2e/`, product source files, package manifests or
changesets.

#### Scenario: only the six reference pages and the docs test change

- **WHEN** the change diff is read
- **THEN** only `docs/cli.md`, `docs/tui.md`, `docs/events.md`, `docs/deprecations.md`, `docs/runtime-adapters.md`, `docs/bench/README.md` and `test/docs.test.ts` are modified
- **AND** no product source, package manifest or changeset file changes
- **AND** every existing assertion in `test/docs.test.ts` and `test/rename-cleanup-docs.test.ts` is unchanged
