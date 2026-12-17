# commit-subjects Specification

## Purpose

TBD - created by archiving change fix-task-commit-subjects. Update Purpose after archive.

## Requirements

### Requirement: Task commit subjects are capped at a word boundary
Every task, test, follow-up and quick commit subject SHALL be at most `commits.subjectMaxLength` characters (default 72), counting the type prefix, emoji and scope. A longer subject MUST keep the longest prefix of the title text that fits on a word boundary; when the text has no space within the limit, it MUST be cut at the limit. Subjects already within the limit MUST stay unchanged, and no ellipsis is added.

#### Scenario: Long task title is capped at the default 72 characters
- **WHEN** the title `Add the change file .changes/unreleased/Added-20260101-120000.yaml, mark request 27 done in docs/roadmap.md and update the docs/driver-matrix.md row` is turned into a subject with default options
- **THEN** the subject has at most 72 characters, starts with `feat: add `, and ends on a whole word from the title with no partial trailing word

#### Scenario: A custom limit is respected
- **WHEN** a title longer than 40 characters is turned into a subject with `{ subjectMaxLength: 40 }`
- **THEN** the subject has at most 40 characters and ends on a word boundary from the title

#### Scenario: A short title is unchanged
- **WHEN** the title is `Add health endpoint` with default options
- **THEN** the subject is `feat: add health endpoint`

#### Scenario: A single token longer than the limit is cut at the limit
- **WHEN** the title is `https://example.com/a-very-long-path` with `{ subjectMaxLength: 20 }`
- **THEN** the subject is at most 20 characters, starts with `feat: https://`, and has no trailing space

### Requirement: Leading Conventional Commit prefixes are not doubled
When a task title starts with `<type>:` or `<type>(<scope>):` for a known Conventional Commit type (`feat`, `fix`, `test`, `refactor`, `docs`, `chore`, `perf`, `ci`, `build`), `conventionalSubject` SHALL strip that prefix from the text and use its type. An explicit type argument MUST still win. The prefix scope MUST be used when no configured scope is supplied; a configured scope wins. Gitmoji and verb mapping keep working on the stripped text.

#### Scenario: A docs or chore title is not doubled
- **WHEN** the title is `docs: add the change file` or `chore: update lockfile`
- **THEN** the subjects are `docs: add the change file` and `chore: update lockfile`, with no repeated prefix

#### Scenario: A scoped prefix provides the scope
- **WHEN** the title is `fix(api): handle nil` with no configured scope, or with `{ scope: "backend" }`
- **THEN** the subjects are `fix(api): handle nil` and `fix(backend): handle nil`

#### Scenario: An explicit type argument overrides the title type
- **WHEN** `conventionalSubject("docs: update guide", "test")` is called
- **THEN** the subject is `test: update guide`

#### Scenario: Gitmoji style uses the detected type
- **WHEN** the title is `docs: add guide` with `{ style: "gitmoji" }`
- **THEN** the subject is `docs: 📝 add guide`

### Requirement: Leading package prefixes become scopes
When the title text starts with `<area>: <text>`, where `<area>` is a non-whitespace token of letters, digits, `_`, `.`, `/` or `-` that is not a known Conventional Commit type, and no configured scope is supplied, `conventionalSubject` SHALL use the area as the scope and remove the prefix from the subject text. A configured scope MUST win and leave the area in the text. The area is checked after a stripped type prefix too.

#### Scenario: Package path becomes the scope
- **WHEN** the titles are `oplock/kube: package doc` and `cmd/tarn: add lease` with no configured scope
- **THEN** the subjects are `feat(oplock/kube): package doc` and `feat(cmd/tarn): add lease`

#### Scenario: An area after a type prefix becomes the scope
- **WHEN** the title is `feat: cmd/tarn: add lease` with no configured scope
- **THEN** the subject is `feat(cmd/tarn): add lease`

#### Scenario: A configured scope wins and keeps the area in the text
- **WHEN** the title is `oplock/kube: package doc` with `{ scope: "backend" }`
- **THEN** the subject is `feat(backend): oplock/kube: package doc`

#### Scenario: Prose before a colon is not an area
- **WHEN** the title is `Update README: add the config key`
- **THEN** the subject is `feat: update README: add the config key`

#### Scenario: Area scope counts toward the length limit
- **WHEN** the title `oplock/kube: add the lease acquisition path with takeover, renewal and release handling` is turned into a subject with default options
- **THEN** the subject has at most 72 characters, starts with `feat(oplock/kube): `, and ends on a word boundary

