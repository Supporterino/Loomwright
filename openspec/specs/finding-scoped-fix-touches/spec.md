# finding-scoped-fix-touches Specification

## Purpose

TBD - created by archiving change scope-fix-task-touches. Update Purpose after archive.

## Requirements

### Requirement: Finding touches derive from finding files
The factory SHALL provide `findingTouches(findings)` returning usable repo-relative paths and
globs in first-seen order: each finding's `file` first, then its `touches` entries in listed
order, deduplicated. A path is usable only when non-empty, not absolute (no leading `/`),
contains no backslash and has no `..` segment; missing or unusable entries MUST be ignored.
When no finding names a usable path, the function SHALL return `["**"]`.

#### Scenario: Two findings for different files return both paths
- **WHEN** `findingTouches` is called with findings whose `file` values are `src/a.ts` and `src/b.ts`
- **THEN** it returns `["src/a.ts", "src/b.ts"]`

#### Scenario: Duplicate and unusable files are filtered
- **WHEN** findings name `src/a.ts` twice, `/etc/passwd`, `src\\a.ts`, `src/../a.ts` and an empty string
- **THEN** it returns `["src/a.ts"]`

#### Scenario: No finding names a usable file
- **WHEN** `findingTouches` is called with findings that have no `file` or only unusable files
- **THEN** it returns `["**"]`

#### Scenario: A finding's file and touches are combined in order
- **WHEN** a finding has `file: "src/a.ts"` and `touches: ["src/b.ts", "templates/plugin/factory-plugin.txt", "src/a.ts", "../escape.ts", "/abs.ts", "src\\bad.ts", ""]`
- **THEN** `findingTouches` returns `["src/a.ts", "src/b.ts", "templates/plugin/factory-plugin.txt"]`

#### Scenario: A finding with only usable touches returns those
- **WHEN** a finding has no usable `file` and `touches: ["src/a.ts", "/etc/passwd"]`
- **THEN** `findingTouches` returns `["src/a.ts"]`

#### Scenario: Batched findings merge touches without duplicates
- **WHEN** two findings have `file` values `src/a.ts` and `src/b.ts` and both list `touches: ["src/shared.ts"]`
- **THEN** `findingTouches` returns `["src/a.ts", "src/shared.ts", "src/b.ts"]`

### Requirement: Review-round fix tasks use finding-scoped touches
A `fix-<repo>-<round>-<n>` task created from one non-test review finding SHALL set `touches`
to `findingTouches([finding])`. The batched task for a repo's test-file findings SHALL set
`touches` to `findingTouches(group)`, the deduplicated union of its group's usable `file` and
`touches`. A finding with no usable file or touches MUST yield `["**"]`.

#### Scenario: A review finding makes its file the touches
- **WHEN** a review of `app` returns a `must` finding with `file: "src/mul.ts"`
- **THEN** task `fix-app-1-1` has touches `["src/mul.ts"]` and its context pack is the finding

#### Scenario: A finding without a file falls back to all files
- **WHEN** a review of `app` returns a `must` finding with no `file` and no usable `touches`
- **THEN** task `fix-app-1-1` has touches `["**"]`

#### Scenario: A batched test-finding task lists the group's files
- **WHEN** a review of `app` returns test findings for `src/a.test.ts`, `src/b.test.ts` and `src/c.test.ts`
- **THEN** one task `fix-app-1-1` has touches `["src/a.test.ts", "src/b.test.ts", "src/c.test.ts"]`
- **AND** its context pack lists all three findings

#### Scenario: Mixed findings keep separate touches
- **WHEN** a review of `app` returns findings for `src/a.ts`, `src/b.test.ts` and `src/c.test.ts`
- **THEN** `fix-app-1-1` has touches `["src/a.ts"]`
- **AND** `fix-app-1-2` has touches `["src/b.test.ts", "src/c.test.ts"]`

#### Scenario: A review finding with additional touches keeps all of them
- **WHEN** a review of `app` returns a `must` finding with `file: "src/a.ts"` and `touches: ["src/b.ts", "templates/plugin/factory-plugin.txt"]`
- **THEN** task `fix-app-1-1` has touches `["src/a.ts", "src/b.ts", "templates/plugin/factory-plugin.txt"]`
- **AND** its context pack lists the finding

