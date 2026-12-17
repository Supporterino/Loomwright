# fix-task-commit-subjects: done

The requester wants task commit subjects fixed so they stay readable in short log views: cap them at a configurable length (about 72 characters by default) at a word boundary and preserve the full title in the body; stop doubling Conventional Commit types when a title already starts with one; treat a leading `<area>:` prefix as the scope when no scope is configured; and make review-fix commits follow `fix(<path>): <first clause of finding>` with the full finding in the body.

## Branches (local only; nothing was pushed)

- loomwright: `change/fix-task-commit-subjects` at 022f44406c4b (11 commits)
- AI repo: `change/fix-task-commit-subjects` (archive commit 022f44406c4b)

## Tasks

- [x] 1.1 (loomwright, task): Add `commits.subjectMaxLength` to the config schema and rendered initial config
- [x] 1.2 (loomwright, task): Implement prefix-aware, area-scoped, capped commit subjects and review-fix subjects in `git/commit.ts`
- [x] 1.3 (loomwright, task): Add optional commit body plumbing to `commitAll`, `commitPaths`, `commitTask`, `message` and the pending-commit marker
- [x] 1.4 (loomwright, task): Wire capped subjects and bodies into task, quick and review-fix commits, and store findings on contract-review fix tasks
- [x] 1.5 (loomwright, task): Document the subject settings and rules, record ADR-0061 and add the changeset
- [x] fix-loomwright-1-1 (loomwright, review-fix): Fix review finding (packages/core/src/git/merge-queue.ts:100): Any cut task subject or review-fix finding committed in the normal parallel path that times out on the signer loses its 
- [x] fix-loomwright-1-2 (loomwright, review-fix): Fix review finding (packages/core/src/git/commit.ts:150): The Finding schema allows `file: ""` (optional string without min length). findingPack and findingTaskTitle treat empty 
- [x] fix-loomwright-1-3 (loomwright, review-fix): Fix review finding (packages/core/src/git/commit.ts:38): Area tokens starting with `.`, `/` or `-` are not recognized: `.github: update workflow` becomes `feat: .github: update  — 1 failed attempt
- [x] fix-loomwright-1-4 (loomwright, review-fix): Fix review finding (packages/cli/test/contract-gate.test.ts:252): The repo standard requires a test whose name mentions every scenario. Also the scenario's concrete WHEN case, a `suite-f
- [x] test-loomwright (loomwright, test): Ensure every scenario of loomwright has a test

## Spec

Archived as `openspec/changes/archive/2026-12-17-fix-task-commit-subjects`.

## Review findings

- review:loomwright: [nice] openspec/changes/fix-task-commit-subjects/design.md:35 The spec allows any token of letters, digits, _, ., / or -, and the code/tests accept .github:, /cmd: and -dash:, so the design contradicts the implemented and specified rule.
- review:loomwright: [nice] packages/core/src/git/commit.ts:266 No production caller passes the body to commitPaths or commitTask; only the newly added tests use those overrides. Review-fix bodies call commitAll directly and cut-title bodies use conventionalCommit's computed body.

## Risks and things not checked

