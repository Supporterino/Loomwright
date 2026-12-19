# 0062 — Clarify waiting state: waiting heartbeat, pending questions and timeout

## Context

While a clarify prompt waits on stdin during design or intake, the session stays registered as
active: the 30-second heartbeat keeps printing `running 1: design …` as though an agent turn were
running, and the session elapsed time and `agent.finished.durationMs` count the wait. After the
prompt scrolls away a waiting run looks hung. No event records that a human answer is needed, so
`status`, `events` and the TUI cannot show the wait, and answers sent from the TUI while a live
driver owns the run travel through `.factory/commands/<id>/` and apply only at the next phase
boundary. Intake clarify runs before a run file or event stream exists, so only the terminal
wait, timeout and cancellation apply there.

## Decision

1. **Waiting state lives on the Progress session, keyed by the agent step.** `Progress` gains
   waiting start/end methods taking a display label (the clarification step, e.g. `design`), the
   round's question count and the current question. A waiting session moves out of the `running`
   list into `  ? waiting for your answer (<label>, <n> question[s]) · <wait elapsed> · <question
   first line>`; the question's first line is whitespace-collapsed and capped so the line fits the
   heartbeat limit, and repeats on every heartbeat so it stays visible after scrolling. The
   heartbeat timer keeps running while a session waits; other active sessions, gates or installs
   still print their `running N` line in the same heartbeat text without the waiter. Wait time is
   accumulated on the session and its busy start is shifted on resume, and `agent.finished.durationMs`
   subtracts the wait (never negative). Rejected: a separate waiting timer (cannot tie to the
   session), pausing the heartbeat (the user loses the reminder), or counting waiters in `running`
   with a different icon (the running total and elapsed time stay misleading).

2. **Pending is a question status, persisted in run state and emitted as `question.raised`.**
   `QuestionStatus`, `Clarification.status` and TUI `QuestionRow.status` gain `pending`; no new
   event type is added. Before a design/adopt clarify round asks (a run exists), the questions are
   upserted into `run.clarifications` as `pending`, both clarification files are rewritten
   (`questions.md` renders pending as `_(awaiting answer)_`), and one `question.raised` with
   `status: "pending"` is emitted per question. Settling replaces each pending row via
   `upsertClarifications` and the upsert behaviour in `protocol/snapshot.ts::reduce` (keyed by
   step and question; `question.raised` previously pushed, which would duplicate a settled pending
   row). `PROTOCOL_VERSION` stays `1`; an older reader fails enum validation on the pending payload
   and skips it per the documented reader rule, then sees the settled `question.raised`. Intake
   has no run or stream yet, so it records only the waiting heartbeat and timeout; its final
   records replay when the run is created. Rejected: a separate `question.asked` event (would
   still need pending status in run state for `status` and TUI parity), memory-only pending
   (status, events, TUI and crash recovery could not see it), a separate run-state field (the
   clarification record already carries status).

3. **`status` and the TUI read the persisted pending record.** `renderStatus`/`printRun` prints an
   awaiting-answer line naming the step, question count and `loomwright tui (Q)` whenever
   `run.clarifications` has pending records; `status --json` already carries the run's
   clarifications. The TUI adds a pending branch to the question row rendering (`awaiting answer`,
   Enter hint), selects the first pending record when `Q` opens, and `Factory.answer` matches
   pending records in the shared `applyAnswerCommand` path, so a direct answer settles one without
   a driver.

4. **A live wait consumes a matching inbox answer.** While a clarify prompt waits, the driver polls
   `.factory/commands/<id>/` (a short interval, injectable in tests) and consumes `answer`
   commands whose question matches a pending clarification of the waiting round, using the same
   `applyAnswerCommand` + `question.answered` + clarification rewrite + file removal path that
   `consumeCommands` uses (extracted into a shared helper). Answering the currently prompted
   question aborts its per-question controller, closing readline; answers for later pending
   questions of the round are recorded and skipped when their turn comes. Non-answer commands,
   invalid files and answers naming no pending question stay for `consumeCommands`. Rejected: the
   TUI writing run state directly while a driver is live (two writers, against ADR-0046/0050), or
   making `Factory.answer` block until the driver applies it (the TUI must not wait for a driver).

5. **Cancellation, timeout and Ctrl-C share one prompt abort path.** `Ask` gains an optional
   `AbortSignal` (third parameter); CLI `askText` closes its readline interface on abort and
   resolves `undefined`. `askQuestions` runs each question under a per-question controller linked
   to the pipeline signal, a per-question timeout (`workflow.clarifyTimeoutMinutes` × 60 000 ms
   when positive) and an optional external-answer source, and on abort or timeout records the
   current and remaining questions as `unanswered`. Timeout prints a hint naming
   `loomwright tui (Q)` and continues as `--no-interactive` does (no follow-up prompt when nothing
   in the round was answered or skipped; earlier answers are kept). `workflow.clarifyTimeoutMinutes`
   is an optional integer 0–1440, default 0 = disabled, per question; the rendered initial config
   includes the key and no `schemaVersion` or migration change is needed. Both signal handlers
   ask the pipeline whether a clarify wait is active and for the bound change id: when both exist
   they print `answer in loomwright tui (Q), then loomwright resume <id>` instead of the generic
   message; intake has no id and keeps the generic message. Rejected: a round-wide deadline (a
   slow answer would consume the budget for every later question), aborting the whole call on
   timeout (the run must continue as non-interactive does).

6. **Stale pending records are normalized when a run is picked up again.** A helper normalizes
   every `pending` clarification to `unanswered` (rewriting both clarification files) at the start
   of driving a run (resume/re-entry), so a crash between persist and settle cannot leave a
   permanent awaiting state. `unansweredQuestions` filters only `answered` and `skipped` records,
   so a pending question is asked again.

7. **Docs, ADR and release bookkeeping.** `docs/events.md`, `docs/cli.md`, `docs/tui.md`,
   `README.md` and `ARCHITECTURE.md` describe the waiting state; ADR 0062 is indexed and a minor
   changeset covers `@loomwright/cli`. No template or plugin bundle changes are needed.

## Consequences

- A waiting run shows `waiting for your answer` with the question line and elapsed wait instead of
  a growing `running` entry; wait time is never counted as agent duration.
- `status`, `status --json`, `events`, `questions.md` and the TUI can show a pending question
  before it is settled, and `reduce` updates that row in place without duplicates.
- An answer from the TUI during a live wait closes the prompt without a terminal keystroke; other
  inbox commands keep waiting for the next safe point.
- Existing configs and streams without pending questions work unchanged; `PROTOCOL_VERSION` stays
  `1`, and older readers skip the pending line then see the settled one.
- A stale `pending` record from a crash is normalized to `unanswered` on resume and asked again,
  so it cannot strand a run in an awaiting state.
- Intake clarify has no run id or event stream: it gets the waiting heartbeat, timeout and prompt
  cancellation, but no pending record, TUI answering or change-id interrupt guidance.
- The inbox polling while waiting keeps the existing residual second-writer race; tests inject the
  poll interval and clock.