#### Scenario: Duplicate and unusable touches are dropped from a review fix
- **WHEN** a review of `app` returns a finding with `file: "src/a.ts"` and `touches: ["src/a.ts", "src/../x.ts", ""]`
- **THEN** task `fix-app-1-1` has touches `["src/a.ts"]`

### Requirement: Test-gap fix tasks carry their finding's file
Each `fix-<repo>-gap-<k>` task created from a test task's implementation-gap finding SHALL set
`touches` to `findingTouches([finding])`, combining the finding's usable `file` and `touches`
entries. When the finding has no usable file or touches, the task's `touches` MUST be `["**"]`.

#### Scenario: A gap finding scopes its fix task
- **WHEN** `test-app` reports a `must` gap finding with `file: "src/http/openapi.ts"`
- **THEN** task `fix-app-gap-1` has touches `["src/http/openapi.ts"]`

#### Scenario: A gap finding with an unusable file falls back to all files
- **WHEN** `test-app` reports a gap finding whose `file` is absolute, contains a backslash or has a `..` segment and it has no usable `touches`
- **THEN** task `fix-app-gap-1` has touches `["**"]`

#### Scenario: A gap finding with additional touches scopes its fix task
- **WHEN** `test-app` reports a `must` gap finding with `file: "src/http/openapi.ts"` and `touches: ["src/handler.ts", "docs/cli.md"]`
- **THEN** task `fix-app-gap-1` has touches `["src/http/openapi.ts", "src/handler.ts", "docs/cli.md"]`

### Requirement: Different-file fixes run concurrently in one repo
Two pending tasks in one repo whose `touches` name different files SHALL run concurrently when
agent slots allow. Two tasks whose `touches` overlap MUST NOT be in flight together; the second
SHALL start only after the first merges. A `["**"]` fallback MUST still overlap every other
touch, and `touchesOverlap` and `globsOverlap` MUST NOT be weakened.

#### Scenario: Two fix tasks for different files start together
- **WHEN** a repo has pending tasks with touches `["src/a.ts"]` and `["src/b.ts"]`
- **THEN** both attempts start before either ends and both merge

#### Scenario: Fix tasks on the same file still wait
- **WHEN** a repo has two pending tasks with touches `["src/mul.ts"]`
- **THEN** the second starts only after the first merges

#### Scenario: A fallback touch still serialises
- **WHEN** one pending task has touches `["**"]` and another has touches `["src/a.ts"]`
- **THEN** they do not run concurrently

#### Scenario: The scripted pipeline dispatches different-file fixes concurrently
- **WHEN** a scripted run has a review round returning findings for `src/a.ts` and `src/b.ts` in repo `app`
- **THEN** both fix tasks run their implementer sessions concurrently and both merge

### Requirement: ADR-0068 and ADR-0019 record finding-scoped fix touches
`docs/decisions/0019-pipeline.md` SHALL state fix tasks take `touches` from usable `file` and
`touches`, falling back to `["**"]`. ADR-0068 SHALL record the optional `Finding.touches`
field, the helper, validation, fallback, edit-scope consequence and `retry --add-touch`.
`docs/decisions/README.md` SHALL list ADR-0068, `test/docs.test.ts` SHALL assert the update,
and a minor changeset SHALL be added.

#### Scenario: ADR-0068 is indexed and names the escape hatch
- **WHEN** `docs/decisions/README.md` and `docs/decisions/0068-finding-scoped-fix-touches.md` are read
- **THEN** the README has a row linking `0068-finding-scoped-fix-touches.md`
- **AND** the ADR names `findingTouches`, the `["**"]` fallback and `--add-touch`

#### Scenario: ADR-0068 records the finding touches field
- **WHEN** `docs/decisions/0068-finding-scoped-fix-touches.md` and `test/docs.test.ts` are read
- **THEN** the ADR names the optional `Finding.touches` field and `findingTouches` combining `file` and `touches`
- **AND** `test/docs.test.ts` asserts those terms

#### Scenario: ADR-0019 and a changeset are amended
- **WHEN** `docs/decisions/0019-pipeline.md` and `.changeset/` are read
- **THEN** ADR-0019 states fix tasks take touches from the finding's usable file and touches
- **AND** a changeset file for this change exists

