# scope-fix-task-touches

## Why

Review-round fix tasks (`packages/core/src/pipeline/finish.ts`) and test-gap fix tasks
(`packages/core/src/pipeline/implement.ts`) are created with `touches: ["**"]`. The scheduler
serialises any two tasks in one repo whose touches overlap, so every fix blocks its whole repo
and fixes run one at a time. Deriving touches from the finding's `file` lets independent fixes
run in parallel while fixes on the same file still wait.

## What Changes

- Add `findingTouches(findings)` beside the other finding helpers in
  `packages/core/src/pipeline/prompts.ts`: the unique, validated repo-relative `file` paths, or
  `["**"]` when no finding names a usable file (missing, empty, absolute, backslash or a `..`
  segment).
- Use it for review-round fix tasks: one task per source finding gets its finding's file, and
  the batched test-finding task gets the union of its group's files, falling back to `["**"]`.
- Use it for each `fix-<repo>-gap-<k>` test-gap fix task.
- Keep the scheduler invariant and `globsOverlap`/`touchesOverlap` unchanged; tests prove
  different-file fixes run concurrently in one repo and same-file fixes still wait.
- Amend ADR-0019, add ADR-0068 with its README row, and add a changeset.

## Capabilities

### New Capabilities

- `finding-scoped-fix-touches`: finding-derived `touches` for review-round and test-gap fix
  tasks, the `["**"]` fallback, concurrent dispatch of different-file fixes and the documented
  escape hatch.

### Modified Capabilities

None.

## Impact

- Repo `loomwright` only: `packages/core/src/pipeline/prompts.ts`, `finish.ts`,
  `implement.ts`, their test suites (`packages/core/test/prompts-env.test.ts`,
  `packages/core/test/scheduler.test.ts`, `packages/cli/test/review-loop.test.ts`,
  `packages/cli/test/review-test-batching.test.ts`,
  `packages/cli/test/test-gap-findings.test.ts`), `docs/decisions/0019-pipeline.md`,
  `docs/decisions/0068-finding-scoped-fix-touches.md`, `docs/decisions/README.md` and a
  changeset.
- No run-state or event schema change; existing runs load unchanged. No config or contract
  change.
- `suite-<repo>-<round>`, `contract-fix` and `test-<repo>` tasks keep `touches: ["**"]`. The
  scheduler, `globsOverlap`, `touchesOverlap`, conflict resolution, `withinRepo: "serial"`,
  `quick.ts` and the plugin bundle are untouched.
