# require-docs-updates-in-agents: done

The requester wants the factory's agent instructions to require documentation upkeep for user-visible changes: a new rule in the rendered AGENTS.md workspace block, a docs-update duty in the implementer prompt (blocking with named files when the needed docs lie outside the task's touches), a documentation check in the reviewer prompt, and an architect task rule to include matching docs files in touches. Unit assertions should prove the rendered block and prompts contain the rule, and a patch changeset for @loomwright/cli should accompany the change. Rendered .opencode/ files and AGENTS.md stay untouched; after landing, a human runs `bun run build` and `loomwright update` to regenerate them.

## Branches (local only; nothing was pushed)

- loomwright: `change/require-docs-updates-in-agents` at 216e71e611a3 (11 commits)
- AI repo: `change/require-docs-updates-in-agents` (archive commit 216e71e611a3)

## Tasks

- [x] 1.1 (loomwright, task): Add the documentation-upkeep rules: in `packages/core/src/render/workspace.ts` `renderAgentsMd`, add a bullet under "Rules for every agent" that a user-visible change updates the matching `README.md` or `docs/` page in the same change; in `templates/agents/implementer.md`, require updating matching docs files inside the task's `touches` for changes to commands, flags, config keys, setup or behaviour, and stopping with `status: "blocked"` naming the files when docs lie outside `touches`; in `templates/agents/reviewer.md`, add a check that a user-visible change leaves the matching README or docs page updated and that stale docs are a finding with the file path; in `templates/agents/architect.md`, require changes affecting user-visible behaviour to include matching docs files in the relevant task's `touches`; keep wording generic and each template at or below 150 lines; add assertions in `packages/core/test/render.test.ts` named after the spec scenarios for the rendered `AGENTS.md` block and implementer, reviewer and architect prompts; run `bun test packages/core/test/render.test.ts`, `bun run typecheck`, `bun run lint` and `bun run format:check`
- [x] 1.2 (loomwright, task): Add a patch changeset for `@loomwright/cli` under `.changeset/` summarizing the documentation-upkeep agent rules, with `"@loomwright/cli": patch` in its frontmatter
- [x] 1.3 (loomwright, task): Update the change-report scenario test in `test/docs.test.ts` to assert that task 1.2 in `tasks.md` instructs its handoff `risks` to name the post-landing follow-up (`bun run build` and `loomwright update` on the base branch to regenerate `.opencode/agents/*.md` and the `AGENTS.md` block), instead of only checking `design.md` wording; keep the scenario test name
- [x] fix-loomwright-1-1 (loomwright, review-fix): Fix review finding (packages/core/test/render.test.ts:84): The spec says every `.md` file under `templates/agents/` stays at or below 150 lines; `templates/agents/shared/*.md` is 
- [x] test-loomwright (loomwright, test): Ensure every scenario of loomwright has a test
- [x] fix-loomwright-2-1 (loomwright, review-fix): Fix review finding (test/docs.test.ts:1085): Task 1.2's own edits are uncommitted when its per-task testAffected gate runs (test/docs.test.ts is in the unit tier at 
- [x] fix-loomwright-3-1 (loomwright, review-fix): Fix review finding (test/docs.test.ts:1091): The mandated post-landing `bun run build` + `loomwright update` edits AGENTS.md and .opencode/agents/*.md in the working

## Spec

Archived as `openspec/changes/archive/2026-12-22-require-docs-updates-in-agents`.

## Review findings

- review:loomwright: [nice] packages/core/test/render.test.ts:246 Any harmless reorder or insertion in the 'Rules for every agent' list breaks the test even when the required docs bullet is still present.

## Risks and things not checked

- intake: Protected files AGENTS.md and .opencode/ must not be edited by the implementation; regenerating them is a documented human follow-up on the base branch.
- intake: Template prompts must stay within the 150-line limit and the plugin bundle may change if templates are embedded, so build/plugin checks should be re-run.
- design: Checked-in `.opencode/agents/*.md` and the managed `AGENTS.md` block keep the old text until a human runs `bun run build` and then `loomwright update` on the base branch after landing; the change report must name this follow-up.
- design: Adding a bullet changes the rendered `AGENTS.md` block body, so existing update/merge and rebrand tests should be verified by the full suite.
- design: The task 1.1 title is intentionally detailed; the implementer must keep the prompt rules generic and preserve the 150-line template limit.
- design: No new config keys, contracts, CLI flags or plugin bundle changes are in scope.
- context-packs: ChangeDir resolution in the existing test supports both active and archived change paths; the updated test should read tasks.md from that same resolved directory.
- 1.2: Human follow-up after landing: run `bun run build` and `loomwright update` on the base branch to regenerate `.opencode/agents/*.md` and the managed `AGENTS.md` block.
- 1.2: Did not run the full test suite; ran the targeted changeset test plus format, lint and typecheck.
- 1.1: Human follow-up after landing: run `bun run build` and `loomwright update` on the base branch to regenerate `.opencode/agents/*.md` and the managed `AGENTS.md` block.
- 1.1: No `.changeset/` file was added because it lies outside this task's touches; the spec's changeset requirement needs a separate task or human action.
- 1.1: Did not run the full `bun run test` suite; only the requested render test, typecheck, lint and format check were run.
- review:loomwright: Shell access was denied, so I could not run `git diff 443fbc7..change/require-docs-updates-in-agents` or the test suite directly; I verified the files and history via read tools and the factory run record.
- review:loomwright: The existing test/docs.test.ts protected-files check intentionally inspects only committed base..tip paths, so uncommitted protected-path edits in a task worktree are not caught until commit.
- test-loomwright: Human follow-up after landing: run `bun run build` and `loomwright update` on the base branch to regenerate `.opencode/agents/*.md` and the managed `AGENTS.md` block.
- test-loomwright: The final change report is generated after the test gate, so the follow-up scenario test asserts the change's design record rather than a live report file.
- 1.3: The test finds task 1.2 by its `- [ ] 1.2 ` line prefix; if tasks.md is archived with a checked box (`- [x]`) the regex `/^- \[.\] 1\.2 /` still matches.
- 1.3: Did not run the full suite or integration tier; only `bun test test/docs.test.ts`, typecheck, lint and format:check were run and all passed.
- fix-loomwright-2-1: Porcelain status parsing splits rename entries on ' -> '; quoted paths with unusual characters or paths containing newlines are not handled, which is acceptable for this repo's file layout.
- fix-loomwright-3-1: Uncommitted edits to protected paths are no longer caught by this test; it verifies the committed change only.
- fix-loomwright-3-1: Did not run the full `bun run test` suite; ran the targeted docs suite plus format, lint and typecheck gates.

## Usage

Total: 14.60M tokens (13.44M cache read, 60.7k out) · cost n/a over 18 sessions.

| Agent | Tokens | Share | Cost |
|---|---|---|---|
| reviewer | 9.83M | 67% | cost n/a |
| tester | 2.05M | 14% | cost n/a |
| implementer-loomwright | 1.32M | 9% | cost n/a |
| architect | 1.14M | 8% | cost n/a |
| explorer | 255.7k | 2% | cost n/a |
| orchestrator | 8.3k | 0% | cost n/a |

| Task or step | Tokens | Share | Cost |
|---|---|---|---|
| review:loomwright | 9.83M | 67% | cost n/a |
| test-loomwright | 2.05M | 14% | cost n/a |
| design | 416.8k | 3% | cost n/a |
| 1.1 | 381.3k | 3% | cost n/a |
| reword | 365.1k | 3% | cost n/a |
| context-packs | 357.6k | 2% | cost n/a |
| 1.2 | 269.9k | 2% | cost n/a |
| explore:loomwright | 255.7k | 2% | cost n/a |
| fix-loomwright-3-1 | 206.3k | 1% | cost n/a |
| fix-loomwright-1-1 | 183.9k | 1% | cost n/a |
| fix-loomwright-2-1 | 159.9k | 1% | cost n/a |
| 1.3 | 116.7k | 1% | cost n/a |
| intake | 8.3k | 0% | cost n/a |

Top consumers: review:loomwright (9.83M), test-loomwright (2.05M), design (416.8k), 1.1 (381.3k), reword (365.1k).
Retry overhead: 0 tokens (0%).
Wasted re-reads of unchanged files: 47.
