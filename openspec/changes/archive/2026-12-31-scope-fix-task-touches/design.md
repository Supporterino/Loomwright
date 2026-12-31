# Design: scope-fix-task-touches

## Context

Review-round fix tasks (`packages/core/src/pipeline/finish.ts::review`) and test-gap fix tasks
(`packages/core/src/pipeline/implement.ts::#testGaps`) are created with `touches: ["**"]`. The
scheduler serialises two in-flight tasks in the same repo when `touchesOverlap` says their
globs could match a common path (`scheduler.ts` `#blockReason`, `tasks/glob.ts`). So each fix
blocks its whole repo and fixes queue one at a time. `touches` is also the implementer's edit
scope (`policy/scope.ts::checkEdit`); test files stay editable through `testGlobs`.

## Decisions

1. **Helper location and shape.** Add `findingTouches(findings: readonly Finding[]): string[]`
   to `packages/core/src/pipeline/prompts.ts`, beside `findingTaskTitle` and `findingPack`
   (already imported by `finish.ts`, `implement.ts` and `contracts.ts`). It returns unique
   usable `file` values in first-seen order. A `file` is usable when it is non-empty, does not
   start with `/`, contains no backslash and has no `..` path segment — the same rules as
   `retry --add-touch` in `packages/cli/src/commands/state-commands.ts`. When no finding has a
   usable file it returns `["**"]`, preserving the current broad scope. *Rejected:* throwing or
   returning `undefined`; a finding without a path must still produce a task.

2. **Protected and spec paths.** The review path already filters spec findings before creating
   tasks (`isSpecPath`) and `findingTouches` does not special-case protected paths: the scope
   policy and `validateDag` already refuse them, and turning a protected path into `["**"]`
   would only broaden an unrelated scope. A literal `file` is used as a `touches` glob; ordinary
   paths need no escaping.

3. **Review-round tasks.** In `finish.ts`, each single source finding uses
   `findingTouches([first])`. The batched test-finding group uses `findingTouches(group)`, the
   deduplicated union of the group's usable files; the fallback `["**"]` applies only when the
   whole group has no usable file (a test finding always matched a test glob, so it normally
   has one). `suite-<repo>-<round>`, `contract-fix` and `test-<repo>` tasks keep `["**"]`.

4. **Test-gap tasks.** In `implement.ts::#testGaps`, each `fix-<repo>-gap-<k>` task sets
   `touches` to `findingTouches([finding])`. The gap filter already requires `file` to be
   defined, so the fallback covers only unusable paths.

5. **Scheduler unchanged.** Two literal file paths have `globsOverlap` true only when equal;
   `["**"]` still overlaps everything. So the scheduler and `globsOverlap`/`touchesOverlap` stay
   as they are, and the invariant (never two in-flight tasks in one repo with overlapping
   touches) holds. Tests prove different-file fixes run concurrently and same-file or fallback
   fixes wait.

6. **Edit-scope consequence and escape hatch.** A fix task may now edit only its finding's
   `file` (plus test files). If the real fix needs another source file, the implementer's edit
   is refused by `checkEdit` and the agent stops `blocked` with the touches in the reason. The
   existing escape hatch is `loomwright retry <id> --task <n> --add-touch <glob>`, which
   appends a glob to the failed task's touches without hand-editing state. ADR-0068 records
   this.

7. **No schema change.** `TaskState.touches` already persists any glob list, so existing runs
   load unchanged and no event or run-state schema changes. No config, contract or plugin
   change.

## Risks

- A finding that points at one file while the fix really belongs in another (or in several)
  now blocks the agent instead of silently widening scope. The operator resolves it with
  `retry --add-touch`; this is intentional but adds one manual step for cross-file fixes.
- Existing tests whose scripted fix implementer edits a synthetic `src/<task-id>.ts` file
  (for example `packages/cli/test/review-loop.test.ts`) become out of scope and must edit the
  finding's file instead.
- No `withinRepo: "serial"` or conflict-resolution behaviour is changed; same-file fixes
  still serialise through the scheduler.
