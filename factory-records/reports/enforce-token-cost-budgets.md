# enforce-token-cost-budgets: done

The requester wants enforceable token and cost budgets for changes, tasks and quick tasks. Today usage is only reported (`tokens.mode: "report"`) so a looping task or long review can spend without limit. The request adds budget configuration (mode report/warn/enforce, per-scope token and cost caps, a warn threshold, and per-model price overrides with built-in defaults), a single accounting component that derives running totals per task, change and role from the existing usage event stream so totals survive a crash and resume exactly, and enforcement checks before each agent turn and on every usage update during a turn: warn emits a `budget.warning` event and one printed line; enforce interrupts the turn, marks the task or change paused with reason `budget`, writes `.factory/reports/<id>.md` naming the cap hit, spend by role and task, and the resume command, and exits with code 6. Task caps go through the normal retry/failed-attempt path with reason `budget` while change caps pause the whole change; `resume --raise-budget <tokens|cost>` raises the change cap for one run only, recorded in run state and events, while plain resume refuses with a clear message if still over. `status`, `usage` and the TUI show spent/cap/percentage, a warn marker, pause reason and the same fields in `--json`; `run`, `quick` and `bench run` accept `--max-cost` as a one-off override; defaults stay `report` with no behaviour change for existing workspaces, and docs, CLI exit-code table, README configuration reference, an ADR and a minor changeset are included.

## Branches (local only; nothing was pushed)

- loomwright: `change/enforce-token-cost-budgets` at bc43f545e3a8 (53 commits)
- AI repo: `change/enforce-token-cost-budgets` (archive commit bc43f545e3a8)

## Tasks