- design: Shell and graphify were unavailable in this session (shell permission denied), so the design relies on the explorer findings and direct file reads rather than graph queries.
- design: A very long finding path or scope can make the prefix itself approach or exceed the limit; paths are not abbreviated and the extra text is cut instead.
- design: Batched test-finding review-fix tasks store only the first finding in `TaskState.finding`, so their commit subject/body use that first finding while the context pack lists all findings.
- design: Existing integration suites that assert subjects or rendered config are outside the per-task unit tier; tasks name the files to run explicitly, and placing `subjectMaxLength` before `scopes` in the rendered config avoids breaking the existing scopes-fragment replacement test.
- design: Titles that are plain prose plus a colon (for example `Note: ...`) are treated as an area scope by the requested `<area>:` rule.
- context-packs: Spec scenario 'The pending marker keeps the body across a timeout' and design decision 4 require pending-commit replay callers to forward `pending.body`. `packages/core/src/git/merge-queue.ts` (mergeTask replay) is not listed in any task's `touches`; task 1.3's pack flags this so the implementer can report it if blocked rather than silently editing outside scope. `packages/core/src/pipeline/implement.ts` serial replay is covered by task 1.4's touches.
- 1.1: Wiring the configured value into task, quick and review-fix commit subjects is out of scope (task 1.4).
- 1.2: Task 1.3 body plumbing (message/commitAll/commitPaths/commitTask/PendingCommit) and task 1.4 pipeline wiring (implement/quick/contracts and full finding bodies) were not touched, per task scope.
- 1.2: Existing tests use long titles or colon-prefixed quick titles; full suite passed, but future integration expectations should follow the new subject rules.
- 1.2: No changeset or docs were added; those belong to task 1.5.
- 1.3: pending-commit replay call sites in packages/core/src/git/merge-queue.ts::mergeTask and packages/core/src/pipeline/implement.ts still call commitAll(wt, pending.subject, pending.trailers) without pending.body; both files are outside this task's touches, so a marker with a body replayed through those paths will drop the body. The body-marker replay test therefore replays via commitAll directly rather than mergeTask. Needs a follow-up/scope decision (implement.ts is in task 1.4's touches; merge-queue.ts is in no task's touches).
- 1.4: packages/core/src/git/merge-queue.ts also replays pending commits but still calls commitAll(wt, pending.subject, pending.trailers) without pending.body; it is outside this task's allowed file scope, so a timed-out finding commit in non-serial task merge would replay without its body.
- 1.4: The no-finding fallback scenario is covered in contract-gate using a contract-fix task without a finding rather than a dedicated suite-fix test.
- 1.5: Did not run the full test suite, only test/docs.test.ts plus lint and typecheck; docs.test.ts passed all 52 tests.
- review:loomwright: Could not run the test suites because shell execution was denied in this review session; verification was by reading the diff, tests and callers.
- review:loomwright: The repo's checked-in rendered .opencode/schemas/factory.config.schema.json and factory.lock.json do not yet list subjectMaxLength; per the dogfooding note those update on the base branch with loomwright update, not on this change branch.
- review:loomwright: Assumed normal local workspace load; the changes add no network, concurrency or scale-sensitive work.
- fix-loomwright-1-1: Full bun run test suite not run; ran commit-signing.test.ts, format:check, lint and typecheck
- fix-loomwright-1-3: The previous post-rebase gate failed after 30s; the reported output was compacted without the failing test line and the failure did not reproduce after repeated full, unit-tier and concurrent test:affected runs. It appears transient, possibly a 30s test timeout in the unit tier.
- fix-loomwright-1-3: openspec/changes/fix-task-commit-subjects/design.md still writes the area token grammar without leading punctuation while spec.md allows it; left untouched as out of scope for this code finding.
- fix-loomwright-1-4: Did not run the full `bun run test` suite; ran the full-suite test file plus format, lint and typecheck.
- fix-loomwright-1-4: The new test writes a marker outside the repo (`../suite-passed`) to make the full-suite gate fail once; tests run unsandboxed per test/setup.ts.
- test-loomwright: Did not run the entire bun run test suite; only the 9 test files covering these scenarios and the listed static gates were run.

## Open questions

- 1.3: Should the pending-marker body forwarding in packages/core/src/git/merge-queue.ts and packages/core/src/pipeline/implement.ts be added to task 1.4 or a new task, since neither is currently in a task's touches for both files?

## Usage

Total: 21.63M tokens (20.01M cache read, 104.1k out) · cost n/a over 17 sessions.

| Agent | Tokens | Share | Cost |
|---|---|---|---|
| implementer-loomwright | 12.15M | 56% | cost n/a |
| architect | 3.98M | 18% | cost n/a |
| reviewer | 3.94M | 18% | cost n/a |
| explorer | 902.3k | 4% | cost n/a |
| tester | 648.7k | 3% | cost n/a |
| orchestrator | 8.0k | 0% | cost n/a |

| Task or step | Tokens | Share | Cost |
|---|---|---|---|
| fix-loomwright-1-3 | 5.69M | 26% | cost n/a |
| review:loomwright | 3.94M | 18% | cost n/a |
| 1.4 | 3.24M | 15% | cost n/a |
| design | 2.89M | 13% | cost n/a |
| context-packs | 1.10M | 5% | cost n/a |
| fix-loomwright-1-4 | 1.08M | 5% | cost n/a |
| explore:loomwright | 902.3k | 4% | cost n/a |
| 1.3 | 747.5k | 3% | cost n/a |
| test-loomwright | 648.7k | 3% | cost n/a |
| 1.2 | 613.3k | 3% | cost n/a |
| 1.5 | 271.3k | 1% | cost n/a |
| fix-loomwright-1-2 | 210.6k | 1% | cost n/a |
| 1.1 | 191.5k | 1% | cost n/a |
| fix-loomwright-1-1 | 108.1k | 0% | cost n/a |
| intake | 8.0k | 0% | cost n/a |

Top consumers: fix-loomwright-1-3 (5.69M), review:loomwright (3.94M), 1.4 (3.24M), design (2.89M), context-packs (1.10M).
Retry overhead: 5.55M tokens (26%).
Wasted re-reads of unchanged files: 34.
