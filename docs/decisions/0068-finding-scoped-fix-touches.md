# 0068 — Finding-scoped fix touches

## Context

Review-round fix tasks (`packages/core/src/pipeline/finish.ts::review`) and test-gap fix
tasks (`packages/core/src/pipeline/implement.ts::#testGaps`) were created with
`touches: ["**"]`, even though each finding names the file at fault. The scheduler
(`packages/core/src/scheduler/scheduler.ts` `#blockReason`) serialises every in-flight task
in one repo whose `touchesOverlap`, so each fix blocked its whole repo and fixes queued one
at a time behind unrelated files.

`touches` is also the implementer's edit scope (`packages/core/src/policy/scope.ts::checkEdit`):
an implementer may edit only files matching its `touches`; test files stay editable through
`testGlobs` regardless.

## Decision

- **Helper.** `findingTouches(findings)` in `packages/core/src/pipeline/prompts.ts` returns
  each finding's usable `file` first, then its usable `touches` entries in listed order,
  deduplicated, first-seen order. Findings can carry the optional `Finding.touches` field
  (`z.array(z.string()).optional()` in `packages/core/src/handoff/schema.ts`, added in this
  change).
- **Validation.** A usable path — a finding's `file` or any `touches` entry — is non-empty,
  not absolute (no leading `/`), contains no backslash and has no `..` path segment. Missing
  and unusable paths are ignored. This mirrors the `retry --add-touch` validation.
- **Fallback.** `findingTouches` returns `["**"]` only when no finding supplies a usable
  `file` or `touches` entry. It never throws and never returns `undefined`, so the previous
  broad scope is preserved.
- **Where it applies.** A review-round single source finding task gets
  `findingTouches([finding])`; the batched test-finding task gets the deduplicated union of
  its group's usable `file` and `touches` paths; test-gap `fix-<repo>-gap-<k>` tasks get
  `findingTouches([finding])`. Findings can now name extra files through `touches`, so a fix
  task's scope covers the finding's `file` plus its `touches` entries. `suite-<repo>-<round>`,
  `contract-fix` and `test-<repo>` tasks keep `["**"]`.
- **Protected and spec paths.** Not special-cased: spec findings are already filtered out
  before task creation, and the scope policy and DAG validation refuse protected paths.
- **Scheduler and overlap.** `globsOverlap` and `touchesOverlap` are unchanged: two literal
  paths overlap only when equal, and `["**"]` still overlaps every other touch. The invariant
  (never two in-flight tasks in one repo with overlapping touches) holds; fixes for
  different files can run concurrently.
- **Edit-scope consequence.** A fix task can now edit the finding's `file`, its `touches`
  entries and test files. If the real fix needs another source file, `checkEdit` refuses the
  edit and the agent stops `blocked` with its touches in the reason. The escape hatch remains
  `loomwright retry <id> --task <n> --add-touch <glob>`, which appends a glob to the failed
  task's touches and records it in task history (see
  `packages/cli/src/commands/state-commands.ts` and `retryTask` in `scheduler.ts`).
- **Schema change.** The handoff schema gains optional `Finding.touches`; there are still no
  run-state, event, config or contract schema changes.

## Consequences

- Fix tasks touching different files run in parallel; fixes touching the same file and
  fallback `["**"]` fixes still serialise.
- A cross-file fix needs one operator step (`retry --add-touch`) after the agent stops
  `blocked`.
- Existing runs load unchanged: tasks already created keep their stored `touches`.
