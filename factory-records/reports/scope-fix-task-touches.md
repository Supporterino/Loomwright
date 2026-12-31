# scope-fix-task-touches: done

Review-round fix tasks and test-gap fix tasks are currently created with touches: ["**"], which makes the scheduler serialize every fix in a repo. The requester wants each fix task's touches derived from its finding's file (a shared findingTouches helper with validation and a ["**"] fallback; the batched test-finding task gets the union of its group's files) so independent fixes can run in parallel while same-file fixes still wait. Add tests for per-finding touches and concurrent dispatch of different-file fixes, amend ADR-0019, add ADR-0068 with its README row, and add a changeset.

## Branches (local only; nothing was pushed)

- loomwright: `change/scope-fix-task-touches` at e66957827366 (9 commits)
- AI repo: `change/scope-fix-task-touches` (archive commit e66957827366)

## Tasks

- [x] 1.1 (loomwright, task): Add findingTouches helper and unit tests
- [x] 1.2 (loomwright, task): Use findingTouches for review-round fix tasks and the batched test-finding task
- [x] 1.3 (loomwright, task): Use findingTouches for test-gap fix tasks
- [x] 1.4 (loomwright, task): Extend review loop, batching and gap tests for per-finding touches and concurrent fixes
- [x] 1.5 (loomwright, task): Add scheduler test for concurrent different-file fixes and serial same-file fixes
- [x] 1.6 (loomwright, task): Amend ADR-0019, add ADR-0068 with its README row and a changeset
- [x] test-loomwright (loomwright, test): Ensure every scenario of loomwright has a test

## Spec

Archived as `openspec/changes/archive/2026-12-31-scope-fix-task-touches`.

## Risks and things not checked

- intake: No source code was read at intake; all file/line references in the request are taken as the requester's description.
- intake: touches also serves as the implementer's edit scope, so deriving narrower touches can cause out-of-scope blocks for files outside a finding; the request accepts this and asks the ADR to document the existing --add-touch escape hatch.
- design: A fix that truly needs another source file now stops blocked and needs loomwright retry --add-touch; recorded in ADR-0068 and design risks.
- design: Existing scripted fix fixtures (e.g. review-loop editing src/<task-id>.ts) will need updating to edit the finding's file, covered by task 1.4.
- design: Did not include docs/cli.md or docs/architecture.md because they do not state touches ** for review fixes and the request's docs scope is explicit.
- context-packs: Shell tool was denied in this session, so graph queries and file-size checks could not run; content was gathered by reading the referenced source, tests, ADRs, config and fixtures directly.
- context-packs: Context pack 1.1 uses a literal backslash example in markdown (src\a.ts) to mirror the spec; implementers should read it as the backslash character.
- 1.5: Did not run the full `bun run test` suite; only scheduler.test.ts plus typecheck, lint and format were run
- 1.1: Did not run the full suite (`bun run test`), only the affected unit tier as the task allows.
- 1.1: A changeset was not added since it is outside the task's touches.
- 1.6: ADR-0068 documents findingTouches as decided; implementation lives in sibling tasks, so the prose was written against the spec and current pipeline/scheduler code paths rather than a landed helper.
- 1.6: Docs tests assert key terms rather than full prose, so future wording drift in the ADR is only loosely guarded.
- 1.3: No changeset added; task 1.6 owns .changeset/finding-scoped-fix-touches.md.
- 1.3: Full `bun run test` passed (3043 pass, 34 skip).
- 1.4: Did not run the full suite (bun run test); ran the three targeted suites plus format:check, lint and typecheck.
- 1.4: The concurrency test relies on the scheduler dispatching two different-touch fix tasks in parallel; it passed locally with a 100ms delay.
- review:loomwright: Tests were not executed because shell execution of bun test was denied in this session; findings come from static review of the diff and surrounding code.
- review:loomwright: usableTouch treats only a leading '/' as absolute (matching retry --add-touch), so a Windows drive path like C:/x would pass although the spec wording says 'not absolute'.
- review:loomwright: The scripted pipeline concurrency test observes overlap through a fixed 100 ms delay; a slow runner with skewed worktree/install timing could make it flaky.
- test-loomwright: Did not run the full `bun run test` suite in this session; ran all directly affected suites plus format:check and lint.

## Usage

Total: 9.53M tokens (8.82M cache read, 46.9k out) · cost n/a over 12 sessions.

| Agent | Tokens | Share | Cost |
|---|---|---|---|
| implementer-loomwright | 3.31M | 35% | cost n/a |
| reviewer | 2.94M | 31% | cost n/a |
| architect | 2.32M | 24% | cost n/a |
| explorer | 679.3k | 7% | cost n/a |
| tester | 261.6k | 3% | cost n/a |
| orchestrator | 18.4k | 0% | cost n/a |

| Task or step | Tokens | Share | Cost |
|---|---|---|---|
| review:loomwright | 2.94M | 31% | cost n/a |
| context-packs | 1.21M | 13% | cost n/a |
| design | 1.11M | 12% | cost n/a |
| 1.2 | 1.04M | 11% | cost n/a |
| 1.4 | 1.03M | 11% | cost n/a |
| 1.6 | 692.0k | 7% | cost n/a |
| explore:loomwright | 679.3k | 7% | cost n/a |
| 1.3 | 322.8k | 3% | cost n/a |
| test-loomwright | 261.6k | 3% | cost n/a |
| 1.5 | 115.7k | 1% | cost n/a |
| 1.1 | 110.1k | 1% | cost n/a |
| intake | 18.4k | 0% | cost n/a |

Top consumers: review:loomwright (2.94M), context-packs (1.21M), design (1.11M), 1.2 (1.04M), 1.4 (1.03M).
Retry overhead: 0 tokens (0%).
Wasted re-reads of unchanged files: 19.
