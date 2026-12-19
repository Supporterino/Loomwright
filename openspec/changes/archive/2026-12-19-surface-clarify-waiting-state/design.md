# Design — surface-clarify-waiting-state

## Context

The clarify callback runs inside `Pipeline.#call`'s session loop (`pipeline/context.ts`, after the
first `promptForHandoff` returns and before `agent.finished` is emitted). `design.ts` and its intake
callback call `askQuestions` (`pipeline/clarify.ts`), which calls `Ask` (CLI `main.ts::askText`,
readline on stdin). While that promise is pending the session is still in `Progress.#active`, so
`Progress.tick` keeps printing `running 1: design …`; `#call` computes `agent.finished.durationMs`
as `now - started`, counting the wait; and `emitQuestion` only runs after `askQuestions` returns, so
no event exists while the prompt waits. `status` renders only from `RunState`; the TUI renders
questions from the snapshot and run state; answers while a live driver owns the run travel through
`.factory/commands/<id>/` and are applied only by `consumeCommands` at phase boundaries.

Intake clarify runs before `intake` creates the run file and binds the stream, so no run id or
event log exists during an intake wait; only the terminal wait and timeout apply there.

## Decisions

1. **Waiting state lives on the Progress session, keyed by the agent step.** `Progress` gets
   waiting start/end methods taking a display label (the clarification step, e.g. `design`, which
   differs from the agent step `adopt`), the round's question count and the current question.
   A waiting session moves out of the `running` list into a waiting line
   `  ? waiting for your answer (<label>, <n> question[s]) · <wait elapsed> · <question first line>`
   (first line collapsed, capped so the line fits `HEARTBEAT_MAX`); the question line repeats on
   every heartbeat so it stays visible after scrolling. The heartbeat timer keeps running while a
   session waits. When other sessions, gates or installs are active, the tick still prints the
   `running N` line without the waiter and includes the waiting line in the same heartbeat text.
   Wait time is accumulated on the session and its busy start is shifted on resume, so the session
   elapsed pauses; `#call` subtracts the accumulated wait from `agent.finished.durationMs` (never
   negative). Rejected: a separate waiting timer (cannot tie to the session), pausing the heartbeat
   (the user loses the reminder), or counting waiters in `running` with a different icon (the
   running total and elapsed time stay misleading).

2. **Pending is a question status, persisted in run state and emitted as `question.raised` with
   `status: "pending"`.** `QuestionStatus`, `Clarification.status` and TUI `QuestionRow.status` gain
   `pending`; no new event type is added. Before a design/adopt clarify round asks (a run exists),
   the questions are upserted into `run.clarifications` as `pending`, both clarification files are
   rewritten (`questions.md` renders pending as `_(awaiting answer)_`), and one `question.raised`
   `pending` event is emitted per question. When `askQuestions` settles, the existing final
   `question.raised` records replace the pending rows via `upsertClarifications` and the new upsert
   behaviour in `protocol/snapshot.ts::reduce` (keyed by step+question; previously `question.raised`
   pushed, which would duplicate a settled pending row). `PROTOCOL_VERSION` stays `1`; an older
   reader fails enum validation on the pending payload and skips it per the documented reader rule,
   then sees the settled `question.raised`. Intake has no run/stream yet, so it records only the
   waiting heartbeat and timeout; its final records are replayed when the run is created as today.
   Rejected: a separate `question.asked` event (would still need pending status in run state for
   `status` and TUI parity), memory-only pending (status/events/TUI/crash recovery could not see
   it), a separate run-state field (the clarification record already carries status).

3. **`status` and the TUI read the persisted pending record.** `renderStatus`/`printRun` prints an
   awaiting-answer line naming the step, count and `loomwright tui (Q)` whenever
   `run.clarifications` has pending records; `status --json` already carries the run's
   clarifications. The TUI adds a pending branch to the question row rendering (`awaiting answer`,
   Enter hint), selects the first pending record when `Q` opens, and `Factory.answer` matches
   pending records in the shared `applyAnswerCommand` path, so a direct answer settles one without
   a driver.

4. **A live wait observes an answer in the inbox or in run state.** While a clarify prompt waits,
   the driver polls `.factory/commands/<id>/` and the round's pending records in run state (a short
   interval, injectable in tests). An inbox `answer` whose question matches a pending clarification
   of the waiting round is consumed using the same `applyAnswerCommand` + `question.answered` +
   clarification rewrite + file removal path that `consumeCommands` uses (extracted into a shared
   helper). For design and adopt waits the driver holds no `active.lock`, so `Factory.answer`
   applies the answer directly to run state under the run lock per ADR-0050, emits
   `question.answered` and rewrites the clarification files; the driver's run-state poll sees the
   settled pending record and closes the prompt. When a driver does hold `active.lock`,
   `Factory.answer` writes the inbox command instead. Answering the currently prompted question
   aborts that prompt's per-question controller, closing readline; answers for later pending
   questions of the round are recorded and skipped when their turn comes. Non-answer commands,
   invalid files and answers naming no pending question stay for `consumeCommands`. Rejected:
   making design/adopt waits hold `active.lock` or a wait marker only to force the inbox path
   (liveness and abort guards would change), the TUI writing run state directly while a driver
   holds `active.lock` (two concurrent writers), or making `Factory.answer` block until the driver
   applies it (the TUI must not wait for a driver).