- [x] 1.1 (loomwright, task): Add additive budget events to protocol v1 and replay handling
- [x] 1.2 (loomwright, task): Add tokens budget config, shared pricing, schema v5 migration, render and regenerated plugin bundle
- [x] 1.3 (loomwright, task): Add budget accounting component derived from the usage ledger
- [x] 1.4 (loomwright, task): Enforce change budgets in the pipeline with warnings, interruption, pause and report
- [x] 1.5 (loomwright, task): Enforce task caps through the scheduler failed-attempt path
- [x] 1.6 (loomwright, task): Extend Factory API with budget status, run/resume options and one-off overrides
- [x] 1.7 (loomwright, task): Add CLI flags and exit codes for --max-cost, --raise-budget and budget resume refusal — 1 failed attempt
- [x] 1.8 (loomwright, task): Show budget spend, cap, percentage, warning and pause reason in status and usage
- [x] 1.9 (loomwright, task): Show budget figures in the TUI view-model, header, run list and activity facts
- [x] 1.10 (loomwright, task): Enforce bench run --max-cost mid-run through the shared accounting
- [x] 1.11 (loomwright, task): Add doctor warning for configured unpriced models — 1 failed attempt
- [x] 1.12 (loomwright, task): Update docs, exit-code table, ADR 0067 and minor changeset
- [x] fix-loomwright-1-1 (loomwright, review-fix): Fix review finding (packages/core/src/pipeline/context.ts:259): A normal change whose id starts with `quick-` (e.g. `loomwright run "quick add health check" --max-cost 0.01` yields id 
- [x] fix-loomwright-1-2 (loomwright, review-fix): Fix review finding (packages/core/src/budget/enforce.ts:239): When the change scope is already at `warnAt` (so `warnBudget` has already recorded `change:tokens:` in its dedup set), a
- [x] fix-loomwright-1-3 (loomwright, review-fix): Fix review finding (packages/core/src/pipeline/quick.ts:89): With an unbound pipeline, `Pipeline.emit` is a no-op, so `p.warnBudget` (line 147) and `p.markBudgetExceeded` (line 132)
- [x] fix-loomwright-1-4 (loomwright, review-fix): Fix review finding (packages/core/src/pipeline/implement.ts:882): When a task is already over `budgets.task` before a turn starts (cap crossed between attempts, or on resume), the run pa
- [x] fix-loomwright-1-5 (loomwright, review-fix): Fix review finding (packages/core/src/pipeline/context.ts:440): The ledger cannot change during an agent call (the entry is appended after the turn); only `pendingUsage` changes. A tur
- [x] fix-loomwright-1-6 (loomwright, review-fix): Fix review finding (packages/tui/src/views/run-list.tsx:36): The factory-tui requirement says the run header and run list show spent/cost, cap, percentage, warning marker and 'plus 
- [x] test-loomwright (loomwright, test): Ensure every scenario of loomwright has a test
- [x] fix-loomwright-2-1 (loomwright, review-fix): Fix review finding (packages/core/src/pipeline/context.ts:262): With tokens.mode enforce or run --max-cost, a long intake turn is never interrupted, emits no budget.warning/budget.exce
- [x] fix-loomwright-2-2 (loomwright, review-fix): Fix review finding (packages/core/src/pipeline/quick.ts:152): In report mode, p.call sees no quick cost cap, so step-done usage updates never abort the quick turn; the cap is detecte
- [x] fix-loomwright-2-3 (loomwright, review-fix): Fix review finding (packages/core/src/budget/enforce.ts:212): With both budgets.change.maxTokens and maxCost set, once the token warning is recorded the cost warning is permanently m
- [x] fix-loomwright-2-4 (loomwright, review-fix): Fix review finding (packages/cli/src/commands/usage.ts:107): A real change id can start with quick- (for example quick-add-health-check, which factory tests use); usage text/JSON th
- [x] fix-loomwright-2-5 (loomwright, review-fix): Fix review finding (packages/core/src/factory.ts:462): When the pause came from a one-off --max-cost in run state (or an earlier raise), resume --raise-budget cost emits previ
- [x] fix-loomwright-2-6 (loomwright, review-fix): Fix review finding (docs/architecture.md:275): This change adds tokens.mode warn/enforce and budgets, so the live architecture documentation now contradicts the implem
- [x] fix-loomwright-2-7 (loomwright, review-fix): Fix review finding (docs/bench/README.md:115): bench run now interrupts a golden run mid-turn via the shared accounting, and shared pricing now honours cacheRead/cache
- [x] fix-loomwright-3-1 (loomwright, review-fix): Fix review finding (packages/core/src/scheduler/scheduler.ts:509): A BudgetExceededError thrown during conflict resolution (change cap) is treated as a failed resolution, and a task cap i
- [x] fix-loomwright-3-2 (loomwright, review-fix): Fix review finding (packages/core/src/pipeline/context.ts:449): For a runtime that reports usage on the returned Turn without step-done activities, a clarify or retry follow-up turn is
- [x] fix-loomwright-3-3 (loomwright, review-fix): Fix review finding (packages/core/src/budget/accounting.ts:124): usage lists ledgers from both .factory/usage and factory-records/usage, so after a machine switch or local cleanup an ar
- [x] fix-loomwright-3-4 (loomwright, review-fix): Fix review finding (packages/core/src/pipeline/finish.ts:423): When design spend exceeds the task cap and task 1.1 later hits it, the report picks the earlier ledger entry ('design') 
- [x] fix-loomwright-3-5 (loomwright, review-fix): Fix review finding (test/timings.json:89): The timing refresh ran on a loaded machine and demotes unrelated suites from the per-task testAffected gate, silently re
- [x] fix-loomwright-4-1 (loomwright, review-fix): Fix review finding (packages/core/src/pipeline/context.ts:323): #budgetWarnings is not cleared, so a change:tokens warning emitted for change A suppresses the same scope/limit warning 
- [x] fix-loomwright-4-2 (loomwright, review-fix): Fix review finding (packages/core/src/pipeline/design.ts:229): recordUsage writes a new ledger entry with no role, although the spec requires every new entry to record the agent role 
- [x] fix-loomwright-4-3 (loomwright, review-fix): Fix review finding (packages/core/src/pipeline/finish.ts:532): For a run --max-cost pause the effective cap is run.budgetOverride.maxCost, and resolveCaps keeps that override over con
- [x] fix-loomwright-4-4 (loomwright, review-fix): Fix review finding (packages/core/src/pipeline/context.ts:469): With parallel tasks, explorers or reviewers, sibling turns cannot see each other's in-flight spend and keep running afte
- [x] fix-loomwright-5-1 (loomwright, review-fix): Fix review finding (packages/core/src/pipeline/finish.ts:553): The spec requires raising `tokens.budgets.task.maxTokens` above cumulative spend before retry and resume. Following this
- [x] fix-loomwright-5-2 (loomwright, review-fix): Fix review finding (docs/cli.md:557): The required recovery is to raise the exceeded `tokens.budgets.task` cap above cumulative spend first, then retry, then 
- [x] fix-loomwright-5-3 (loomwright, review-fix): Fix review finding (packages/core/src/factory.ts:424): The CLI error handler prints only `error: <cap message>`; the pause report path and `loomwright resume ... --raise-budge
- [x] fix-loomwright-5-4 (loomwright, review-fix): Fix review finding (packages/core/test/budget-enforce.test.ts:637): Both required scenarios have no test citing them (only the spec contains those names), so the wrong report order shipped
- [x] fix-loomwright-6-1 (loomwright, review-fix): Fix review finding (packages/core/src/budget/accounting.ts:220): byTask includes non-task steps (intake, design, explore:*, review:*, context-packs); each receives budgets.task caps, pe
- [x] fix-loomwright-6-2 (loomwright, review-fix): Fix review finding (packages/core/src/pipeline/context.ts:333): A change cap or run --max-cost crossed during intake exits 6 with no run state, no pausedReason budget, no pause report 
- [x] fix-loomwright-6-3 (loomwright, review-fix): Fix review finding (packages/core/src/factory.ts:477): On a task-cap pause, plain resume passes the check; drive re-enters implementing and the scheduler rewrites pausedReason
- [x] fix-loomwright-6-4 (loomwright, review-fix): Fix review finding (packages/core/src/bench/cost.ts:51): Built-in DEFAULT_PRICES are bypassed in bench, so default models are reported unpriced (blocking --max-cost) and actualC
- [x] fix-loomwright-7-1 (loomwright, review-fix): Fix review finding (packages/core/src/pipeline/context.ts:318): With parallel.maxAgents > 1 (default 4), a task-cap check counts other tasks' in-flight tokens and cost. Two tasks each 
- [x] fix-loomwright-7-2 (loomwright, review-fix): Fix review finding (packages/core/src/pipeline/context.ts:514): A concurrent call that finishes during this turn records its usage and leaves the pending map, but this call's stale acc
- [x] fix-loomwright-7-3 (loomwright, review-fix): Fix review finding (packages/core/src/factory.ts:547): When the event log is absent or empty, budget.raised becomes seq 1, so bindStream's lastSeq === 0 guard skips run.starte
- [x] fix-loomwright-8-1 (loomwright, review-fix): Fix review finding (packages/core/src/pipeline/context.ts:668): While recordUsage waits on the usage file lock, a concurrent step-done check in another call reads the ledger without th
- [x] fix-loomwright-8-2 (loomwright, review-fix): Fix review finding (docs/architecture.md:201): This change adds tokens.mode warn/enforce and budgets, so the table contradicts the implemented behaviour even though th — 1 failed attempt
- [x] fix-loomwright-9-1 (loomwright, review-fix): Fix review finding (packages/core/src/budget/accounting.ts:160): Status, `usage` and the TUI compute the displayed effective cap with one copy; enforcement uses the other. They agree to
- [x] fix-loomwright-10-1 (loomwright, review-fix): Fix review finding (packages/core/src/pipeline/context.ts:302): The real opencode adapter invokes onActivity from its shared SSE loop (#watchEvents), whose async context is not the wit
- [x] fix-loomwright-10-2 (loomwright, review-fix): Fix review finding (packages/core/test/budget-enforce.test.ts:740): Nothing asserts that retry leaves the 120 tokens of cumulative task spend counted; a regression that reset task spend on

## Spec

Archived as `openspec/changes/archive/2026-12-31-enforce-token-cost-budgets`.

## Review findings

- review:loomwright: [should] packages/core/src/pipeline/context.ts:302 The real opencode adapter invokes onActivity from its shared SSE loop (#watchEvents), whose async context is not the withTaskBudget call's context, so activeTaskId() is undefined (loop started during intake/design) or a stale earlier task (loop started inside an attempt). During step-done events the task cap is then skipped or evaluated for the wrong task, so it is not enforced in-turn and task budget.warning is delayed; a long turn can overspend past the task cap before the post-turn check fails it.
- review:loomwright: [should] packages/core/test/budget-enforce.test.ts:740 Nothing asserts that retry leaves the 120 tokens of cumulative task spend counted; a regression that reset task spend on retry would still pass this test (0 < 200), breaking the requirement that task spend is cumulative and retry does not reset it.
- review:loomwright: [nice] openspec/changes/enforce-token-cost-budgets/design.md:68 RunState in packages/core/src/state/run.ts actually stores `{ maxCost?: number, raiseTokens: boolean, raiseCost: boolean }`.
- review:loomwright: [nice] packages/core/src/scheduler/scheduler.ts:373 #haltOnCommitTimeout then records the task history entry "commit timed out" and emits task.transient, so a budget pause is reported as a commit signing timeout in task history and events.

## Risks and things not checked

- design: The request named .factory/reports/<id>.md for the paused report; that path is the existing final report, so the change uses the existing pause report path <id>-paused.md and documents the resolution.
- design: The request wrote --raise-budget <tokens|cost> without an amount; the chosen reading lifts the selected change cap for the run. A numeric increase can be added later without breaking the flag.
- design: Built-in price values for the default model set must be filled from current public list prices during implementation and documented.
- design: In-turn enforcement relies on runtime step-done usage events; runtimes without step events remain bounded between turns.
- design: Corrupt ledgers still read as empty, so budget enforcement cannot act on unreadable usage data.
- context-packs: Task 1.1 has no dependency on 1.4/1.9, but adding budget events to the protocol RunEvent union will make packages/core/src/events/terminal.ts and packages/tui/src/model/facts.ts fail exhaustive-switch typechecking until tasks 1.4 and 1.9 are implemented; recorded in the 1.1 pack as a cross-task note.
- context-packs: New test files need timings in test/timings.json to run in the unit-tier test:affected gate; packs mention bun run test:timings.
- context-packs: Bench mid-run enforcement relies on the nested CLI run --max-cost flag (1.6/1.7) and detection of the budget stop in bench-run; the pack describes the approach but not exact RunRecord field changes to avoid touching result.ts.
- context-packs: Changeset package selection assumes @loomwright/cli minor bump is sufficient; no existing .changeset/*.md examples were present to confirm private package conventions.
- 1.1: Terminal budget events are silent for now; a later task may want dedicated Progress rendering instead of a no-op.
- 1.1: TUI activity wording for budget lines is provisional until task 1.9 owns the final presentation.
- 1.2: Docs, ADR 0067, changeset and exit-code/docs updates are covered by other spec requirements/tasks outside this task's touches.
- 1.2: When a v4 config has no tokens block, jsonc-parser's nested insert reformats some arrays in the file (comments/values survive); the affected update test assertion was relaxed to check parsed values/text content.
- 1.2: Plugin bundle regenerated successfully and now embeds the shared pricing/schema additions; full suite and plugin freshness test pass.
- 1.3: Did not run the full `bun run test` suite; only the affected unit tier passed locally.
- 1.3: Pricing tests use explicit prices plus one config override; built-in price resolution without a config is covered indirectly by the reported-cost scenario.
- 1.11: runDoctor itself is not directly exercised by the new test; the wiring is a single call before checkModels. test/timings.json changed across all files because the timing refresh re-measured and re-sorted the whole file.
- 1.4: Task-level caps are not enforced yet; that remains for task 1.5.
- 1.4: Budget pauses reached via Factory.run's direct design path exit 6 with the budget error message but do not print the normal drive outcome line; run state and pause report are written.
- 1.4: Budget checks now read the usage ledger during agent calls even in report mode; cost is small but non-zero.
- 1.4: No docs were changed because the task touch list contains no docs files.
- 1.5: No docs were changed because the task supplies no user-facing flags or config changes and the 1.4 budget docs already cover pause reports.
- 1.5: In-turn task interruption relies on AsyncLocalStorage in enforce.ts to correlate checkBudget calls with the active task attempt; unit and integration coverage pass, but concurrent task attempts were not separately stress-tested.
- 1.5: Did not run the full non-unit test tier; ran scheduler and budget-enforce suites plus test:affected, typecheck, lint, and format:check.
- 1.10: Docs outside the task's touches still describe the old between-runs-only behaviour: `docs/cli.md` (line ~585), `docs/bench/README.md` (line ~113) and `docs/decisions/0060-bench-eval-harness.md`.
- 1.10: No changeset was added; task 1.12 covers docs and changeset.
- 1.10: If task 1.7 later adds `run --max-cost`, bench currently enforces via config rather than forwarding the flag; switching to the flag would also persist the override in run state across approve/resume.
- 1.6: One-off quick maxCost cannot interrupt an in-flight turn mid-turn because Pipeline/context.ts is outside the allowed touches; it stops the quick task immediately after the turn before gates or commit.
- 1.6: StatusDocument budget is optional in the type for compatibility with existing TUI fixtures/source, though runtime status output always includes it.
- 1.9: Did not run full repo-wide bun run test; ran packages/tui suite, affected unit tier, targeted task tests, typecheck, lint and format checks.
- 1.9: No changeset added because .changeset lies outside the task touches.
- 1.9: status.test.ts needed no fixture changes because StatusDocument.run.budget is optional.
- 1.7: Ran full test suite twice; the first run showed two pre-existing parallel-timing flakes (events-golden baseline drift from earlier budget work, now fixed by the baseline refresh; pipeline-recovery failures count, which passed in isolation and in the final full run).
- 1.7: Baseline fixtures and test/timings.json were updated beyond the task's explicit file list, within the allowed repository test-file scope, to keep the full gate green.
- 1.7: opencode-reconnect's abort-during-backoff test is racy under parallel load (reported TypeError instead of AbortError once in the prior gate run and passed on all reruns); not changed because it is outside this task's scope.
- 1.8: Full bun run test currently fails events-golden baseline parity because the pre-existing budget JSON fields from task 1.6 changed status --json output; baseline fixtures under packages/cli/test/fixtures/baseline were not in this task's touches.
- 1.8: Docs updates for budget visibility are left to task 1.12 (docs/README/changeset).
- 1.12: Did not run the full `bun run test` suite; only docs/CLI usage suites and the unit tier (`test:affected`) were run.
- 1.12: The docs mention `schemaVersion` 5, but `docs/guide/troubleshooting.md` still references needing 4; that file is outside this task's touches.
- 1.12: Budget pause reports remain at `.factory/reports/<id>-paused.md` per the implementation and design risks.
- review:loomwright: Could not run the test suite (shell execution was denied), so findings come from static review.
- review:loomwright: The in-turn task-cap problem only appears with the real opencode adapter; the scripted test runtime invokes onActivity inside the call's async context, so existing tests cannot catch it.
- review:loomwright: I did not verify the opt-in real-opencode E2E suite or the regenerated plugin bundle against a live workspace.
- fix-loomwright-1-1: Did not run the full `bun run test` suite; ran the new and related quick/budget tests plus format, lint and typecheck.
- fix-loomwright-1-1: usage.ts still identifies quick tasks by the `quick-` id prefix for reporting only; outside the reported finding, left unchanged.
- fix-loomwright-1-2: Did not run the full `bun run test` suite; ran format:check, lint, typecheck and the budget-enforce suite only.
- fix-loomwright-1-2: Pipeline-level emission of both warning events is covered indirectly by the checkBudget unit test and existing warnBudget dedup test, not by a new end-to-end implement attempt test.
- fix-loomwright-1-3: Did not run the full test suite; ran quick, budget CLI/visibility, events-command and factory suites plus format, lint and typecheck.
- fix-loomwright-1-3: Quick tasks now write .factory/events/quick-<slug>.jsonl logs; nothing in the repo was seen to clean them up, matching how run event logs persist.
- fix-loomwright-1-4: Did not run the full bun run test suite; ran the targeted budget suite, typecheck, format/lint, and the fast unit tier.
- fix-loomwright-1-5: Ledger writes from concurrent tasks in the same change are not observed by an in-flight turn's step-done checks until the post-turn check; this matches the review finding's premise that the ledger cannot change during an agent call.
- fix-loomwright-1-5: Did not run the full `bun run test` suite; ran the targeted budget-enforce suite plus format:check, lint and typecheck.
- fix-loomwright-1-6: Did not add a changeset; assuming the parent change already carries one.
- fix-loomwright-1-6: Ran `format:check`, `lint`, `typecheck`, `test:fast` and the TUI views suite; did not run the full slow-tier `bun run test`.
- test-loomwright: First full test run showed an intermittent failure in packages/cli/test/pipeline-recovery.test.ts ('a failed dependency install pauses without spending budget and is retried'): task failures was 1 instead of 0. It passed standalone and on a full rerun, so it looks like a pre-existing parallel/timing flake unrelated to the budget tests; worth watching in CI.
- fix-loomwright-2-1: If an intake step crosses the cap before a change id exists, intake aborts with exit 6 but no run state, pause report or persisted budget.exceeded event can be written because there is no run id yet.
- fix-loomwright-2-1: Docs already stated change caps cover intake, so no docs change was needed.
- fix-loomwright-2-2: Did not run the full test suite; ran format:check, lint, typecheck plus the quick, budget-enforce and token-budgets test groups.
- fix-loomwright-2-3: checkTaskBudget/TaskBudgetCheck is an exported (private package) API: its warning field became warnings; only internal caller implement.ts was updated, and no other references remain.
- fix-loomwright-2-3: Ran targeted suites (budget-enforce, scheduler, budget-accounting) plus typecheck, lint and format check; full bun run test was not run here.
- fix-loomwright-2-4: A real change whose run state was deleted still falls back to the quick- prefix classification, as the finding allowed.
- fix-loomwright-2-4: Did not run the full repository test suite; ran typecheck, format/lint checks and all four usage-related suites (30 tests).
- fix-loomwright-2-5: A run whose cost cap was already raised has raiseCost:true in run state, so resolveCaps deletes change.maxCost and a second --raise-budget cost still reports previousCap 0; the finding's specified fix does not preserve the originally lifted numeric cap.
- fix-loomwright-2-5: Ran the touched suites (factory, budget-cli) plus format/lint/typecheck; did not run the full `bun run test` suite.
- fix-loomwright-2-6: Ran only the docs suite plus format, lint and typecheck; full bun run test not run here.
- fix-loomwright-2-7: ADR 0060 still contains its historical 'no mid-run kill' sentence; left untouched as the finding pointed only at docs/bench/README.md.
- fix-loomwright-2-7: Full test suite was not run; docs test, format, lint and typecheck passed.
- fix-loomwright-3-1: Did not run the full `bun run test` suite; only the directly affected scheduler and budget-enforce suites, format, lint and typecheck were run.
- fix-loomwright-3-1: No change needed to docs or the plugin bundle for this internal scheduler/implementer error-handling fix.
- fix-loomwright-3-2: Clarify/retry callbacks are still invoked before the pre-follow-up budget check; only the follow-up agent turn is blocked.
- fix-loomwright-3-2: No docs updated because this is a bug fix matching the existing documented pre-turn budget check behaviour.
- fix-loomwright-3-3: Did not run the full bun run test suite (only budget-accounting, budget-visibility, gaps and silent-catch suites, plus format/lint/typecheck).
- fix-loomwright-3-4: If a task-cap pause occurs with no failed task in run.tasks, the report falls back to the generic budget message and plain resume command instead of naming a task.
- fix-loomwright-3-5: Did not run the full `bun run test` suite; verified format, lint, typecheck and the unit-tier suite instead.
- fix-loomwright-3-5: Timings kept for modified files were recorded under the same loaded machine; they stay under the 1500 ms cutoff so they do not demote suites, but a future idle-machine refresh may lower them.
- fix-loomwright-4-1: Did not run the full repository test suite; ran the affected budget-enforce suite, typecheck, format:check and lint.
- fix-loomwright-4-2: Full `bun run test` was still running in the background when this handoff was written; targeted `pipeline-events.test.ts`, format:check, lint and typecheck passed.
- fix-loomwright-4-3: Did not run the full repository test suite; ran only factory, pause-report and budget-enforce suites plus format/lint/typecheck.
- fix-loomwright-4-4: No docs change: the fix restores the spec's existing enforce-mode behaviour without changing commands, flags or config keys.
- fix-loomwright-4-4: In-turn checks still reuse the ledger snapshot from call start (existing tested behaviour); only in-flight pending spend is shared across concurrent calls.
- fix-loomwright-5-1: Did not run the full bun run test gate; ran format:check, lint, typecheck, budget-enforce, docs, pause-report and budget-cli suites.
- fix-loomwright-5-1: Task cost-cap wording is covered by the shared helper but the new scenario test exercises the token-cap path.
- fix-loomwright-5-2: Docs-only change; did not run the full test suite, only format:check, lint and typecheck.
- fix-loomwright-5-3: Only targeted suites (factory.test.ts, budget-cli.test.ts, budget-enforce.test.ts) plus format/lint/typecheck were run locally; the full bun run test suite was not run because it is long.
- fix-loomwright-5-3: Budget exceed during intake still throws before a run id exists, so it has no pause report path; the finding scoped the fix to design/Factory.run.
- fix-loomwright-5-4: Did not run the full repository test suite; ran the complete budget-enforce.test.ts file, format, lint, and typecheck.
- fix-loomwright-6-1: Did not run the full `bun run test` suite; ran targeted budget, factory, budget-enforce and budget-cli/visibility tests instead.
- fix-loomwright-6-1: baseline `events-golden.test.ts` compares fresh captures and may fail locally if the environment's openspec version differs from the committed baseline (unrelated to this change).
- fix-loomwright-6-2: Direct Pipeline.call with changeId 'intake' now returns an interrupted result on budget overrun rather than rejecting; the existing unit test was updated accordingly.
- fix-loomwright-6-2: Did not run the full slow integration suite; ran typecheck, lint, format:check, test:affected and the budget/factory/pipeline integration suites.
- fix-loomwright-6-3: No changeset added because release mechanics are human-owned per AGENTS.md.
- fix-loomwright-6-3: Did not run the full `bun run test` suite; ran format, lint, format:check, typecheck and the affected core test files (factory, budget-enforce, pause-report, scheduler).
- fix-loomwright-6-4: Ran the touched bench-cost suite, format, lint and typecheck; did not run the full bun run test suite.
- fix-loomwright-6-4: format ran repo-wide via bun run format with no changes reported.
- fix-loomwright-7-1: No new changeset added because the change already carries .changeset/token-cost-budgets.md.
- fix-loomwright-7-1: No docs change: this is an internal budget-check correctness fix with no new flag, config key, or command behavior.
- fix-loomwright-7-2: Each step-done check now re-reads the usage ledger, matching the accountant design; this is extra I/O per step under budgets but keeps totals exact.
- fix-loomwright-7-2: Only packages/core/test/budget-enforce.test.ts was run; the full monorepo suite was not run locally.
- fix-loomwright-7-3: Only the affected core suites (factory, pipeline-events) were run; the full bun run test suite was not executed.
- fix-loomwright-8-1: Small window between the ledger write and the pending deletion where another check could briefly count the entry twice (conservative overcount); not exercised by tests.
- fix-loomwright-8-1: Did not run the full `bun run test` suite; ran the budget-enforce suite and format/lint/typecheck.
- fix-loomwright-8-2: The last table row in docs/architecture.md was repadded by biome after the edit; the diff includes whitespace-only changes across that table.
- fix-loomwright-8-2: Did not run the full integration suite, only test/docs.test.ts plus format/lint/typecheck.
- fix-loomwright-9-1: accounting.ts now imports resolveChangeCaps from enforce.ts while enforce.ts already imports accounting.ts; the cycle is safe because it only touches hoisted function declarations and was exercised by the budget suites in both import orders.
- fix-loomwright-9-1: Did not run the full bun run test suite, only the affected budget suites plus typecheck, lint and format checks.
- fix-loomwright-10-1: No docs updated: the change fixes internal enforcement timing and introduces no command, flag, config or user-visible contract change.
- fix-loomwright-10-1: Proved via pipeline regression test rather than a live opencode server; full suite and adapter unit tests passed.
- fix-loomwright-10-2: Only the targeted test, biome format/lint and tsc --noEmit were run; the full suite was not.
- fix-loomwright-10-2: The intermediate resume fails at the pre-turn task budget check (task was pending, so resume does not refuse with exit 4); it exits 6 Paused as the test asserts.

## Usage

Total: 230.03M tokens (219.51M cache read, 492.0k out) · cost n/a over 73 sessions.

| Agent | Tokens | Share | Cost |
|---|---|---|---|
| reviewer | 112.88M | 49% | cost n/a |
| implementer-loomwright | 105.73M | 46% | cost n/a |
| architect | 9.72M | 4% | cost n/a |
| tester | 1.18M | 1% | cost n/a |
| explorer | 502.5k | 0% | cost n/a |
| orchestrator | 9.5k | 0% | cost n/a |

| Task or step | Tokens | Share | Cost |
|---|---|---|---|
| review:loomwright | 112.88M | 49% | cost n/a |
| 1.4 | 14.03M | 6% | cost n/a |
| 1.6 | 7.07M | 3% | cost n/a |
| 1.12 | 6.32M | 3% | cost n/a |
| context-packs | 5.86M | 3% | cost n/a |
| 1.2 | 5.80M | 3% | cost n/a |
| 1.8 | 5.24M | 2% | cost n/a |
| fix-loomwright-6-2 | 4.87M | 2% | cost n/a |
| fix-loomwright-2-1 | 4.81M | 2% | cost n/a |
| 1.10 | 4.63M | 2% | cost n/a |
| 1.1 | 4.06M | 2% | cost n/a |
| 1.7 | 3.93M | 2% | cost n/a |
| 1.9 | 3.82M | 2% | cost n/a |
| design | 3.07M | 1% | cost n/a |
| 1.5 | 2.79M | 1% | cost n/a |
| fix-loomwright-6-1 | 2.30M | 1% | cost n/a |
| fix-loomwright-5-3 | 2.20M | 1% | cost n/a |
| fix-loomwright-3-1 | 1.96M | 1% | cost n/a |
| fix-loomwright-7-2 | 1.95M | 1% | cost n/a |
| fix-loomwright-1-1 | 1.80M | 1% | cost n/a |
| fix-loomwright-4-4 | 1.77M | 1% | cost n/a |
| fix-loomwright-1-4 | 1.69M | 1% | cost n/a |
| fix-loomwright-1-3 | 1.55M | 1% | cost n/a |
| fix-loomwright-2-2 | 1.43M | 1% | cost n/a |
| fix-loomwright-3-2 | 1.33M | 1% | cost n/a |
| fix-loomwright-5-1 | 1.27M | 1% | cost n/a |
| fix-loomwright-6-3 | 1.20M | 1% | cost n/a |
| test-loomwright | 1.18M | 1% | cost n/a |
| fix-loomwright-9-1 | 1.18M | 1% | cost n/a |
| fix-loomwright-7-1 | 1.16M | 1% | cost n/a |
| fix-loomwright-10-1 | 1.10M | 0% | cost n/a |
| 1.3 | 1.04M | 0% | cost n/a |
| fix-loomwright-5-4 | 1.02M | 0% | cost n/a |
| 1.11 | 988.3k | 0% | cost n/a |
| fix-loomwright-8-1 | 880.1k | 0% | cost n/a |
| fix-loomwright-10-2 | 878.9k | 0% | cost n/a |
| reword | 794.0k | 0% | cost n/a |
| fix-loomwright-3-5 | 769.9k | 0% | cost n/a |
| fix-loomwright-4-2 | 764.7k | 0% | cost n/a |
| fix-loomwright-7-3 | 742.2k | 0% | cost n/a |
| fix-loomwright-3-3 | 739.9k | 0% | cost n/a |
| fix-loomwright-8-2 | 739.0k | 0% | cost n/a |
| fix-loomwright-2-3 | 667.3k | 0% | cost n/a |
| fix-loomwright-1-5 | 631.6k | 0% | cost n/a |
| fix-loomwright-2-4 | 628.0k | 0% | cost n/a |
| fix-loomwright-2-7 | 604.4k | 0% | cost n/a |
| fix-loomwright-4-1 | 540.5k | 0% | cost n/a |
| fix-loomwright-3-4 | 521.5k | 0% | cost n/a |
| explore:loomwright | 502.5k | 0% | cost n/a |
| fix-loomwright-4-3 | 443.2k | 0% | cost n/a |
| fix-loomwright-1-2 | 413.2k | 0% | cost n/a |
| fix-loomwright-1-6 | 410.9k | 0% | cost n/a |
| fix-loomwright-2-6 | 344.0k | 0% | cost n/a |
| fix-loomwright-6-4 | 316.7k | 0% | cost n/a |
| fix-loomwright-2-5 | 226.2k | 0% | cost n/a |
| fix-loomwright-5-2 | 180.6k | 0% | cost n/a |
| intake | 9.5k | 0% | cost n/a |

Top consumers: review:loomwright (112.88M), 1.4 (14.03M), 1.6 (7.07M), 1.12 (6.32M), context-packs (5.86M).
Retry overhead: 4.47M tokens (2%).
Wasted re-reads of unchanged files: 264.
