# Design — fix-task-commit-subjects

## Context

`packages/core/src/git/commit.ts` builds every task commit subject through
`conventionalSubject(title, type?, options)`. It normalizes whitespace and a trailing period,
lowercases the first character, picks a type from `TYPE_BY_VERB` (or the explicit `type`), adds a
repo scope when `commits.scopes` is true, and optionally adds a gitmoji. It never looks for a
type or area already present in the title and never limits the subject length. Review-fix tasks
are created with `findingTaskTitle(finding)` and store the structured `Finding` in
`TaskState.finding`; `implement.ts` commits every follow-up kind with type `"fix"`, so a review
fix becomes `fix: fix review finding (<path>:<line>): <text>`.

`commitTask` delegates to `commitAll`, which renders `-m subject -m trailers`. `commitPaths` and
`PendingCommit` / `readPendingCommit` carry only subject and trailers. Literal-subject callers
(pointers, reword, approve, finish, land, artifacts, sync, merge replay) must keep working.

## Decisions

1. **Config key is `commits.subjectMaxLength`, not `git.subjectMaxLength`.** The request names
   `git.subjectMaxLength` as an example; the config has a `commits` section holding `style`,
   `scopes` and `sign`, and no `git` section. Adding a new section for one key would split the
   commit settings. The key is an integer 20–200 defaulting to 72. It is optional with a default,
   so there is no `CONFIG_SCHEMA_VERSION` bump or migration; existing configs parse unchanged.
   `renderInitialConfig` includes it (`"commits": { "style": "conventional", "subjectMaxLength":
   72, "scopes": false }` — placing it before `scopes` keeps the existing test fragment
   `"scopes": false }` in `commit-signing-pause.test.ts` working), and the zod-derived JSON
   schema picks it up automatically. Rejected: a migration, since absence is a valid default.
2. **Subject parsing is one pure pipeline in `git/commit.ts`.** Clean the title (trim, collapse
   whitespace, strip a trailing period). If it starts with
   `<type>(<scope>)?:` where `<type>` is a known Conventional Commit type (`feat`, `fix`, `test`,
   `refactor`, `docs`, `chore`, `perf`, `ci`, `build`, matched case-insensitively and normalized
   lowercase), strip the prefix, remember its scope, and use its type unless the explicit `type`
   argument is supplied. Then, if no configured scope and no prefix scope is set, check the
   remaining text for `<area>: ` where `<area>` is `[A-Za-z0-9_][A-Za-z0-9_./-]*` followed by
   whitespace and text; that area becomes the scope and is removed. Configured scope always wins
   (and in the area-only case leaves the area in the text, because the area is only interpreted
   as a scope when no scope is configured). Remaining text is normalized with its first
   character lowercased, then the type/scope/emoji prefix is prepended. Rejected: treating any
   dash prefix as a scope (titles like `Add foo - bar` are not packages); rejected: keeping the
   title's type when an explicit `type` is passed (test/fix follow-up kinds are authoritative).
3. **Cap the assembled subject, including prefix and scope.** Build `prefix + text` and, when
   the combined length exceeds `subjectMaxLength` (default 72), keep the longest prefix of the
   text that fits ending at a word boundary; if the text has no space within the available
   length, hard-cut it at the limit. No ellipsis is added. Configured `subjectMaxLength` flows
   through `CommitStyle` (optional field, existing callers keep the default). A `conventionalCommit`
   helper returns `{ subject, body? }`; `conventionalSubject` returns just the subject.
4. **Body only when the subject was cut, plus review-fix findings always.** Keeping the normal
   short titles body-less avoids churn in existing history and tests. When a subject is cut, the
   full trimmed original title becomes a body paragraph. `message(subject, trailers, body?)`
   emits `-m subject -m body -m trailers` so trailers stay the final paragraph. `commitAll`,
   `commitPaths` and `commitTask` accept an optional body; literal callers pass none. The
   `PendingCommit` marker stores `body` only when present; `readPendingCommit` accepts old
   markers without it, and merge replay passes it back to `commitAll`.
5. **Review fixes use the structured finding.** Add a pure review-fix subject helper in
   `git/commit.ts` (taking `Finding` from `handoff/schema.ts` as a type): type `fix`, scope
   `finding.file` unless a configured scope wins (no scope when `file` is absent), text is the
   first sentence of the first line of `finding.problem` before the first `. ` or newline, trimmed
   of trailing periods and with the first character lowercased, then capped like any subject.
   The body is the full finding, using the existing `findingPack(finding)` formatting (already
   used for context packs: severity, what, problem, fix, impact, location) passed as the body to
   `commitTask`/`commitAll`. In `implement.ts`, a fix follow-up task with `task.finding` uses the
   finding subject and body; otherwise it falls back to the title-based `fix` subject (suite-fix,
   contract gate failures). `contracts.ts` `addFixTask` stores the normalized finding on the
   task for contract-review findings so those `contract-fix` tasks use the same subject. Batched
   test-finding tasks keep `finding = first`; their subject and body use that first finding
   while their title and pack keep all findings.
6. **Quick tasks use the same helpers.** `quick.ts` uses `conventionalCommit` with the configured
   style, scope and `subjectMaxLength`, and passes the body to `commitAll` when the subject was
   cut. Task state titles, events, prompts and reports keep the original full titles; only the
   git commit subject/body change.
7. **Documentation and release.** Update the README config row, add a subject-rules subsection
   in `docs/cli.md`, add ADR-0061 (`docs/decisions/0061-task-commit-subjects.md`) with its index
   row, extend the docs test key list, and add one changeset for `@loomwright/cli`. No template or
   plugin bundle change is needed.

## Contract changes

None configured. Internal surfaces that change:

- Config: new optional `commits.subjectMaxLength` (integer 20–200, default 72); no schema version
  bump.
- `packages/core/src/git/commit.ts`: `CommitStyle` gains optional `subjectMaxLength`; new pure
  helpers for conventional and review-fix subjects; `commitAll`, `commitPaths` and `commitTask`
  gain an optional trailing `body` parameter; `PendingCommit` gains optional `body`.
- Run state: unchanged (`TaskState.finding` already exists); contract-review `contract-fix` tasks
  now populate it when created from a finding.

## Risks

- **Long scopes and paths.** A deep finding path or long scope can make the prefix itself
  approach or exceed the limit; the cap then truncates the text to nothing or hard-cuts the
  prefix. Paths are not abbreviated in this change.
- **Batched test-finding tasks** commit with the first finding's path/clause and body even though
  the pack lists all findings. The task title remains the batch title in events and prompts.
- **Existing integration tests** that assert subjects or rendered config (quick, pipeline,
  review-loop, contract-gate, commit-signing-pause) are mostly outside the per-task unit tier;
  the task descriptions point at the files to run explicitly. Full titles are now capped at 72,
  so any test using a longer title would need updating.
- **Old pending markers** parse without a body and replay with subject/trailers only; work
  staged across a timeout before this change has no full-title body.
- **Plain titles with a colon** (for example `Note: ...`) are treated as an area scope by rule;
  this is the requested `<area>:` behaviour and can be narrowed later if it proves noisy.