5. **Cancellation, timeout and Ctrl-C share one prompt abort path.** `Ask` gains an optional
   `AbortSignal` (third parameter); CLI `askText` closes its readline interface on abort and
   resolves `undefined`. `askQuestions` runs each question under a per-question controller linked to
   the pipeline signal, a per-question timeout (`workflow.clarifyTimeoutMinutes` × 60 000 ms when
   positive) and an optional external-answer source, and on abort or timeout records the current
   question and each remaining question not already settled externally as `unanswered` (earlier
   answers, skips and answers recorded from outside the terminal are kept). Timeout prints a hint
   naming `loomwright tui (Q)` and continues as `--no-interactive` does (no follow-up prompt when
   nothing in the round was answered or skipped). `workflow.clarifyTimeoutMinutes` is an optional integer
   0–1440, default 0 = disabled, per question; the rendered initial config includes the key and no
   `schemaVersion` or migration change is needed. Both signal handlers (`core/src/factory.ts` and
   `cli/src/commands/pipeline-commands.ts`) ask the pipeline whether a clarify wait is active and
   for the bound change id: when both exist they print
   `answer in loomwright tui (Q), then loomwright resume <id>` instead of the generic message;
   intake has no id and keeps the generic message. Rejected: a round-wide deadline (a slow answer
   would consume the budget for every later question), aborting the whole call on timeout (the run
   must continue as non-interactive does).

6. **Stale pending records are normalized when a run is picked up again.** A helper normalizes
   every `pending` clarification to `unanswered` (rewriting clarification files) at the start of
   driving a run (resume/re-entry), so a crash between persist and settle cannot leave a permanent
   awaiting state. `unansweredQuestions` filters only `answered` and `skipped` records, so a pending
   question is asked again.

7. **Docs, ADR and release bookkeeping.** Update `docs/events.md`, `docs/cli.md`, `docs/tui.md`,
   `README.md` and `ARCHITECTURE.md`; add ADR `0062-clarify-waiting-state.md` with its index row and
   a minor changeset for `@loomwright/cli`. No template or plugin bundle changes are needed.

## Contract changes

None configured. Internal surfaces that change:

- Protocol: `QuestionStatus` includes `pending`; `RunSnapshot.questions[].status` includes
  `pending`; `reduce` upserts `question.raised` by step and question; `PROTOCOL_VERSION` stays `1`.
- Core: `Clarification.status` includes `pending`; `Ask` takes an optional `AbortSignal`;
  `askQuestions` accepts signal/timeout/external-answer hooks; `Progress` gains waiting state and
  waiting heartbeat lines.
- CLI/TUI: `status` prints an awaiting-answer line for pending clarifications; TUI `QuestionRow`
  accepts `pending`.
- Config: new optional `workflow.clarifyTimeoutMinutes` (integer 0–1440, default 0); rendered
  initial config and generated JSON schema include it; no schema-version bump.

## Risks

- **Older event readers** validate the `question.raised` payload with the old enum and skip a
  pending line; they still see the settled `question.raised`. `PROTOCOL_VERSION` stays `1` because
  the existing values keep their meaning and readers already skip unparseable payloads. Streams
  without questions or without pending events replay unchanged.
- **Answer races while waiting.** The driver polls the command inbox and run state during a clarify
  wait; other commands stay queued until the next safe point. Tests inject the poll interval and
  clock. While a live driver holds `active.lock`, the TUI writes only the inbox; during design and
  adopt waits no `active.lock` is held, so `Factory.answer` applies the answer directly to run
  state under the run lock (ADR-0050) and the driver only reads it, avoiding concurrent writers.
  The live-wait answer test exercises a run with no `active.lock` (the production design/adopt
  path) rather than claiming active.
- **Readline cancellation** depends on closing the interface resolving/rejecting the pending
  question in Bun/Node. `askText` must guarantee the promise resolves `undefined` on abort; the
  test uses an injected stream or a spawned process. Only the first SIGINT is handled by the
  existing `process.once` handlers; a second signal still terminates.
- **Intake has no run id or event stream during clarify.** Pending status, events, TUI answering
  and the change-id guidance cannot apply there; intake gets the waiting heartbeat, timeout and
  prompt cancellation, and the generic interrupt message.
- **Golden fixtures and frames.** Existing event goldens and TUI snapshots do not contain clarify
  waits, so they should stay byte-identical; a new pending-question frame or event needs the
  fixture updated in its task. New tests go into existing test files, avoiding `test/timings.json`
  churn; if a new test file is added, run `bun run test:timings`.
- **`clarifyTimeoutMinutes` is per question.** A user answering each prompt before the limit never
  times out; an unattended wait records the remaining unsettled questions unanswered, keeps any
  answers already recorded, and continues.
