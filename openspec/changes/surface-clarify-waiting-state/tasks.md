# Tasks — surface-clarify-waiting-state

Every task runs `bun run format` and leaves `bun run check` green. The unit-tier gate
(`bun run test:affected`) runs only fast test files, so run touched integration suites explicitly
with `bun test <path>`. If a task adds a new test file, record its timing with
`bun run test:timings`. No template or plugin bundle change is needed; the changeset is added in
the last task.

## 1. loomwright

- [ ] 1.1 Add the `pending` question status to the protocol and make `reduce` upsert `question.raised` by step and question without bumping `PROTOCOL_VERSION`; cover pending parse, replay and parity in protocol tests
  - repo: loomwright
  - deps: none
  - touches: packages/protocol/src/events.ts, packages/protocol/src/snapshot.ts, packages/protocol/test/events.test.ts, packages/protocol/test/reduce.test.ts
- [ ] 1.2 Add `pending` to the run-state `Clarification` schema and extend `Ask`/`askQuestions` in core with an abort signal, a per-question timeout and an external-answer race; settle current and remaining questions as `unanswered` on abort/timeout, render pending as `_(awaiting answer)_`, make `unansweredQuestions` ignore only answered/skipped, add a pending-normalization helper, and unit-test these in the clarify suite
  - repo: loomwright
  - deps: none
  - touches: packages/core/src/state/run.ts, packages/core/src/pipeline/clarify.ts, packages/core/src/io.ts, packages/cli/test/clarify.test.ts
- [ ] 1.3 Add `workflow.clarifyTimeoutMinutes` (optional integer 0–1440, default 0) to the config schema and rendered initial config, with range/default/schema tests and no schema-version bump
  - repo: loomwright
  - deps: none
  - touches: packages/core/src/config/schema.ts, packages/core/src/config/render.ts, packages/core/test/context-v3.test.ts
- [ ] 1.4 Add the waiting state to `Progress`: waiting sessions are excluded from the running count and elapsed agent time, the heartbeat prints the waiting line with wait elapsed and the capped first line of the current question, keeps ticking while waiting, and clears waiting on stop; cover waiting/running mixing, question repetition/cap and wait-time accounting in progress tests
  - repo: loomwright
  - deps: none
  - touches: packages/core/src/pipeline/progress.ts, packages/core/test/progress.test.ts
- [ ] 1.5 Make CLI `askText` accept an optional `AbortSignal`, close its readline interface on abort and resolve `undefined`, and test the cancellation with an injected stream or spawned process
  - repo: loomwright
  - deps: 1.2
  - touches: packages/cli/src/main.ts, packages/cli/test/clarify.test.ts
- [ ] 1.6 Wire the clarify wait through `Pipeline` and `design`/intake: mark the session waiting in `Progress` (label, count, current question), persist pending clarifications and emit pending `question.raised` before asking when a run exists, settle records and emit the final `question.raised` after prompting, skip pending persistence for intake, and subtract wait time from `agent.finished.durationMs`; cover the waiting heartbeat, duration exclusion, pending record/event lifecycle and intake wait in pipeline tests
  - repo: loomwright
  - deps: 1.1, 1.2, 1.4
  - touches: packages/core/src/pipeline/context.ts, packages/core/src/pipeline/design.ts, packages/core/src/pipeline/clarify.ts, packages/cli/test/clarify.test.ts, packages/cli/test/pipeline-progress.test.ts, packages/core/test/pipeline-events.test.ts
