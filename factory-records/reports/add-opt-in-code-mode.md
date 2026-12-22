# add-opt-in-code-mode: done

The requester wants an opt-in config switch that enables opencode Code Mode for factory agents by allowing the execute tool, while keeping the default behavior and existing permissions unchanged when disabled. It covers config schema/defaults, agent and session permissions, rendered workspace docs, an ADR, a minor changeset, and tests; the orchestrator and web:false custom agents must not receive execute.

## Branches (local only; nothing was pushed)

- loomwright: `change/add-opt-in-code-mode` at 36d4c3d2bea9 (11 commits)
- AI repo: `change/add-opt-in-code-mode` (archive commit 36d4c3d2bea9)

## Tasks

- [x] 1.1 (loomwright, task): Add the `codeMode` config key, default, initial config output and tests — 1 failed attempt
- [x] 1.2 (loomwright, task): Add code mode permission rules and pass the flag through agent access
- [x] 1.3 (loomwright, task): Test rendered and runtime session permissions for enabled and disabled code mode
- [x] 1.4 (loomwright, task): Document code mode, add ADR 0064 and the minor changeset, and extend docs tests
- [x] fix-loomwright-1-1 (loomwright, review-fix): Fix 2 test findings in loomwright
- [x] test-loomwright (loomwright, test): Ensure every scenario of loomwright has a test
- [x] fix-loomwright-2-1 (loomwright, review-fix): Fix review finding (packages/core/src/plugin/entry.ts:239): With `codeMode.enabled: true` an agent may call `execute`, which runs a JS program that invokes tools. The plugin never 
- [x] fix-loomwright-3-1 (loomwright, review-fix): Fix review finding (packages/core/src/plugin/entry.ts:239): The new test at test/plugin.test.ts:440 fires the shell/edit/read hook events directly after an execute event; it never 

## Spec

Archived as `openspec/changes/archive/2026-12-22-add-opt-in-code-mode`.

## Review findings

- review:loomwright: [nice] packages/core/test/context-v3.test.ts:314 The same enabled/disabled rendered-permission scenarios and YAML frontmatter helper exist in two suites and must be maintained in parallel; render.test.ts plus runtime-port.test.ts already cover every code-mode scenario, including the omitted codeMode default.
- review:loomwright: [nice] packages/core/src/plugin/entry.ts:239 The branch has the same body as default, so it is redundant code; only the explanatory comment adds value.
- review:loomwright: [nice] test/docs.test.ts:1318 Its only match is the explanatory comment in the README test, not a required docs assertion; removing or rewording that comment fails the meta-test even though every required docs assertion still passes.

## Risks and things not checked

- design: Assumed a custom agent with `phase: "orchestrator"` and `web: true` should still be denied `execute` to honor the 'never grant it to the orchestrator' constraint.
- design: Assumed opencode 2.1.2 already provides the `execute` tool; real opencode E2E was not run as part of design.
- design: After landing, `.opencode/agents/*.md` regeneration requires the human follow-up `bun run build` plus `loomwright update` on the base branch.
- context-packs: Task 1.4 must add a README mention without the forbidden '## Configuration reference' heading to keep existing docs tests green.
- context-packs: Line ranges are hints; verify current positions before editing.
- 1.1: No changeset, docs table row, or ADR added because the task scope is limited to config schema/render and tests; later tasks in the change cover documentation and release notes.
- 1.2: Did not run the full `bun run test` tier; only target suites, test:fast, typecheck, lint, and format check were run.
- 1.2: No changeset was added because task scope restricts changed files to the listed paths and test files.
- 1.4: Packages/cli/README.md is a gitignored build artifact, so it cannot be tracked or edited independently; the root README carries the code-mode text and the generated package README inherits it.
- 1.4: Did not run the full `bun run test` suite after the final edits; ran `test/docs.test.ts`, `test:fast`, lint, format:check and typecheck.
- 1.3: No source changes were needed; existing code mode implementation passed all new tests.
- 1.3: Some scenario coverage overlaps with existing tests in packages/core/test/render.test.ts; the task required these scenarios in runtime-port.test.ts and context-v3.test.ts.
- review:loomwright: Tests were not executed (reviewer shell is read-only); correctness was checked by reading the code and test sources.
- review:loomwright: The opt-in real-opencode E2E test was not run. The code-mode guard still relies on opencode routing nested Code Mode tool calls through tool.execute.before across the supported 2.x range; verified in v2.1.2 source only.
- fix-loomwright-1-1: Full `bun run test` was not run, only the touched suite and the fast unit tier; untouched integration suites were not exercised.
- test-loomwright: Full `bun run test` had one flaky failure in packages/cli/test/git.test.ts ('concurrent task worktrees are both created and usable') with fatal: a branch named 'change/add-x--1.2' already exists in a temp fixture; the test passes in isolation and is unrelated to the change.
- test-loomwright: The docs self-check test is source-text based and relies on the test file containing the expected terms before its own definition.
- fix-loomwright-2-1: The plugin still relies on opencode firing tool.execute.before for nested Code Mode tool calls; the test documents that contract but cannot exercise the real opencode runtime.
- fix-loomwright-3-1: CI's opt-in E2E matrix also covers opencode 2.1.2 and 2.2.0; only the locally installed 2.4.3 was used for the real-opencode run.
- fix-loomwright-3-1: opencode 2.1.2-2.4.3 mark shell/edit/read as codemode:false by default; guarded mutating tools become reachable inside execute only with experimental.full_codemode (verified manually on 2.4.3 that nested hook calls are still blocked).
- fix-loomwright-3-1: The pre-existing local E2E sandbox-tamper assertion failed in this environment before and after this change; it is unrelated to this diff.

## Usage

Total: 38.49M tokens (36.49M cache read, 111.7k out) · cost n/a over 18 sessions.

| Agent | Tokens | Share | Cost |
|---|---|---|---|
| implementer-loomwright | 18.04M | 47% | cost n/a |
| reviewer | 13.88M | 36% | cost n/a |
| architect | 3.91M | 10% | cost n/a |
| explorer | 1.85M | 5% | cost n/a |
| tester | 798.3k | 2% | cost n/a |
| orchestrator | 8.3k | 0% | cost n/a |

| Task or step | Tokens | Share | Cost |
|---|---|---|---|
| review:loomwright | 13.88M | 36% | cost n/a |
| fix-loomwright-3-1 | 11.72M | 30% | cost n/a |
| 1.4 | 1.98M | 5% | cost n/a |
| design | 1.94M | 5% | cost n/a |
| explore:loomwright | 1.85M | 5% | cost n/a |
| context-packs | 1.70M | 4% | cost n/a |
| fix-loomwright-2-1 | 1.53M | 4% | cost n/a |
| 1.1 | 1.37M | 4% | cost n/a |
| test-loomwright | 798.3k | 2% | cost n/a |
| 1.2 | 748.9k | 2% | cost n/a |
| 1.3 | 565.5k | 1% | cost n/a |
| reword | 261.8k | 1% | cost n/a |
| fix-loomwright-1-1 | 127.7k | 0% | cost n/a |
| intake | 8.3k | 0% | cost n/a |

Top consumers: review:loomwright (13.88M), fix-loomwright-3-1 (11.72M), 1.4 (1.98M), design (1.94M), explore:loomwright (1.85M).
Retry overhead: 748.0k tokens (2%).
Wasted re-reads of unchanged files: 79.
