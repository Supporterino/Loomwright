# clarify-waiting-state Specification

## Purpose

TBD - created by archiving change surface-clarify-waiting-state. Update Purpose after archive.

## Requirements

### Requirement: Waiting clarify prompts are shown instead of running sessions
While a clarify prompt waits for an answer, the heartbeat SHALL report the step as waiting:
`waiting for your answer (<step>, <n> question[s])` followed by the elapsed wait time. A waiting
session MUST NOT be counted in the `running N` total, and when no other session, gate or install
runs the heartbeat SHALL print only the waiting line.

#### Scenario: A long clarify wait prints a waiting heartbeat
- **WHEN** design waits 2 h 51 m for an answer to one question and the 30-second heartbeat ticks
- **THEN** the heartbeat text contains `waiting for your answer (design, 1 question)` and `2h51m`
- **AND** the heartbeat does not contain `running`

#### Scenario: Waiting and running work are counted separately
- **WHEN** one session waits on a clarify answer while another session, gate or install is still running and the heartbeat ticks
- **THEN** the `running` line counts only the non-waiting entries
- **AND** a waiting line for the waiting step is reported in the same tick

#### Scenario: Intake clarify waits before the run exists
- **WHEN** the intake orchestrator lists an open question and intake waits for an answer
- **THEN** the heartbeat shows `waiting for your answer (intake, 1 question)` and repeats the question line
- **AND** no run-state clarification or event is created for that wait

### Requirement: The heartbeat repeats the pending question
Every waiting heartbeat SHALL include the first line of the question currently prompted, with
whitespace collapsed and capped so the heartbeat line stays within its 220-character limit. The
repeated line keeps the question visible after earlier terminal output has scrolled away.

#### Scenario: The first question line repeats on every heartbeat
- **WHEN** design waits on the multi-line question `Which storage backend?\nPrefer Postgres.` and two heartbeats tick
- **THEN** each heartbeat line contains `Which storage backend?`
- **AND** neither heartbeat line contains `Prefer Postgres.`

#### Scenario: A long question is capped
- **WHEN** a waiting heartbeat repeats a question line longer than the heartbeat limit
- **THEN** the heartbeat line is at most 220 characters and ends with the truncation mark
- **AND** the full question text is not printed in the heartbeat

### Requirement: Waiting time is not counted as agent time
Time spent waiting for a clarify answer SHALL be excluded from the agent session's elapsed time and
from its `agent.finished.durationMs`. Only actual agent work SHALL accumulate as agent duration;
waiting SHALL appear only as waiting elapsed time.

#### Scenario: The heartbeat session elapsed pauses while waiting
- **WHEN** a session worked 2 minutes, then waits 10 minutes, and the heartbeat ticks
- **THEN** the waiting line shows 10 minutes of wait elapsed
- **AND** the session is not shown under `running` with growing elapsed time

#### Scenario: `agent.finished` excludes the wait
- **WHEN** an agent turn works for 2 minutes, waits 10 minutes for an answer, then works 1 more minute
- **THEN** `agent.finished.durationMs` reports 3 minutes on the injected clock, not 13 minutes
- **AND** after the answer the session elapsed resumes from its 2-minute work time

### Requirement: Pending questions are recorded before the prompt waits
When a run exists (design or adopt), before waiting on a clarify round the CLI SHALL persist every
question to be asked in run state with status `pending`, rewrite both clarification files, and emit
one `question.raised` event with status `pending` per question. Settling SHALL replace each
pending record with its final `answered`, `skipped` or `unanswered` status, leaving no pending
record.

#### Scenario: Pending is recorded and announced before asking
- **WHEN** the architect's design handoff lists one open question and design starts the clarify prompt
- **THEN** before the prompt resolves, the run state clarification has status `pending`
- **AND** `openspec/changes/<id>/questions.md` shows `_(awaiting answer)_`
- **AND** the event stream contains `question.raised` with status `pending` for that step and question

#### Scenario: Settling replaces the pending record
- **WHEN** the user answers `Postgres` at the design prompt
- **THEN** the clarification record and event stream carry status `answered` with answer `Postgres`
- **AND** no clarification record remains `pending`

#### Scenario: Pending status is additive for the protocol
- **WHEN** `RunEvent.parse` parses `question.raised` with `status: "pending"` and `reduce` replays it
- **THEN** it validates with `PROTOCOL_VERSION` still `1` and the snapshot question carries `pending`
- **AND** a stream without pending questions reduces as before

### Requirement: `status`, `events` and `questions.md` show the waiting question
While a clarification is pending, `loomwright status <id>` SHALL print an awaiting-answer line
naming the step, question count and `loomwright tui (Q)`. `status --json` SHALL include the pending
record, `loomwright events` SHALL print its pending `question.raised` line, and `questions.md` SHALL
render a pending record as `_(awaiting answer)_`.