### Requirement: Commit subject length is configurable
`factory.config.jsonc` SHALL accept optional `commits.subjectMaxLength`, an integer from 20 to 200 defaulting to 72. Existing configs without it MUST keep working with no `schemaVersion` bump or migration. The rendered initial config SHALL include the key, and the derived JSON schema SHALL expose it. Task, quick and review-fix subjects use the configured value.

#### Scenario: The default applies when the key is absent
- **WHEN** a config with no `commits` section is parsed
- **THEN** `commits.subjectMaxLength` is `72`

#### Scenario: A custom value is read
- **WHEN** a config sets `commits.subjectMaxLength` to `60`
- **THEN** the parsed value is `60`

#### Scenario: Out-of-range values are rejected
- **WHEN** `commits.subjectMaxLength` is `10`, `201` or `"72"`
- **THEN** config loading fails with a validation issue for `commits.subjectMaxLength`

#### Scenario: Rendered initial config includes the key
- **WHEN** `renderInitialConfig` renders a workspace config
- **THEN** the `commits` line contains `"subjectMaxLength": 72`

### Requirement: Task commit bodies preserve the full title
When a task commit subject is cut to fit the length limit, the commit body MUST contain the full task title as its own paragraph before the trailer block; `Change-Id` and `Task` trailers MUST remain the final paragraph. When the subject is not cut, no extra body paragraph is added. The pending-commit marker MUST keep the body so a timed-out commit replays the identical message. Quick task commits follow the same rule.

#### Scenario: A cut subject keeps the full title in the body
- **WHEN** `commitTask` commits a long title in a fixture repository
- **THEN** the commit subject is at most 72 characters and the body contains the full title before the `Change-Id:` and `Task:` trailer paragraph

#### Scenario: An uncut subject has no extra body
- **WHEN** `commitTask` commits the title `Add health endpoint`
- **THEN** the body is only the `Change-Id:` and `Task:` trailers

#### Scenario: The pending marker keeps the body across a timeout
- **WHEN** `commitAll` with a body times out on a hanging signer
- **THEN** `readPendingCommit` returns the subject, body and trailers, and replaying the marker after unlocking the signer creates a commit with the same subject and body

#### Scenario: A quick task caps its commit subject and keeps the full request
- **WHEN** `loomwright quick` is given a long task request
- **THEN** the quick commit subject is at most 72 characters on a word boundary and its body contains the full request

### Requirement: Review-fix commit subjects come from the finding
A fix follow-up task with a stored `finding` SHALL commit with the subject `fix(<path>): <first clause>`: `<path>` is `finding.file` (repo-relative), and `<first clause>` is the first sentence of the first line of `finding.problem` before the first `. ` or newline, trimmed of trailing periods with its first character lowercased. A missing file omits the scope; a configured scope wins. The subject is capped like any task subject.

#### Scenario: Finding path becomes the scope and first clause is used
- **WHEN** a `review-fix` commit uses a finding with `file: "src/mul.ts"` and `problem: "Multiplying by zero is not covered.\nExtra detail."`
- **THEN** the subject is `fix(src/mul.ts): multiplying by zero is not covered`

#### Scenario: A long finding clause is capped at a word boundary
- **WHEN** the finding `problem` is one long sentence over 100 characters
- **THEN** the subject has at most 72 characters, starts with `fix(src/mul.ts): `, and ends on a word boundary

#### Scenario: A finding without a file omits the scope
- **WHEN** a `review-fix` commit uses a finding with no `file`
- **THEN** the subject starts with `fix: ` and uses the first clause

#### Scenario: A configured scope wins over the finding path
- **WHEN** a `review-fix` commit uses a finding with `file: "src/mul.ts"` and `{ scope: "app" }`
- **THEN** the subject starts with `fix(app): `

#### Scenario: A contract review fix uses its finding
- **WHEN** a contract review produces a `contract-fix` task with a stored finding
- **THEN** its commit subject starts with `fix(<finding file>): `

#### Scenario: A follow-up fix without a finding falls back to the title
- **WHEN** a `suite-fix` task has title `Fix the full-suite failures in app` and no finding
- **THEN** the subject is `fix: fix the full-suite failures in app`

### Requirement: Review-fix commits keep the full finding in the body
A review-fix commit with a stored finding SHALL put the full finding in its commit body — severity, what the code does, problem, fix, impact and location — as a paragraph before the `Change-Id` and `Task` trailers. Fix follow-up tasks without a finding SHALL use the title-based `fix` subject and add a body only when the subject was cut.

#### Scenario: The full finding is in the commit body
- **WHEN** a review-loop fix commits from a finding with severity, file, line, what, problem, fix and impact
- **THEN** the commit body contains every finding field and the `Change-Id:` and `Task:` trailers remain the final paragraph
