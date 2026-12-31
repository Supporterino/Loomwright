# finding-scoped-fix-touches Specification

## Purpose

TBD - created by archiving change scope-fix-task-touches. Update Purpose after archive.

## Requirements

### Requirement: Finding touches derive from finding files
The factory SHALL provide `findingTouches(findings)` returning the unique repo-relative `file`
paths of the findings in first-seen order. A file is usable only when it is non-empty, not
absolute, contains no backslash and has no `..` segment; missing or unusable files MUST be
ignored. When no finding names a usable file, the function SHALL return `["**"]`.

#### Scenario: Two findings for different files return both paths
- **WHEN** `findingTouches` is called with findings whose `file` values are `src/a.ts` and `src/b.ts`
- **THEN** it returns `["src/a.ts", "src/b.ts"]`

#### Scenario: Duplicate and unusable files are filtered
- **WHEN** findings name `src/a.ts` twice, `/etc/passwd`, `src\\a.ts`, `src/../a.ts` and an empty string
- **THEN** it returns `["src/a.ts"]`

#### Scenario: No finding names a usable file
- **WHEN** `findingTouches` is called with findings that have no `file` or only unusable files
- **THEN** it returns `["**"]`

### Requirement: Review-round fix tasks use finding-scoped touches
A `fix-<repo>-<round>-<n>` task created from one non-test review finding SHALL set `touches`
to `findingTouches([finding])`. The batched task for a repo's test-file findings SHALL set
`touches` to `findingTouches(group)`, the deduplicated union of its group's usable files. A
finding with no usable file MUST yield `["**"]`.

#### Scenario: A review finding makes its file the touches
- **WHEN** a review of `app` returns a `must` finding with `file: "src/mul.ts"`
- **THEN** task `fix-app-1-1` has touches `["src/mul.ts"]` and its context pack is the finding

#### Scenario: A finding without a file falls back to all files
- **WHEN** a review of `app` returns a `must` finding with no `file`
- **THEN** task `fix-app-1-1` has touches `["**"]`

#### Scenario: A batched test-finding task lists the group's files
- **WHEN** a review of `app` returns test findings for `src/a.test.ts`, `src/b.test.ts` and `src/c.test.ts`
- **THEN** one task `fix-app-1-1` has touches `["src/a.test.ts", "src/b.test.ts", "src/c.test.ts"]`
- **AND** its context pack lists all three findings

#### Scenario: Mixed findings keep separate touches
- **WHEN** a review of `app` returns findings for `src/a.ts`, `src/b.test.ts` and `src/c.test.ts`
- **THEN** `fix-app-1-1` has touches `["src/a.ts"]`
- **AND** `fix-app-1-2` has touches `["src/b.test.ts", "src/c.test.ts"]`

### Requirement: Test-gap fix tasks carry their finding's file
Each `fix-<repo>-gap-<k>` task created from a test task's implementation-gap finding SHALL set
`touches` to `findingTouches([finding])`. When the finding has no usable file, the task's
`touches` MUST be `["**"]`.

#### Scenario: A gap finding scopes its fix task
- **WHEN** `test-app` reports a `must` gap finding with `file: "src/http/openapi.ts"`
- **THEN** task `fix-app-gap-1` has touches `["src/http/openapi.ts"]`

#### Scenario: A gap finding with an unusable file falls back to all files
- **WHEN** `test-app` reports a gap finding whose `file` is absolute, contains a backslash or has a `..` segment
- **THEN** task `fix-app-gap-1` has touches `["**"]`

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
`docs/decisions/0019-pipeline.md` SHALL state that review-fix and gap-fix tasks take `touches`
from their finding's usable `file` and fall back to `["**"]`. ADR-0068 SHALL record the helper,
its validation and fallback, the edit-scope consequence and `loomwright retry <id> --task <n>
--add-touch <glob>` as the escape hatch. `docs/decisions/README.md` SHALL list ADR-0068, and a
changeset SHALL be added.

#### Scenario: ADR-0068 is indexed and names the escape hatch
- **WHEN** `docs/decisions/README.md` and `docs/decisions/0068-finding-scoped-fix-touches.md` are read
- **THEN** the README has a row linking `0068-finding-scoped-fix-touches.md`
- **AND** the ADR names `findingTouches`, the `["**"]` fallback and `--add-touch`

#### Scenario: ADR-0019 and a changeset are amended
- **WHEN** `docs/decisions/0019-pipeline.md` and `.changeset/` are read
- **THEN** ADR-0019 states that fix tasks take their touches from the finding's file
- **AND** a changeset file for this change exists