### Requirement: Finding handoff schema accepts optional touches
`Finding` in `packages/core/src/handoff/schema.ts` SHALL accept an optional `touches` array of
strings naming repo-relative paths or globs. Findings without `touches` and existing handoffs
MUST still parse. `Finding.safeParse` MUST reject `touches` when it is not an array of strings;
`z.strictObject` SHALL keep rejecting unknown fields.

#### Scenario: A finding with touches parses
- **WHEN** `Finding.safeParse` receives a finding with `file: "src/a.ts"` and `touches: ["src/b.ts", "templates/plugin/factory-plugin.txt"]`
- **THEN** it succeeds and preserves the touches order

#### Scenario: A finding without touches still parses
- **WHEN** `Finding.safeParse` receives a finding without `touches`
- **THEN** it succeeds

#### Scenario: Non-string touches entries are rejected
- **WHEN** `Finding.safeParse` receives a finding whose `touches` is `[42]` or `"src/a.ts"`
- **THEN** it fails

### Requirement: Reviewer and tester prompts request full fix touches
`reviewPrompt` and `testerPrompt` in `packages/core/src/pipeline/prompts.ts` SHALL tell
reviewers and testers to list in a finding's `touches` every additional repo-relative path or
glob the fix must edit beyond `file`, including docs and generated files required by project
instructions. `findingPack` SHALL include `touches` when present. `file` SHALL remain the
primary location and first touch.

#### Scenario: Reviewer prompt asks for the additional files
- **WHEN** `reviewPrompt` is rendered
- **THEN** it asks for `touches` listing every additional file the fix must edit, including docs and generated files required by project instructions

#### Scenario: Tester prompt asks for the additional files
- **WHEN** `testerPrompt` is rendered
- **THEN** it asks for `touches` listing every additional file the fix must edit, including docs and generated files required by project instructions

#### Scenario: Finding pack lists additional touches
- **WHEN** `findingPack` is rendered for a finding with `file: "src/a.ts"` and `touches: ["src/b.ts"]`
- **THEN** the pack contains `src/b.ts`

### Requirement: Rendered role and handoff docs describe touches
`templates/agents/reviewer.md`, `templates/agents/tester.md` and
`templates/agents/shared/handoff.md` SHALL tell agents to list in a finding's `touches` every
additional file the fix must edit, including docs and generated files required by project
instructions. The handoff field description SHALL list `touches` as optional on findings. Each
template MUST stay at most 150 lines.

#### Scenario: Rendered reviewer and tester docs mention touches
- **WHEN** the workspace renders the reviewer and tester agent prompts
- **THEN** both tell the agent to list every additional file the fix must edit in `touches`, including docs and generated files required by project instructions

#### Scenario: Handoff docs describe the touches field
- **WHEN** the rendered shared handoff rules are read
- **THEN** the findings field description lists optional `touches`

#### Scenario: Agent templates stay within the line limit
- **WHEN** every template under `templates/agents/` is read
- **THEN** each file has at most 150 lines

### Requirement: Tests cover finding touches
`packages/core/test/prompts-env.test.ts` SHALL cover the union of `file` and `touches`,
deduplication and unusable entries. `packages/cli/test/review-loop.test.ts` SHALL cover a
review fix whose `touches` are `["src/a.ts", "src/b.ts", "templates/plugin/factory-plugin.txt"]`.
`packages/cli/test/test-gap-findings.test.ts` SHALL cover a gap finding with additional
touches.

#### Scenario: Helper tests cover union, dedupe and invalid entries
- **WHEN** `bun test packages/core/test/prompts-env.test.ts` runs
- **THEN** tests assert file-first union, deduplication and dropping of unusable entries

#### Scenario: Review loop test covers a multi-touch review fix
- **WHEN** `bun test packages/cli/test/review-loop.test.ts` runs
- **THEN** a review finding with file `src/a.ts` and touches `src/b.ts` and `templates/plugin/factory-plugin.txt` produces a fix task with those three touches in order

#### Scenario: Gap tests cover a multi-touch gap finding
- **WHEN** `bun test packages/cli/test/test-gap-findings.test.ts` runs
- **THEN** a gap finding with additional touches produces a fix task with the combined touches
