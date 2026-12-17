# Proposal: Fix task commit subjects

## Why

`conventionalSubject` (`packages/core/src/git/commit.ts`) turns the whole task title into the
commit subject. With the detailed titles that `tasks.md` uses, the history gets subjects of
hundreds of characters, doubled Conventional Commit prefixes (`docs: docs: …`) and ignored
package prefixes (`feat: oplock/kube: …` instead of `feat(oplock/kube): …`). Review-fix commits
repeat the length and doubled-`fix` problems. This breaks `git log --oneline`, GitHub's commit
list and changelog tooling.

## What Changes

- `conventionalSubject` strips a leading `<type>(<scope>)?:` for known Conventional Commit types
  and uses it as the type (unless an explicit type argument wins) and scope. A leading
  `<area>:` that is not a known type becomes the scope when no scope is configured.
- Task commit subjects are capped at a word boundary to `commits.subjectMaxLength`, a new
  optional config key with default 72 (integer, 20–200). Existing configs keep working; there
  is no schema-version bump or migration.
- When a subject is cut to fit the limit, the full task title is written as its own commit-body
  paragraph before the `Change-Id` and `Task` trailers. The pending-commit marker stores the
  body so a timed-out commit replays the same message. Quick task commits follow the same
  rules.
- Review-fix tasks with a stored `finding` commit as `fix(<path>): <first clause of the
  problem>`, capped like any task subject, with the full finding (what, problem, fix, impact,
  location) in the body. Contract-review findings store their finding too; follow-up fixes
  without one fall back to the title-based `fix` subject.
- Documentation: README config reference, `docs/cli.md` subject formatting rules, ADR-0061,
  the decisions index and a changeset.

## Capabilities

### New Capabilities

- `commit-subjects`: subject prefix and area-scope detection, the configurable word-boundary
  length cap, preserving the full title or finding in the commit body, and review-fix subjects
  derived from the stored finding.

### Modified Capabilities

- `documentation`: the commit subject configuration and formatting rules are documented.

## Impact

- **Repos:** `loomwright` only.
- **APIs:** `packages/core/src/git/commit.ts` keeps `conventionalSubject`, `commitAll`,
  `commitPaths` and `commitTask` compatible; `CommitStyle` gains optional `subjectMaxLength`,
  commit functions gain an optional body parameter, and new pure helpers build capped subjects
  and review-fix subjects. Literal-subject callers (pointers, reword, approve, land, artifacts,
  sync, merge replay) keep their behaviour.
- **Config:** new optional `commits.subjectMaxLength` (default 72). No `schemaVersion` bump and
  no migration; the generated JSON schema and rendered initial config pick it up.
- **Contracts:** none configured.
- **Data:** no run-state schema change; `TaskState.finding` already exists and contract-review
  fix tasks now populate it. The pending-commit marker gains an optional `body` field; old
  markers still parse.
- **Tests:** pure table tests for prefix, area scope, cap and review-fix subjects; commit and
  pending-marker body tests; quick, review-loop, contract-gate and docs integration tests.
- **Release:** a changeset for `@loomwright/cli`.