- [ ] 1.7 Update the TUI questions pane for pending records: `QuestionRow` accepts `pending`, pending rows render as awaiting answer with an Enter hint, `openQuestions` selects the first pending record, and pending snapshot rows are covered in controls/view-model/facts tests (add a pending frame state if a snapshot is added)
  - repo: loomwright
  - deps: 1.1, 1.2
  - touches: packages/tui/src/model/view-model.ts, packages/tui/src/controls/questions.tsx, packages/tui/test/controls.test.ts, packages/tui/test/view-model.test.ts, packages/tui/test/facts.test.ts, packages/tui/test/frame-states.ts, packages/tui/test/fixtures/frames/**
- [ ] 1.8 Consume a matching inbox `answer` while a clarify prompt waits: extract the shared answer-application helper used by `consumeCommands`, poll `.factory/commands/<id>/` during the wait, apply answers matching pending questions of the waiting round (current answer closes the prompt, later answered questions are skipped), leave other commands for the next safe point, and test TUI/`Factory.answer` unblocking plus later-question and untouched-command cases
  - repo: loomwright
  - deps: 1.2, 1.6
  - touches: packages/core/src/pipeline/design.ts, packages/core/src/pipeline/clarify.ts, packages/core/src/pipeline/drive.ts, packages/core/src/pipeline/answer.ts, packages/cli/test/clarify.test.ts, packages/core/test/answer.test.ts
- [ ] 1.9 Apply `workflow.clarifyTimeoutMinutes` to design and intake prompts: convert the value to a per-question timeout, record the current and remaining questions `unanswered` on expiry, keep earlier answers, continue without a follow-up clarify turn when nothing was answered or skipped, print the `loomwright tui (Q)` hint, and test timeout continuation, earlier answers and intake
  - repo: loomwright
  - deps: 1.2, 1.3, 1.6
  - touches: packages/core/src/pipeline/design.ts, packages/core/src/pipeline/clarify.ts, packages/cli/test/clarify.test.ts, packages/cli/test/pipeline-progress.test.ts
- [ ] 1.10 Print the awaiting-answer line in `status` for pending clarifications (step, question count, `loomwright tui (Q)`), keep `status --json` carrying the pending record, and cover pending and settled status output in state-commands tests
  - repo: loomwright
  - deps: 1.2, 1.6
  - touches: packages/cli/src/commands/state-commands.ts, packages/cli/test/state-commands.test.ts
- [ ] 1.11 Print the clarify next-step guidance on Ctrl-C/SIGTERM when a wait is tied to a change: expose the pipeline's waiting state and bound id, share the interrupt message in the core `Factory` and CLI `withPipeline` signal handlers, cancel the prompt via the ask signal, settle pending questions to `unanswered` and stop resumable in the current phase (intake keeps the generic message); test design guidance, TUI answer plus resume, and intake
  - repo: loomwright
  - deps: 1.2, 1.5, 1.6
  - touches: packages/core/src/pipeline/context.ts, packages/core/src/factory.ts, packages/cli/src/commands/pipeline-commands.ts, packages/cli/test/clarify.test.ts, packages/core/test/factory.test.ts, packages/core/test/pipeline-events.test.ts
- [ ] 1.12 Normalize stale `pending` clarifications to `unanswered` (and rewrite both clarification files) when a run is picked up again, and test resume normalization plus re-asking a pending question
  - repo: loomwright
  - deps: 1.2, 1.6, 1.8
  - touches: packages/core/src/pipeline/drive.ts, packages/core/src/pipeline/clarify.ts, packages/cli/test/pipeline-recovery.test.ts, packages/cli/test/clarify.test.ts
- [ ] 1.13 Document the waiting state in `docs/events.md`, `docs/cli.md`, `docs/tui.md`, `README.md` and `ARCHITECTURE.md`, add ADR `0062-clarify-waiting-state.md` with its index row, add the minor changeset for `@loomwright/cli`, and cover the docs checks in `test/docs.test.ts`
  - repo: loomwright
  - deps: 1.1, 1.2, 1.3, 1.4, 1.5, 1.6, 1.7, 1.8, 1.9, 1.10, 1.11, 1.12
  - touches: docs/events.md, docs/cli.md, docs/tui.md, README.md, ARCHITECTURE.md, docs/decisions/0062-clarify-waiting-state.md, docs/decisions/README.md, .changeset/surface-clarify-waiting-state.md, test/docs.test.ts
