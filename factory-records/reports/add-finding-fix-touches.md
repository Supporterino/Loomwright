# add-finding-fix-touches: done

Review findings currently name only a primary location, so fix tasks are scoped to that one file and stall as blocked when the fix also needs a caller, shared type, docs or a generated bundle, requiring an operator to run retry --add-touch. The requester wants findings to carry an optional touches list (repo-relative paths or globs, validated like retry --add-touch) so the fix task receives every file to edit, with prompts and rendered handoff docs instructing reviewer and tester agents to list those files, existing findings without touches still working, the ** fallback kept, and tests, ADR/docs updates and a minor changeset covering it.

## Branches (local only; nothing was pushed)

- loomwright: `change/add-finding-fix-touches` at e8f8054d8d93 (12 commits)
- AI repo: `change/add-finding-fix-touches` (archive commit e8f8054d8d93)

## Tasks

- [x] 1.1 (loomwright, task): Add optional touches to the Finding handoff schema and schema tests
- [x] 1.2 (loomwright, task): Combine finding file and touches in findingTouches and update prompt wording
- [x] 1.3 (loomwright, task): Update reviewer, tester and handoff templates and render assertions
- [x] 1.4 (loomwright, task): Extend review-loop tests for multi-touch review findings
- [x] 1.5 (loomwright, task): Extend gap-finding tests for multi-touch gap findings
- [x] 1.6 (loomwright, task): Update ADR-0068, ADR-0019, docs tests and add a minor changeset
- [x] fix-loomwright-1-1 (loomwright, review-fix): Fix review finding (templates/agents/shared/handoff.md:20): The spec requirement and proposal say all three templates (reviewer, tester and shared handoff) must also tell agents to
- [x] fix-loomwright-1-2 (loomwright, review-fix): Fix review finding (packages/core/src/pipeline/prompts.ts:291): Unusable and duplicate entries that `findingTouches` drops (e.g. `src/../x.ts`, `""`, a duplicate of `file`) still appea
- [x] fix-loomwright-1-3 (loomwright, review-fix): Fix review finding (packages/core/test/render.test.ts:94): The new spec scenario is named 'Agent templates stay within the line limit', so no test name or `scenario:` tag cites th
- [x] test-loomwright (loomwright, test): Ensure every scenario of loomwright has a test

## Spec

Archived as `openspec/changes/archive/2027-01-02-add-finding-fix-touches`.

## Review findings

- review:loomwright: [nice] docs/decisions/0068-finding-scoped-fix-touches.md:21 An ADR is a permanent record; once the change lands and is archived, `this change` names nothing a later reader can identify.

## Risks and things not checked

- design: Agents may over-declare touches (widening edit scope or serialising fixes) or under-declare (still blocking until retry --add-touch); the escape hatch remains unchanged.
- design: Rendered .opencode/** files and the managed handoff schema are not edited on this branch; after landing run bun run build and loomwright update on the base branch.
- design: The empty-entry rule is kept in findingTouches; the retry CLI itself is unchanged.
- design: Task 1.3 adds rendered template assertions to packages/core/test/render.test.ts beyond the test files named in the request scope so the rendered handoff/role docs requirement has a test.
- context-packs: The `docs/decisions/0068-finding-scoped-fix-touches.md` edit must keep the existing test/docs.test.ts terms (`findingTouches`, `["**"]`, `--add-touch`, no `Loomwright`); pack 1.6 records this.
- context-packs: Pack 1.3 flags existing render.test.ts assertions (generic docs locations only, specific substrings in reviewer.md) that must continue to pass after the template wording changes.
- context-packs: No repository or graph queries were possible via shell (permission denied); target line numbers come from direct file reads and are hints only.
- 1.1: Did not add a changeset because .changeset/ is outside the task's touches globs.
- 1.1: Did not run the full `bun run test` integration suite or regenerate .opencode/factory.lock.json (forbidden/later tasks); ran the targeted suite, typecheck, lint, format:check and test:affected.
- 1.3: Did not run the full `bun run test` suite; only the isolated render suite and the test:affected unit tier were run.
- 1.3: No changeset added because changesets are outside this task's touches; repo convention requires one for templates/ changes when the change lands.
- 1.6: Code changes for Finding.touches and findingTouches are owned by sibling tasks 1.1 and 1.2 and were not present in this worktree; the ADR describes the intended behaviour per the task spec.
- 1.2: Did not run the full `bun run test` suite; only the targeted file and the affected unit tier were run.
- 1.2: No changeset added; this task touches packages/core, so the change may need one per repo conventions (outside this task's touches).
- 1.5: Full `bun run test` was not run; only the touched integration file, typecheck, lint, format check and test:affected were run.
- 1.4: No changeset added: task restricts edits to test files, and a release changeset lives outside that scope
- 1.4: The submodule describe block and sibling test-gap-findings suite were not touched (task 1.5)
- review:loomwright: Could not run bun test / typecheck / gates: shell calls were refused after the first two commands, so verification is read-only review of diff and code.
- review:loomwright: Workspace .opencode/schemas/handoff.schema.json and rendered agents are stale versus schema.ts/templates on this branch; the proposal states they are regenerated on the base branch after landing.
- fix-loomwright-1-3: Did not run the full `bun run test` suite; ran only the affected test file plus format/lint/typecheck.
- fix-loomwright-1-1: Did not run the full `bun run test` suite; ran format:check, lint, typecheck, packages/core/test/render.test.ts and test/docs.test.ts only.
- fix-loomwright-1-2: Ran targeted suites (prompts-env, review-loop), format, lint and typecheck; did not run the full bun run test suite.

## Usage

Total: 10.32M tokens (9.46M cache read, 60.4k out) · cost n/a over 16 sessions.

| Agent | Tokens | Share | Cost |
|---|---|---|---|
| reviewer | 4.17M | 40% | cost n/a |
| architect | 2.51M | 24% | cost n/a |
| implementer-loomwright | 1.95M | 19% | cost n/a |
| tester | 1.24M | 12% | cost n/a |
| explorer | 423.9k | 4% | cost n/a |
| orchestrator | 11.2k | 0% | cost n/a |

| Task or step | Tokens | Share | Cost |
|---|---|---|---|
| review:loomwright | 4.17M | 40% | cost n/a |
| design | 1.74M | 17% | cost n/a |
| test-loomwright | 1.24M | 12% | cost n/a |
| context-packs | 771.1k | 7% | cost n/a |
| 1.2 | 451.3k | 4% | cost n/a |
| explore:loomwright | 423.9k | 4% | cost n/a |
| 1.6 | 296.8k | 3% | cost n/a |
| 1.1 | 238.2k | 2% | cost n/a |
| fix-loomwright-1-1 | 233.8k | 2% | cost n/a |
| 1.3 | 193.6k | 2% | cost n/a |
| 1.4 | 160.8k | 2% | cost n/a |
| fix-loomwright-1-2 | 147.8k | 1% | cost n/a |
| 1.5 | 146.1k | 1% | cost n/a |
| fix-loomwright-1-3 | 83.8k | 1% | cost n/a |
| intake | 11.2k | 0% | cost n/a |

Top consumers: review:loomwright (4.17M), design (1.74M), test-loomwright (1.24M), context-packs (771.1k), 1.2 (451.3k).
Retry overhead: 0 tokens (0%).
Wasted re-reads of unchanged files: 26.
