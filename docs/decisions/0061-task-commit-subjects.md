# 0061 — Task commit subjects: prefix parsing, length cap and finding fixes

## Context

The Conventional Commit subject builder used the whole task title. Long task titles produced
hundreds-of-character subjects; titles that already carried a type or area prefix produced
doubled subjects such as `docs: docs:` or `feat: <area>:`; package prefixes were ignored; and
review-fix commits could be long or carry a doubled `fix` prefix.

## Decision

1. **One prefix-aware pipeline.** A single pure parsing pipeline strips a known Conventional
   Commit type/scope prefix. An explicit type wins, a configured scope wins, and an area or
   package prefix (`<area>: <text>`) becomes the scope when no scope is configured.
2. **Length cap.** The assembled subject, including type, emoji and scope, is capped at
   `commits.subjectMaxLength` (default `72`, integer 20–200) at a word boundary, with a single
   long token cut hard and no ellipsis. The full original title goes in the commit body when the
   subject is cut, and trailers remain last.
3. **Quick commits.** Quick task commits follow the same subject and body rules.
4. **Review-fix subjects.** A review-fix commit with a stored finding uses
   `fix(<path>): <first clause>`, with the finding's file path and the first sentence of the
   problem as the clause, and the full finding (severity, what, problem, fix, impact, location)
   in the commit body. A missing file omits the scope and a configured scope wins. A fix
   follow-up without a finding falls back to title-based `fix`.
5. **Replay and compatibility.** The pending-commit marker stores the optional body for replay.
   `commits.subjectMaxLength` is optional with default `72`: no schema-version bump or migration
   is needed, and existing configs and old pending markers keep working.

## Consequences

- History, logs and changelogs carry concise, consistent subjects that fit common tool limits.
- The full context is preserved in commit bodies when a subject is cut or a finding drives a
  review fix.
- Existing configs and old pending markers keep working; there are no protocol, event or
  run-state schema changes.
- Existing literal-subject callers (pointers, reword, approve, finish, land, artifacts, sync and
  merge replay) are unchanged.
