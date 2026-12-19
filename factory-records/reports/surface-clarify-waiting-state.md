# surface-clarify-waiting-state: done

When a Loomwright run pauses on a clarify question, make the wait explicit instead of looking like a stalled agent: the heartbeat should show a waiting state and repeat the question, a pending question event should be emitted so status, events and the TUI reflect that an answer is needed, and the idle design session should no longer count as running or accumulate agent time. The change also includes the optional nice-to-haves: a workflow.clarifyTimeoutMinutes setting that records the questions as unanswered and continues as --no-interactive does, and guidance on Ctrl-C during a clarify prompt that tells the user to answer in the TUI and then resume.

## Branches (local only; nothing was pushed)

- loomwright: `change/surface-clarify-waiting-state` at a92351ee433f (29 commits)
- AI repo: `change/surface-clarify-waiting-state` (archive commit a92351ee433f)

## Tasks

- [x] 1.1 (loomwright, task): Add the `pending` question status to the protocol and make `reduce` upsert `question.raised` by step and question without bumping `PROTOCOL_VERSION`; cover pending parse, replay and parity in protocol tests — 1 failed attempt
- [x] 1.2 (loomwright, task): Add `pending` to the run-state `Clarification` schema and extend `Ask`/`askQuestions` in core with an abort signal, a per-question timeout and an external-answer race; settle current and remaining questions as `unanswered` on abort/timeout, render pending as `_(awaiting answer)_`, make `unansweredQuestions` ignore only answered/skipped, add a pending-normalization helper, and unit-test these in the clarify suite — 1 failed attempt
- [x] 1.3 (loomwright, task): Add `workflow.clarifyTimeoutMinutes` (optional integer 0–1440, default 0) to the config schema and rendered initial config, with range/default/schema tests and no schema-version bump
- [x] 1.4 (loomwright, task): Add the waiting state to `Progress`: waiting sessions are excluded from the running count and elapsed agent time, the heartbeat prints the waiting line with wait elapsed and the capped first line of the current question, keeps ticking while waiting, and clears waiting on stop; cover waiting/running mixing, question repetition/cap and wait-time accounting in progress tests
- [x] 1.5 (loomwright, task): Make CLI `askText` accept an optional `AbortSignal`, close its readline interface on abort and resolve `undefined`, and test the cancellation with an injected stream or spawned process
- [x] 1.6 (loomwright, task): Wire the clarify wait through `Pipeline` and `design`/intake: mark the session waiting in `Progress` (label, count, current question), persist pending clarifications and emit pending `question.raised` before asking when a run exists, settle records and emit the final `question.raised` after prompting, skip pending persistence for intake, and subtract wait time from `agent.finished.durationMs`; cover the waiting heartbeat, duration exclusion, pending record/event lifecycle and intake wait in pipeline tests
- [x] 1.7 (loomwright, task): Update the TUI questions pane for pending records: `QuestionRow` accepts `pending`, pending rows render as awaiting answer with an Enter hint, `openQuestions` selects the first pending record, and pending snapshot rows are covered in controls/view-model/facts tests (add a pending frame state if a snapshot is added)
- [x] 1.8 (loomwright, task): Consume a matching inbox `answer` while a clarify prompt waits: extract the shared answer-application helper used by `consumeCommands`, poll `.factory/commands/<id>/` during the wait, apply answers matching pending questions of the waiting round (current answer closes the prompt, later answered questions are skipped), leave other commands for the next safe point, and test TUI/`Factory.answer` unblocking plus later-question and untouched-command cases
- [x] 1.9 (loomwright, task): Apply `workflow.clarifyTimeoutMinutes` to design and intake prompts: convert the value to a per-question timeout, record the current and remaining questions `unanswered` on expiry, keep earlier answers, continue without a follow-up clarify turn when nothing was answered or skipped, print the `loomwright tui (Q)` hint, and test timeout continuation, earlier answers and intake
- [x] 1.10 (loomwright, task): Print the awaiting-answer line in `status` for pending clarifications (step, question count, `loomwright tui (Q)`), keep `status --json` carrying the pending record, and cover pending and settled status output in state-commands tests
- [x] 1.11 (loomwright, task): Print the clarify next-step guidance on Ctrl-C/SIGTERM when a wait is tied to a change: expose the pipeline's waiting state and bound id, share the interrupt message in the core `Factory` and CLI `withPipeline` signal handlers, cancel the prompt via the ask signal, settle pending questions to `unanswered` and stop resumable in the current phase (intake keeps the generic message); test design guidance, TUI answer plus resume, and intake
- [x] 1.12 (loomwright, task): Normalize stale `pending` clarifications to `unanswered` (and rewrite both clarification files) when a run is picked up again, and test resume normalization plus re-asking a pending question
- [x] 1.13 (loomwright, task): Document the waiting state in `docs/events.md`, `docs/cli.md`, `docs/tui.md`, `README.md` and `ARCHITECTURE.md`, add ADR `0062-clarify-waiting-state.md` with its index row, add the minor changeset for `@loomwright/cli`, and cover the docs checks in `test/docs.test.ts`
- [x] fix-loomwright-1-1 (loomwright, review-fix): Fix review finding (packages/core/src/pipeline/clarify.ts:133): If an inbox/TUI answer already settled a later question of the round, then the current prompt times out or Ctrl-C arrive
- [x] fix-loomwright-1-2 (loomwright, review-fix): Fix review finding (packages/core/src/pipeline/drive.ts:213): After a crash leaves a pending question, resume changes run state to unanswered while the last stream event still says p
- [x] fix-loomwright-1-3 (loomwright, review-fix): Fix review finding (packages/tui/src/model/view-model.ts:291): When the snapshot still says pending and run state says skipped or unanswered (normalization, or settlement before the e
- [x] fix-loomwright-1-4 (loomwright, review-fix): Fix review finding (packages/core/src/pipeline/answer.ts:209): When applying a matching inbox answer throws (for example a clarification-file write error), applyInboxAnswer returns er
- [x] fix-loomwright-1-5 (loomwright, review-fix): Fix review finding (packages/core/src/pipeline/answer.ts:37): If an earlier step (for example intake) answered the same question text, a direct Factory.answer for a new pending desig
- [x] test-loomwright (loomwright, test): Ensure every scenario of loomwright has a test
- [x] fix-loomwright-2-1 (loomwright, review-fix): Fix review finding (packages/core/src/pipeline/context.ts:374): Concrete case: a design round has two open questions, the user answers the first, then Ctrl-C arrives while waiting on t
- [x] fix-loomwright-3-1 (loomwright, review-fix): Fix review finding (packages/core/src/pipeline/design.ts:256): loomwright adopt --normalize picks up an existing design run and calls design() directly (packages/cli/src/commands/adop
- [x] fix-loomwright-4-1 (loomwright, review-fix): Fix review finding (packages/core/src/pipeline/design.ts:399): askQuestions checks external answers only when a question starts. After a timeout or Ctrl-C it returns the current quest
- [x] fix-loomwright-4-2 (loomwright, review-fix): Fix review finding (packages/core/src/pipeline/answer.ts:192): No test exercises this path: both tests named 'A TUI answer resolves the waiting prompt' use the inbox (claimActive or w
- [x] fix-loomwright-4-3 (loomwright, review-fix): Fix review finding (packages/cli/src/commands/adopt.ts:385): Ctrl-C during a design clarify wait prints the resume guidance and keeps phase design, but report returns ExitCode.Ok fo
- [x] fix-loomwright-5-1 (loomwright, review-fix): Fix review finding (packages/core/src/events/emitter.ts:100): The waiting driver's emitter never sees the standalone line. Its next emit (question.raised settled or heartbeat) reuses
- [x] fix-loomwright-5-2 (loomwright, review-fix): Fix review finding (packages/core/src/pipeline/drive.ts:312): Pipeline.update pins the run file to phase design when interrupted, but drive returns outcome phase paused with the vali

## Spec

Archived as `openspec/changes/archive/2026-12-19-surface-clarify-waiting-state`.

## Review findings

- review:loomwright: [nice] packages/core/src/pipeline/progress.ts:509 The waiting heartbeat loses its two-space indent and icon alignment, unlike running lines and the format shown in docs/events.md.
- review:loomwright: [nice] packages/tui/src/views/panel.tsx:18 Pending question status rows render with the default colour instead of the muted status style used for every other status.

## Risks and things not checked

- design: Older event readers will fail enum validation on a pending question.raised payload and skip it per the documented reader rule, then see the settled event; PROTOCOL_VERSION remains 1.
- design: Readline cancellation depends on closing the interface resolving or rejecting the pending askText promise; askText must resolve undefined on abort, and tests may need an injected stream or spawned process.
- design: The live wait adds inbox polling and assumes the existing once-per-signal handler behavior: the first SIGINT cancels the prompt, later signals still terminate.
- design: Intake clarify has no run id or event stream, so pending records, events, TUI answering and change-id guidance cannot apply there.
- design: New tests are placed in existing test files; if an implementer adds a new test file, test/timings.json must be refreshed with bun run test:timings.
- context-packs: Line ranges in packs are hints only and may drift as earlier tasks land.
- context-packs: Several touched test suites are integration suites outside the unit tier; packs list explicit `bun test <files>` commands alongside `bun run test:affected`.
- 1.1: Previous attempt's `git commit` exited 128 after all gates passed; no commit object was written. With global commit.gpgsign=true and a passphrase-protected key, non-interactive gpg signing (pinentry-mac) is the likely cause and may fail again unless the signer is unlocked or the operator sets `commits.sign: false` in factory.config.jsonc (outside my allowed files).
- 1.1: Verified locally: format:check, lint, typecheck, test:affected (1347 tests), protocol suites (41 tests), and full `bun run test` (2469 pass, 17 skip, 0 fail).
- 1.4: Did not run the full bun run check / integration suite; ran format, lint, typecheck, test:affected, and packages/core/test/progress.test.ts.
- 1.4: Task 1.6 should call waitingEnded before agentFinished when collecting waitElapsed for duration accounting; waitElapsed also includes an in-progress wait.
- 1.3: Runtime timeout behavior is intentionally not wired here; task 1.9 consumes the field.
- 1.3: No changeset was added because .changeset is outside the allowed touches; repo convention asks for one on package changes.
- 1.2: Did not wire clarifyTimeoutMinutes or terminal signal handlers into design.ts/CLI; those are tasks 1.5/1.6/1.8/1.9/1.12 as stated in the task.
- 1.2: Full test suite took ~154s parallel; all tests pass.
- 1.5: Full `bun run check`/full test suite was not run; test:affected and the touched clarify suite pass.
- 1.5: The three spawned-process probes add roughly 0.5-0.9s to clarify.test.ts; it still runs within the 1.5s unit-tier budget but is closer to the limit.
- 1.5: No changeset was added because it is outside this task's touches.
- 1.7: Full gate passed locally: format:check, lint, typecheck, test:affected, touched suites, frames suite, and full bun run test (2492 pass, 17 skip).
- 1.6: Did not run the full `bun run test`; ran the touched suites, test:affected unit tier, and related clarify/answer/event tests (all passing).
- 1.6: Clarify timeout wiring and inbox external-answer polling remain for tasks 1.9 and 1.8 as scoped.
- 1.6: No changeset added because changeset files are outside this task's allowed touches.
- 1.10: Did not add a changeset since the task scope only allowed the two touched files; repo convention normally expects one for package changes.
- 1.10: Did not run the full integration suite (`bun run test`) beyond the touched suite and unit tier; only ran the touched suite, typecheck, lint, format and test:affected.
- 1.8: The wait poller filters against run-state pending records; a terminal answer for an earlier question stays pending in run state until the round completes, so an inbox answer for that already-asked question during a later prompt could still be applied.
- 1.8: Polling interval is fixed at 25ms in production wiring; tests can override via inboxAnswerSource's pollMs.
- 1.9: Did not run the full `bun run test` suite; ran `bun run test:affected` and the explicit touched suites instead.
- 1.9: Tests temporarily override globalThis.setTimeout during each timeout test and restore it in finally; this assumes sequential tests within the file.
- 1.11: Once a clarify wait is aborted, Pipeline.update keeps suppressing phase changes for that Pipeline instance; intended because the command stops, but direct reuse of a Pipeline after an interrupt would stay in the interrupted phase.
- 1.11: Did not run bun run build or update docs/changeset/test timings (belongs to later tasks); clarify.test.ts grew as an integration fixture suite while its recorded timing remains the old fast value.
- 1.11: SIGTERM shares the tested handler path but only SIGINT is exercised end-to-end in new tests.
- 1.12: Did not run the full `bun run check` suite; only the touched suites, test:affected, format, lint and typecheck were run.
- 1.12: No changeset was added in this task.
- 1.13: Did not run the full `bun run check` full suite; only the affected unit tier and the touched `test/docs.test.ts` suite were run.
- 1.13: No template or plugin bundle changes were made, matching the approved design.
- review:loomwright: Could not run git diff, typecheck or tests in this session (shell permission denied); review is based on reading the change-branch files and surrounding code.
- review:loomwright: The two nice findings below were already raised in the previous review round and are still present; no functional or spec defect was found in the latest fixes.
- fix-loomwright-1-1: Ran format:check, lint, typecheck, the targeted clarify suite, and the full `bun run test`; all passed. Unrelated integration suites were not separately inspected beyond the full run.
- fix-loomwright-1-2: Did not run the full `bun run test` suite; ran the touched suites (pipeline-events, clarify), format:check, lint, and typecheck only.
- fix-loomwright-1-2: Matching normalized records back to pending ones uses step+question; duplicate step+question records are not expected because clarifications are upserted by that key.
- fix-loomwright-1-3: No changeset added; existing change changeset surface-clarify-waiting-state covers the branch.
- fix-loomwright-1-3: Full repo test suite not run; packages/tui suite (537 tests), format, lint and typecheck pass.
- fix-loomwright-1-4: An inbox answer that fails during a wait is not retried until the next safe point (consumeCommands); the prompt stays open for that file.
- fix-loomwright-1-4: Default answer discovery latency during a clarify wait is now up to ~250 ms.
- fix-loomwright-1-5: Ran targeted suites (answer, factory-commands-answers, clarify) plus format, lint and typecheck; did not run the full repository test suite.
- fix-loomwright-2-1: Did not run the full test suite; ran packages/cli/test/clarify.test.ts (36 pass), format:check, lint and typecheck.
- fix-loomwright-3-1: Ran format:check, lint, typecheck, test:fast and the adopt/clarify suites; did not run the full slow test suite.
- fix-loomwright-4-1: Did not run the full suite; ran format:check, lint, typecheck and packages/cli/test/clarify.test.ts only.
- fix-loomwright-4-1: Same race could apply to any future settle path; intake has no existing run record so only design's settle needed it now.
- fix-loomwright-4-2: Did not run the full `bun run test` suite; ran the touched suite, format, lint, and typecheck.
- fix-loomwright-4-2: The test takes ~1.6s, which should be fine for the integration suite but would exceed the 1.5s unit-tier timing threshold if it were in the unit tier.
- fix-loomwright-4-3: Did not run the full bun run test suite; ran the affected adopt and clarify suites plus format, lint and typecheck gates.
- fix-loomwright-5-1: docs/events.md and ADR-0050 still describe the formerly accepted duplicate-seq residual; left untouched to keep this fix scoped.
- fix-loomwright-5-1: Did not run the full `bun run test` suite; ran the directly affected suites plus format:check, lint and typecheck.
- fix-loomwright-5-2: Did not run the full test suite; ran the two directly affected suites (pipeline-events, factory) plus format, lint and typecheck.

## Usage

Total: 98.16M tokens (92.90M cache read, 280.5k out) · cost n/a over 44 sessions.

| Agent | Tokens | Share | Cost |
|---|---|---|---|
| implementer-loomwright | 41.21M | 42% | cost n/a |
| reviewer | 36.28M | 37% | cost n/a |
| architect | 16.25M | 17% | cost n/a |
| explorer | 3.05M | 3% | cost n/a |
| tester | 1.35M | 1% | cost n/a |
| orchestrator | 16.7k | 0% | cost n/a |

| Task or step | Tokens | Share | Cost |
|---|---|---|---|
| review:loomwright | 36.28M | 37% | cost n/a |
| context-packs | 8.10M | 8% | cost n/a |
| design | 7.93M | 8% | cost n/a |
| 1.11 | 5.96M | 6% | cost n/a |
| 1.8 | 4.82M | 5% | cost n/a |
| 1.2 | 4.68M | 5% | cost n/a |
| explore:loomwright | 3.05M | 3% | cost n/a |
| 1.1 | 2.95M | 3% | cost n/a |
| 1.6 | 2.89M | 3% | cost n/a |
| 1.13 | 2.56M | 3% | cost n/a |
| fix-loomwright-5-1 | 2.51M | 3% | cost n/a |
| 1.9 | 2.17M | 2% | cost n/a |
| fix-loomwright-4-1 | 2.15M | 2% | cost n/a |
| 1.7 | 1.36M | 1% | cost n/a |
| test-loomwright | 1.35M | 1% | cost n/a |
| fix-loomwright-1-2 | 956.5k | 1% | cost n/a |
| 1.5 | 932.3k | 1% | cost n/a |
| 1.4 | 893.5k | 1% | cost n/a |
| fix-loomwright-4-3 | 893.1k | 1% | cost n/a |
| fix-loomwright-1-4 | 755.5k | 1% | cost n/a |
| 1.12 | 702.8k | 1% | cost n/a |
| fix-loomwright-5-2 | 638.3k | 1% | cost n/a |
| fix-loomwright-3-1 | 636.4k | 1% | cost n/a |
| fix-loomwright-1-5 | 525.0k | 1% | cost n/a |
| fix-loomwright-2-1 | 511.0k | 1% | cost n/a |
| 1.10 | 506.0k | 1% | cost n/a |
| fix-loomwright-4-2 | 460.3k | 0% | cost n/a |
| 1.3 | 342.8k | 0% | cost n/a |
| reword | 218.6k | 0% | cost n/a |
| fix-loomwright-1-3 | 214.0k | 0% | cost n/a |
| fix-loomwright-1-1 | 181.6k | 0% | cost n/a |
| intake | 16.7k | 0% | cost n/a |

Top consumers: review:loomwright (36.28M), context-packs (8.10M), design (7.93M), 1.11 (5.96M), 1.8 (4.82M).
Retry overhead: 2.51M tokens (3%).
Wasted re-reads of unchanged files: 104.