#### Scenario: status reports the pending question
- **WHEN** `loomwright status <id>` runs while a design clarification is pending
- **THEN** the output contains an awaiting-answer line with the step, the question count and `loomwright tui (Q)`
- **AND** the JSON run document lists the clarification with status `pending`

#### Scenario: events prints the pending question line
- **WHEN** `loomwright events <id>` prints the stream while a question is pending
- **THEN** the printed `question.raised` event parses with status `pending`

#### Scenario: status shows no awaiting line after settling
- **WHEN** every clarification is `answered`, `skipped` or `unanswered`
- **THEN** `loomwright status <id>` prints no awaiting-answer line for the run

### Requirement: The snapshot and TUI replay pending questions without duplicates
`reduce` SHALL upsert `question.raised` by step and question so a pending row is updated in place by
its settled event, and the snapshot question status SHALL include `pending`. The TUI questions pane
SHALL list pending records as awaiting answer, select the first pending record when `Q` opens,
accept `Enter` to answer one, and send it through `Factory.answer`.

#### Scenario: Reduce upserts a repeated question
- **WHEN** `reduce` replays `question.raised` pending then `question.raised` answered for the same step and question
- **THEN** the snapshot has one question row with status `answered` and the answer

#### Scenario: Parity holds while pending
- **WHEN** a checkpoint is taken while the run state holds a pending clarification
- **THEN** the snapshot reduced up to that checkpoint equals the projected run state including the pending question

#### Scenario: The TUI selects and renders a pending question
- **WHEN** `Q` opens the questions pane for a run whose first record is pending
- **THEN** the pending record is selected and rendered as awaiting answer with an Enter answer hint

#### Scenario: A direct answer settles a pending record
- **WHEN** `Factory.answer` is called with the question and an answer while no live driver owns the run
- **THEN** the pending record becomes `answered`, one `question.answered` is appended, and both clarification files are rewritten

### Requirement: A live clarify prompt is unblocked by a TUI answer
While a clarify prompt waits, the driver SHALL consume an `answer` in
`.factory/commands/<id>/` matching a pending question and observe pending questions settled
directly in run state (as `Factory.answer` does when no live driver holds `active.lock`). It SHALL
apply inbox answers through the shared clarification-answer path, close the prompt when its own
question is answered, skip questions already answered, and leave other commands for the next safe
point.

#### Scenario: A TUI answer resolves the waiting prompt
- **WHEN** a run waits at a design clarify prompt and the TUI calls `Factory.answer` with that question and answer
- **THEN** `Factory.answer` applies the answer directly to run state because no live driver holds `active.lock` (no inbox command is written), records the question as `answered`, emits `question.answered`, and rewrites the clarification files
- **AND** the waiting driver observes the settled record on its run-state poll, closes the prompt, and the agent follow-up turn receives the answer and the run continues without a terminal keystroke

#### Scenario: A later pending question can be answered first
- **WHEN** two questions are pending and an answer for the second one arrives from the inbox or a direct run-state write while the prompt waits on the first
- **THEN** the second record becomes answered and the prompt keeps waiting on the first
- **AND** when the question loop reaches the second question it uses the recorded answer without prompting

#### Scenario: Other inbox commands wait for a safe point
- **WHEN** the inbox holds a `pause` command, a `reword` command, an invalid file or an answer that names no pending question while the prompt waits
- **THEN** the prompt is not interrupted by it and the file stays for `consumeCommands` at the next safe point

### Requirement: `workflow.clarifyTimeoutMinutes` bounds the wait
`factory.config.jsonc` SHALL accept optional `workflow.clarifyTimeoutMinutes`, an integer 0–1440
defaulting to 0. Zero disables the timeout; a positive value is the per-question wait limit in
minutes. Existing configs MUST keep working with no schema-version bump, and the rendered initial
config and generated JSON schema SHALL include the key.

#### Scenario: The default leaves the wait unbounded
- **WHEN** `workflow.clarifyTimeoutMinutes` is absent and no answer arrives
- **THEN** `workflow.clarifyTimeoutMinutes` parses as `0`, the prompt keeps waiting, and no timeout hint is printed

#### Scenario: Rendered config and schema expose the key
- **WHEN** `renderInitialConfig` renders a workspace or the generated config JSON schema is read
- **THEN** the workflow line contains `"clarifyTimeoutMinutes": 0` and the schema exposes the property

#### Scenario: Values outside the range are rejected
- **WHEN** `workflow.clarifyTimeoutMinutes` is `-1`, `1441` or `"5"`
- **THEN** config loading fails with a validation issue for `workflow.clarifyTimeoutMinutes`

