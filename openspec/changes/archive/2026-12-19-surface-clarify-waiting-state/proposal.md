# Proposal: Surface the clarify waiting state

## Why

In Loomwright 1.7.0, when the architect raises an `openQuestions` entry during `design`, the CLI
prints the clarify prompt once and then waits on stdin while the session is still registered as
active. The 30-second heartbeat keeps printing `running 1: design 3h34m · edit · 4.53M tok`, so
after the prompt scrolls away a waiting run looks like a hung agent turn. No event records that a
human answer is needed, so `status`, `events` and the TUI cannot show the wait, and the idle
session's elapsed time keeps growing as agent time.

The same wait happens for `clarify` during intake. The run only ends when the user interrupts the
terminal, and the question is then recorded `unanswered`.

## What Changes

- While a clarify prompt waits, the heartbeat reports `waiting for your answer (<step>, <n>
  question[s]) · <elapsed> · <first line of the question>` instead of counting the session as
  running. The waiting session is excluded from the `running N` total, the question's first line is
  repeated on every heartbeat so it stays visible after scrolling, and the wait time is excluded
  from the session's elapsed time and from `agent.finished.durationMs`.
- Before a design/adopt clarify prompt waits, each question is persisted in run state with status
  `pending`, the clarification files are rewritten, and a `question.raised` event with status
  `pending` is emitted per question. Settling replaces the pending record with `answered`,
  `skipped` or `unanswered`; `reduce` upserts `question.raised` by step and question.
- `loomwright status <id>` prints an awaiting-answer line naming the step, question count and
  `loomwright tui (Q)`. `status --json` and `events` expose the pending record.
- The TUI questions pane renders pending records as awaiting answer, selects the first pending
  record for `Q`, and accepts an answer through `Factory.answer`. While a driver waits on stdin,
  it polls the command inbox and the round's pending records in run state, applies an answer
  matching a pending question of the waiting round through the shared answer path, and closes the
  prompt. During design and adopt waits no `active.lock` is held, so `Factory.answer` writes run
  state directly and the run-state poll closes the prompt.
- Add optional `workflow.clarifyTimeoutMinutes` (integer 0–1440, default 0 = disabled, per
  question). On timeout the current question and each remaining question not already settled
  externally are recorded `unanswered` (existing answers are kept), the run continues as
  `--no-interactive` does, and a hint names `loomwright tui (Q)`. The rendered initial config and
  generated JSON schema include the key; no schema-version bump or migration.
- On Ctrl-C during a clarify wait for a change, the CLI prints `answer in loomwright tui (Q), then
  loomwright resume <id>`, cancels the prompt, settles pending questions to `unanswered` and stops
  resumable in the current phase. Intake keeps the existing generic interrupt message.
- Pending records left by a crash are normalized to `unanswered` when a run is picked up again and
  are asked again.
- Documentation (`docs/events.md`, `docs/cli.md`, `docs/tui.md`, `README.md`), ADR 0062, and a
  changeset.

## Capabilities

### New Capabilities

- `clarify-waiting-state`: the clarify waiting heartbeat, repeat and time accounting; pending
  question records and events; `status`/TUI visibility and answering a live wait from the inbox;
  `workflow.clarifyTimeoutMinutes`; Ctrl-C guidance; and stale pending normalization.

### Modified Capabilities

- none

## Impact

- **Repos:** `loomwright` only.
- **APIs:** protocol `QuestionStatus` and `RunSnapshot.questions` gain `pending`, and `reduce`
  upserts `question.raised`; core `Clarification.status` gains `pending`; `Ask` accepts an optional
  `AbortSignal`, and `askQuestions` gains signal/timeout/external-answer support; `Progress` gains
  waiting state and tick lines; TUI `QuestionRow.status` gains `pending`. No HTTP, OpenAPI or other
  workspace contracts are configured.
- **Config:** new optional `workflow.clarifyTimeoutMinutes` (integer 0–1440, default 0); no
  `schemaVersion` bump or migration; rendered initial config and generated JSON schema include it.
- **Contracts:** none configured.
- **Data:** `.factory/runs/<id>.json` clarifications may hold `pending` while a prompt waits; old
  run files parse unchanged and no migration is needed. Event streams gain `question.raised`
  payloads with `status: "pending"`; `PROTOCOL_VERSION` stays `1`, and the reducer replaces the
  pending row with the settled one.
- **Tests:** protocol events/reduce, core clarify/progress/context/schema, CLI clarify/status/
  pipeline, TUI controls/view-model/facts/frames, and docs tests.
- **Release:** a minor changeset for `@loomwright/cli`; no template or plugin bundle change.