### Requirement: A clarify timeout records unanswered and continues
When a prompt reaches `workflow.clarifyTimeoutMinutes`, the CLI SHALL cancel it, record the current
question and each remaining question not already settled by an answer or skip as `unanswered`, and
continue as `--no-interactive` does; when nothing in the round was answered or skipped, no clarify
follow-up turn SHALL run. It SHALL print a hint naming `loomwright tui (Q)`. Earlier answers, skips
and answers already recorded from outside the terminal MUST be kept.

#### Scenario: A timeout records unanswered and continues
- **WHEN** `clarifyTimeoutMinutes` is positive, one design question is pending, and no answer arrives within the limit
- **THEN** the prompt closes, the question is recorded `unanswered`, and no pending record or pending event remains
- **AND** the run continues without a clarify follow-up turn
- **AND** output contains `loomwright tui` and `Q`

#### Scenario: Earlier answers survive a later timeout
- **WHEN** a round has two questions, the first is answered and the second times out
- **THEN** the first is `answered`, the second is `unanswered`, and the follow-up clarify prompt carries the first answer

#### Scenario: An external answer to a later question survives a timeout
- **WHEN** a round has two questions, the first times out, and the second was already answered from outside the terminal
- **THEN** the first is `unanswered`, the second is `answered`, and the external answer is kept

#### Scenario: Timeout applies to intake too
- **WHEN** intake waits past the timeout for an answer
- **THEN** intake's questions are recorded `unanswered`, the run continues, and the hint is printed

### Requirement: Ctrl-C during a clarify prompt prints the next step
When SIGINT or SIGTERM arrives during a clarify wait tied to a change, the CLI SHALL print
`answer in loomwright tui (Q), then loomwright resume <id>` with that change id, cancel the prompt,
settle pending questions to `unanswered`, rewrite the clarification files, and stop resumable in
the current phase. During intake, before a change id exists, the existing interrupt message SHALL
remain.

#### Scenario: Ctrl-C during a design prompt prints the resume guidance
- **WHEN** SIGINT arrives while design waits for an answer to change `add-health`
- **THEN** the CLI prints `answer in loomwright tui (Q), then loomwright resume add-health`
- **AND** the pending question is recorded `unanswered` and the clarification files are rewritten
- **AND** the run stops in phase `design` with exit code 6 and its branches kept

#### Scenario: Answering in the TUI after Ctrl-C and resuming works
- **WHEN** the run stopped on Ctrl-C with an unanswered question, the user answers it in `loomwright tui (Q)`, and runs `loomwright resume <id>`
- **THEN** the recorded answer is present in the run state and clarification files
- **AND** resume does not ask that question again

#### Scenario: Ctrl-C during intake keeps the generic message
- **WHEN** SIGINT arrives while intake waits on a question before a run id exists
- **THEN** the prompt closes and the existing `interrupt: stopping safely` message is printed
- **AND** no guidance names a change id that does not exist

### Requirement: Stale pending questions are normalized on resume
A `pending` clarification left by a process that stopped without settling it SHALL be normalized to
`unanswered` when a run is picked up again, with both clarification files rewritten. Only `answered`
and `skipped` records SHALL filter a question out of the next ask; a `pending` record MUST be asked
again.

#### Scenario: Resume normalizes a stale pending record
- **WHEN** a run file contains a design clarification with status `pending`, no process is waiting, and `loomwright resume <id>` runs
- **THEN** the record becomes `unanswered` before asking continues and both clarification files show `_(not answered yet)_`

#### Scenario: A pending question is asked again
- **WHEN** `unansweredQuestions` is called with a handoff question whose existing record is `pending`
- **THEN** the question is returned as still to ask

### Requirement: Docs and ADR record the waiting behaviour
`docs/events.md` SHALL document the pending status, upsert replay and waiting heartbeat.
`docs/cli.md` SHALL document the waiting heartbeat, `workflow.clarifyTimeoutMinutes`, the status
awaiting line and Ctrl-C guidance. `docs/tui.md` SHALL document pending records and inbox answers
unblocking a live wait. `README.md` SHALL list the config key. ADR
`0062-clarify-waiting-state.md` SHALL be indexed in `docs/decisions/README.md`; a changeset SHALL
be added.

#### Scenario: The docs describe the waiting state
- **WHEN** `docs/events.md`, `docs/cli.md`, `docs/tui.md` and `README.md` are read
- **THEN** they contain `pending`, `waiting for your answer`, `clarifyTimeoutMinutes`, `answer in loomwright tui (Q)` and the awaiting-question behaviour

#### Scenario: ADR-0062 is valid and indexed
- **WHEN** `docs/decisions/0062-clarify-waiting-state.md` and the decisions index are read
- **THEN** the ADR has Context, Decision and Consequences and the index has its row
