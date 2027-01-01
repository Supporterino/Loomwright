# factory-tui Specification

## Purpose
TBD - created by archiving change implement-factory-tui. Update Purpose after archive.

## Requirements

### Requirement: The `tui` command opens the current workspace

The CLI SHALL add `loomwright tui [--replay <file>] [--once] [--ascii]` (the `ai-factory` alias
runs the same command) and register it in the command table so `--help`, per-command help and
shell completion list it. Its help text SHALL start `Usage: loomwright tui` and document every
flag. On a terminal it SHALL open the run list for the current workspace. Without a terminal and
without `--replay` it SHALL print a hint naming `status --watch` and `events --follow` and exit
`1`. `--once` without `--replay`, or a `--replay` path that is missing or unreadable, SHALL be a
usage error and exit `2`. A normal quit and `--once` SHALL exit `0`. The command SHALL resolve the
workspace from `-C` and the process working directory, and SHALL NOT require the install marker to
open the run list.

#### Scenario: a terminal opens the run list

- **WHEN** `loomwright tui` runs in an initialised workspace on a TTY
- **THEN** the run list is shown with the newest run selected
- **AND** the process does not exit until the user quits

#### Scenario: no terminal prints a hint

- **WHEN** `loomwright tui` runs with stdout not a TTY and no `--replay`
- **THEN** stderr names `loomwright status <change-id> --watch` and `loomwright events <change-id> --follow`
- **AND** the exit code is `1`
- **AND** no TUI is rendered and no child process is spawned

#### Scenario: help and completion include the command

- **WHEN** `loomwright --help`, `loomwright tui --help` and shell completion run
- **THEN** `tui` is listed and completed
- **AND** the help documents `--replay`, `--once` and `--ascii`

#### Scenario: bad flags are usage errors

- **WHEN** `tui --once` runs without `--replay`, or `tui --replay ./missing.jsonl` runs against a path that does not exist
- **THEN** the message names the offending flag or path
- **AND** the exit code is `2`

### Requirement: The TUI reads the stream and the read API only

The TUI SHALL build a run's state from `reduce` over `readEvents` followed by `tailEvents` from the last complete sequence number, and SHALL take run existence, phase, summary, draft, active lock, driver liveness, queue position and usage from `Factory.status()` and `Factory.listRuns()`. It MUST NOT read run-state or event files under `.factory/` (the event log, run state, the lock and the driver files), MUST NOT import `@loomwright/cli`, and MUST NOT value-import a pipeline, scheduler, gate, lock or state module; type-only imports from `@loomwright/core` are allowed. The one exception is the pre-land diff: `entry.tsx` MAY value-import the read-only `changeDiff` from `@loomwright/core/pipeline/diff`, which runs only git reads (`git diff`, `git rev-parse` and `.gitmodules` lookups) and starts no engine, but resolves the touched repos by reading the selected change's `.factory/runs/<id>.json`. The TUI MUST call that reader only from the `d` intent on a `done` run in a live session, and MUST NOT read a diff on open, for any other phase, or in replay. The reads it MAY make under `.factory/` are limited to three: its own spawn log, `.factory/logs/tui-spawn-<timestamp>.log`, which the launcher tails so a failed child's last lines can be shown; for the intake dialog only, the `.factory/requests/*.md` files it ranks, validates and previews, including the chosen request file; and, for that diff only, the selected run's `.factory/runs/<id>.json`. It MUST NOT infer that a run exists because an event log exists. A run without an event log SHALL still appear in the list from run state. Gate results, agent roles, retries and the activity tail SHALL come from events; token and cost totals SHALL come from the status document.

#### Scenario: no engine imports

- **WHEN** every file under `packages/tui/src` is scanned for imports
- **THEN** none imports `@loomwright/cli` or a relative path outside the package
- **AND** none value-imports a pipeline, scheduler, gate, lock or state module, except the one `changeDiff` import from `@loomwright/core/pipeline/diff` in `entry.tsx`
- **AND** no file under `packages/tui/src` reads a run-state or event file under `.factory/`, the only permitted exceptions being the launcher's own `.factory/logs/tui-spawn-<timestamp>.log`, the intake dialog's `.factory/requests/*.md` listing and preview (including the chosen request file), and the selected run's `.factory/runs/<id>.json` read by the one `changeDiff` call
- **AND** that diff reader is reached only from the `d` intent on a `done` run, never on open, for another phase or in replay

#### Scenario: a run exists because run state says so

- **WHEN** the TUI opens a workspace whose newest change has no `.factory/events/<id>.jsonl`
- **THEN** the run is listed with its phase and usage from `status()`
- **AND** its run view shows tasks from run state with an empty activity tail
- **AND** no run is invented for an event log without run state

#### Scenario: live detail arrives from the tail

- **WHEN** a run in the run view appends `task.merged` and `gate.finished`
- **THEN** the task row and the gate column update from those events
- **AND** the header totals do not change until the next `status()` poll

### Requirement: The TUI never drives a pipeline in-process

The TUI MUST NOT call `Factory.run`, `Factory.approve` with continue, `Factory.resume` or any
land function. Long work SHALL run in detached children of the same CLI entry — intake (`run`),
approve, approve only, reword, reapprove, resume and land — so that quitting the UI, Ctrl-C,
SIGTERM or a crash leaves every run exactly as it would be without the UI. Only commands that
write state or drop a command file without driving a phase (`answer`, `abort`, `retry`) MAY be
called in-process. The terminal SHALL be restored — alternate screen left, cursor shown, raw mode
off — on quit, on Ctrl-C, on SIGTERM and when rendering throws.

#### Scenario: quitting leaves the run alone

- **WHEN** a run started from the TUI is implementing and the user presses `q`
- **THEN** the UI exits `0` and the child process keeps its pid and continues
- **AND** the TUI sends no signal to the child

#### Scenario: a crash restores the terminal

- **WHEN** a view throws while rendering
- **THEN** the alternate screen is left, the cursor is shown and raw mode is off before exit
- **AND** spawned children keep running

#### Scenario: only the short commands run in-process

- **WHEN** the source under `packages/tui/src` is scanned for `Factory` calls
- **THEN** `run`, `approve`, `resume`, `pause` and `land` are not called
- **AND** the only write methods called are `answer`, `abort` and `retry`

#### Scenario: land is a child, not a call

- **WHEN** the user confirms land for a done run
- **THEN** the launcher is called with the land action
- **AND** `packages/tui/src` value-imports no pipeline module and no `landChange` function

### Requirement: Every long action is a detached CLI child

The TUI SHALL spawn through one injectable `Launcher` seam so a test can assert the request without
starting a process. A launch SHALL use `process.execPath`, `process.argv[1]` and argv `["-C",
<workspace>, <command>, …]`, with `cwd` the workspace, `detached: true`, `stdio: ["ignore", logFd,
logFd]` and `unref()`. stdout and stderr of the child SHALL go to
`.factory/logs/tui-spawn-<timestamp>.log`, whose path the UI shows. A non-zero child exit SHALL
surface the exit code and the last ten lines of that log in the UI. The TUI MUST NOT send a signal to
a child on quit, Ctrl-C, SIGTERM or crash, and MUST NOT use a shell, so a request is one argv element
and is never quoted.

#### Scenario: the argv for every action

- **WHEN** each action spawns
- **THEN** text intake is `["-C", <ws>, "run", "<text>", "--no-interactive"]`
- **AND** file intake is `["-C", <ws>, "run", "--request", "<absolute path>", "--no-interactive"]`
- **AND** approve and run is `["-C", <ws>, "approve", "<id>"]`
- **AND** approve only is `["-C", <ws>, "approve", "<id>", "--no-continue"]`
- **AND** reword is `["-C", <ws>, "reword", "<id>"]` without a prompt and `["-C", <ws>, "reword",
  "<id>", "--prompt", "<text>"]` with one, reapprove is `["-C", <ws>, "reapprove", "<id>"]` and
  resume is `["-C", <ws>, "resume", "<id>"]`
- **AND** land is `["-C", <ws>, "land", "<id>"]`

#### Scenario: the reword prompt is one argv element

- **WHEN** the reword panel confirms with a prompt of two lines
- **THEN** the launch receives `["reword", "<id>", "--prompt", "<two lines>"]`
- **AND** the prompt is one argv element with its newline intact and no quoting
- **AND** an empty prompt after trimming launches `["reword", "<id>"]` with no `--prompt`

#### Scenario: the child is detached and logged

- **WHEN** the launcher is called for any action
- **THEN** the options carry `cwd` = the workspace and `detached: true`
- **AND** `stdio` is `["ignore", <fd>, <fd>]` for the log file under `.factory/logs/`
- **AND** `unref` is called on the child
- **AND** the log path is returned to the UI

#### Scenario: a failed child is visible

- **WHEN** a spawned child exits non-zero
- **THEN** the UI shows the exit code and the last ten lines of its log
- **AND** the approval overlay, reword panel or intake dialog becomes actionable again

#### Scenario: no signal is sent on exit

- **WHEN** the UI quits, receives SIGINT or SIGTERM, or throws
- **THEN** the launcher recorded no kill, no signal and no wait
- **AND** the child pid is still alive

### Requirement: The run list and run view show the whole run

The TUI SHALL show a run list ordered newest first with each run's id, summary, phase, role (active, queued at its position, or idle), token and cost totals, elapsed time and the number of recorded spec findings when there are any. Opening a run SHALL show a header with the run id, phase, elapsed time, token and cost totals and lock status; a task list in the order the run state carries (the `tasks.md` plan order, not re-sorted by `deps`) with each task's status, repo, attempt and title; a task detail pane with the agent role, model, retries, gate results per step, duration and the activity scoped to that task; and a footer listing the keys that are valid in the current state. The rendered frame SHALL never be taller than the terminal's rows.

The activity tail SHALL be built from every run event, whatever the phase and whether or not a task is running. Every event type the protocol defines SHALL fold into an activity line, except that repeated `heartbeat` events update the newest heartbeat line in place instead of adding a line each, so the tail carries at most one heartbeat line between bursts of work. Each line SHALL carry a source label — the task id, the install repo or the step when the event names one, and `run` otherwise — a kind label naming the event family — except `agent.activity`, whose kind is the activity kind it carries (`tool`, `step-done`, …) — and readable text. A line whose event carries a truncation reference (`ref`, or `gate.finished.outputRef`) SHALL name that `.factory/logs/` path. `run.*`, `phase.changed`, `task.*`, `gate.*`, `agent.*`, `install.*`, `question.*`, `approval.*`, `usage.delta`, `progress.line` and `heartbeat` SHALL therefore be visible in the run view, not only the agent activity of a task phase.

The task detail's activity SHALL be derived from the run's task table and the emitted step, as defined by "Activity is scoped to the task it belongs to"; it SHALL list only the lines whose step is that task's id. The overview's compact tail SHALL keep a floor of four rows; when the terminal is too short, the task graph SHALL scroll instead of taking the tail's floor away.

At 100 columns and wider the run view SHALL show the run-level tail beside the task graph when no task is selected. Below 100 columns it SHALL show the task graph followed by the run-level tail, sized to the rows left; a selected task's detail SHALL replace both.

#### Scenario: design and install activity is visible

- **WHEN** a run in `design` emits `run.started`, `phase.changed`, `install.started`,
  `install.finished` and `progress.line` and has no tasks yet
- **THEN** the run view lists a line for each, labelled with `run` or the install repo
- **AND** the design-phase activity is visible at 80 columns as well as 120

#### Scenario: every event type is folded

- **WHEN** one event of every type in `EVENT_TYPES` is collected into the facts
- **THEN** each non-heartbeat type has at least one activity line
- **AND** all consecutive heartbeats share one heartbeat line whose text is the newest one
- **AND** no event type is silently dropped

#### Scenario: a log reference is named

- **WHEN** a `progress.line`, `install.finished` or `gate.finished` event carries `ref.path` or
  `outputRef.path` for `.factory/logs/add-health/2026-11-19.jsonl`
- **THEN** that line names the same path after the arrow glyph
- **AND** the TUI does not open or read the referenced file

#### Scenario: the task detail stays task-scoped

- **WHEN** a run has a task `first` in repo `app`, a reviewer step `review:app`, a full-suite gate
  whose step is `app`, a second task `second` in repo `app`, another task in repo `api` and
  run-level lines
- **THEN** the detail for `first` lists only the `first` lines
- **AND** the `review:app`, `app` gate and `second` lines stay out of that detail
- **AND** the run-level tail still carries the run lines, the review and gate lines, the `second`
  lines and the `api` lines

#### Scenario: a task detail shows the evidence

- **WHEN** the user opens a task that failed after one retry and re-ran its gates
- **THEN** the detail names the agent role and duration, the attempt count, each gate with its result
  and duration
- **AND** the activity tail lists the latest tool lines and the log reference when one exists

#### Scenario: the activity tail appears in one pane

- **WHEN** the run view renders at 80 columns with no task selected
- **THEN** the task graph is followed by the run-level tail of at least four rows
- **AND** selecting a task replaces both with that task's detail

#### Scenario: the unfocused tail carries everything

- **WHEN** no task is selected and the run has lines from several tasks, a `review:` step and the run
- **THEN** the `Activity` section lists every retained line
- **AND** selecting a task narrows that section to the task's own lines

#### Scenario: the list is ordered and labelled

- **WHEN** the workspace has three runs and one driver is active
- **THEN** the list is ordered newest first
- **AND** every row carries its summary, phase, role, tokens, cost and elapsed time
- **AND** the active run says `active` with its pid, a queued run says `queued #1`, the rest say
  `idle`

#### Scenario: an empty workspace explains itself

- **WHEN** the workspace has no runs
- **THEN** the list says no changes exist yet and names `n` to start one
- **AND** the footer shows `n`, `?` and `q`

#### Scenario: the tail keeps its floor on a short terminal

- **WHEN** a run's task graph needs more rows than remain at 80×24 with no task selected
- **THEN** the activity tail has four rows
- **AND** the task graph shows fewer rows and scrolls to the selection

### Requirement: A run can be started from the TUI

`n` SHALL open one dialog with two modes toggled by `Tab`, the mode named in the title. In text
mode the dialog SHALL accept a multi-line request with paste and `Ctrl-J` for a newline and submit
on `Enter`; a blank or whitespace-only request MUST be rejected in place without closing. In file
mode the dialog SHALL offer a path field with `.`, `..` and `~` completion, rank
`.factory/requests/*.md` first, accept only a path that exists, is a regular readable file and is
non-empty after trimming, and show the resolved absolute path, the size in bytes and a preview of
about twenty lines; the TUI MUST NOT parse the request. Submitting SHALL launch the argv defined
for intake with `--no-interactive`. While a spawn is in flight the dialog MUST refuse a second
submit. When `Factory.open` rejects because the workspace is not installed, the dialog SHALL show
that message inline instead of throwing. When `status()` names another active change the dialog
SHALL say the new change is drafted under `.factory/drafts/<id>` and queued after approval, and
MUST NOT imply it starts now. After a spawn the dialog SHALL show the spawn log path and its tail
until `run.started` for the new run appears, then open that run's view.

#### Scenario: text intake

- **WHEN** the user types `add a health endpoint`, presses `Enter` and confirms nothing else
- **THEN** one launch happens with the text as a single argv element followed by `--no-interactive`
- **AND** the dialog shows the spawn log path
- **AND** the run view opens when `run.started` arrives

#### Scenario: a blank request is rejected

- **WHEN** the user presses `Enter` on a composer holding only spaces and newlines
- **THEN** the dialog stays open with an inline message
- **AND** no launch happens

#### Scenario: file intake validates

- **WHEN** the user picks `.factory/requests/faster-imports.md`
- **THEN** the dialog shows its absolute path, size and a twenty-line preview
- **AND** submitting launches `run --request <absolute path> --no-interactive`
- **AND** a nonexistent, directory, unreadable or empty file is rejected in place with no launch

#### Scenario: an active change is called out

- **WHEN** a driver is active for another change and the user submits a request
- **THEN** the dialog states the change is drafted under `.factory/drafts/<id>` and queued after approval
- **AND** nothing in the dialog says it starts immediately

#### Scenario: the workspace is not installed

- **WHEN** `Factory.open` rejects with the not-installed message
- **THEN** the dialog shows that message and the `init` hint inline
- **AND** the UI keeps running

#### Scenario: no double submit

- **WHEN** a spawn is in flight and the user presses `Enter` again
- **THEN** the second submit is ignored
- **AND** exactly one child was launched

### Requirement: The approval overlay follows the run's phase

The overlay SHALL open when a run's phase is `awaiting-approval`, not when `approval.requested`
arrives, and SHALL show the run summary and change dir from run state (`summary` and `draft`), the
spec hash from `approval.pending`, the short spec commit and approver once the stream carries them,
and the identity the CLI will record (git `user.email` in the AI repo). When that identity is unset
the overlay SHALL show the CLI's message and disable every action that records an approval. Each
action SHALL have its own confirmation, never the key that opened the overlay:

- `a` approve and run, the default: launch `approve <id>`; the confirmation says the approval is
  recorded, the spec committed and implementation started locally.
- `A` approve only: launch `approve <id> --no-continue`; the confirmation says nothing is
  implemented, and the overlay then offers `r` and the `loomwright approve <id>` hint.
- `R` reapprove: launch `reapprove <id>`; the confirmation names the spec commit it accepts; offered
  only when the stream carries that commit.

The overlay SHALL offer only the actions this phase accepts. `w` reword SHALL NOT be offered at the
gate: the CLI refuses a reword at `awaiting-approval`, and reword is started from the run view (see
"Spec findings are visible and reword is offered where the CLI accepts it"). After a launch the
overlay SHALL be read-only, name the phase it waits for, and close on `approval.granted` plus the
next `phase.changed`. All actions SHALL go through the same launcher seam. A non-zero child exit
SHALL return the overlay to the actionable state with the log tail.

`Esc` in `idle` or `failed` SHALL collapse the overlay to the run view's coral gate banner, which
SHALL name the approval keys; `a`, `A` and `R` SHALL reopen the overlay from the banner and then
behave as above. `Esc` SHALL stay inert while the overlay is `confirming`, `launching` or `waiting`,
and the footer SHALL say why. `q` SHALL still quit from every state.

#### Scenario: the overlay opens on the phase

- **WHEN** a run's phase becomes `awaiting-approval` and the stream carries `approval.pending`
- **THEN** the overlay shows the summary, the change dir and the spec hash
- **AND** it shows no spec commit until `approval.granted` arrives
- **AND** `a` requires its own confirmation instead of approving on the opening key

#### Scenario: a missing identity disables approval

- **WHEN** `git config user.email` is empty in the workspace
- **THEN** the overlay shows the CLI's message about the missing identity
- **AND** `a`, `A` and `R` are unavailable
- **AND** neither the overlay nor the footer offers `w`

#### Scenario: approve only changes what the overlay says

- **WHEN** the user confirms `A`
- **THEN** `approve <id> --no-continue` is launched
- **AND** the overlay says nothing is implemented and offers `r` and `loomwright approve <id>`
- **AND** the overlay is read-only and names the phase it waits for

#### Scenario: the actions are gated by their evidence

- **WHEN** a run has no spec commit in its stream
- **THEN** `R` is not offered
- **AND** the footer lists only the keys that apply

#### Scenario: the overlay collapses to the banner and reopens

- **WHEN** the overlay is `idle` at `awaiting-approval` and the user presses `Esc`
- **THEN** the overlay closes and the run view shows the coral banner
- **AND** the banner names `a approve and run`, `A approve only` and `R reapprove`
- **AND** pressing `a` reopens the overlay in its `idle` state and `a` again starts the confirmation

#### Scenario: Esc is inert while an action is in flight

- **WHEN** the overlay is `confirming`, `launching` or `waiting` and the user presses `Esc`
- **THEN** the overlay state does not change and nothing is launched or cancelled
- **AND** the footer says that Esc waits for the action

#### Scenario: the overlay closes on the outcome

- **WHEN** `approval.granted` and then `phase.changed` arrive after an approve-and-run
- **THEN** the overlay closes and the run view shows the new phase
- **AND** a non-zero exit instead restores the actionable overlay with the log tail

### Requirement: Questions are recorded and answered later

The TUI SHALL list the `question.raised` records of the selected run from the snapshot. Opening the questions pane SHALL select the first unanswered record, or the first record when none is unanswered, and SHALL send an answer through `Factory.answer`, which persists the answer immediately when no live driver owns the run and otherwise drops a command file the driving process applies at its next safe point. The UI SHALL read `answered — <answer>` from the refreshed run state once the answer is persisted, including after a restart; the label `recorded — applies at the next step` SHALL describe only the live-driver window and SHALL NOT be the settled state of an answer the core persisted. The UI MAY say "answered" after `question.answered` arrives, and SHALL point at the run's `questions.md`. The UI MUST NOT wait for the answer to be applied and MUST NOT block the run.

`Enter` on a selected unanswered record SHALL open a composer. In the composer, printable keys (including `j` and `k`) SHALL append text, `Ctrl-J` SHALL insert a newline, backspace SHALL delete the last character, `Enter` SHALL record the answer, and `Esc` SHALL discard the composer and keep the pane open. `j`/`k` and the arrow keys SHALL navigate the records whenever no composer is open, and a second `Esc` SHALL close the pane. While a composer is open, navigation keys SHALL leave the composer alone and the footer SHALL say `Esc leaves the composer to navigate`, so no key is silently dead. An empty or whitespace-only answer SHALL be refused in place with the existing notice. Only one answer SHALL be in flight at a time.

After a successful record the pane SHALL stay open, SHALL keep the row reading `recorded — applies at the next step` until the answer is persisted or `question.answered` arrives, and SHALL advance the selection to the next unanswered record. When no unanswered record remains the selection SHALL stay on the recorded record. Many records SHALL scroll inside the pane and the selected record SHALL always be visible.

#### Scenario: an answer is recorded, then confirmed

- **WHEN** the user answers an `unanswered` question
- **THEN** `Factory.answer` is called with the answer and the question
- **AND** the row says `recorded — applies at the next step` until `question.answered` arrives
- **AND** the row then says `answered` with the recorded answer

#### Scenario: an idle answer is persisted and shown answered

- **WHEN** the user answers an `unanswered` question on a run with no live driver
- **THEN** `Factory.answer` is called with the answer and the question
- **AND** after the refresh the row reads `answered — <answer>` from the run state
- **AND** reopening the pane in a fresh TUI reads the same row and offers no composer

#### Scenario: a driven answer stays recorded until the driver applies it

- **WHEN** a live driver owns the run and the user answers an `unanswered` question
- **THEN** the row says `recorded — applies at the next step` until `question.answered` arrives
- **AND** the row then says `answered` with the recorded answer

#### Scenario: the run is not asked

- **WHEN** a run started from the TUI raises a question
- **THEN** the question is listed as unanswered and nothing waits on stdin
- **AND** the pane points at `openspec/changes/<id>/questions.md` or its draft equivalent

#### Scenario: a skipped question is shown as skipped

- **WHEN** the snapshot holds a record with status `skipped`
- **THEN** the row says `skipped` and offers no prompt

#### Scenario: answer then advance keeps the pane open

- **WHEN** the pane holds three records and the first two are unanswered and the user answers the first
- **THEN** the second record is selected and the pane is still open
- **AND** the first record reads `recorded — applies at the next step` until the answer is persisted, then `answered`
- **AND** the footer lists `j`/`k` navigate, `Enter` answer and `Esc` close

#### Scenario: Ctrl-J inserts a newline

- **WHEN** the user types `first`, presses `Ctrl-J`, types `second` and presses `Enter` in a composer
- **THEN** `Factory.answer` receives `first\nsecond` as one answer
- **AND** the composer showed the text on two lines

#### Scenario: Esc discards the composer, then closes

- **WHEN** the user types into a composer and presses `Esc`
- **THEN** the text is discarded and nothing is recorded
- **AND** the pane stays open and `j`/`k` navigate at once
- **AND** a second `Esc` closes the pane

#### Scenario: an empty answer is refused

- **WHEN** the user presses `Enter` on a composer holding only spaces and newlines
- **THEN** the pane shows `the answer is empty` in place
- **AND** no answer is recorded and the pane stays open

#### Scenario: many records scroll

- **WHEN** a run has eight records and the pane renders at 80×24 with the last one selected
- **THEN** the pane shows a window of records and the selected record is visible
- **AND** the window moves with the selection

### Requirement: Abort, retry, resume and land are the run controls

`x` SHALL abort the selected run only after a confirmation that names the change id, and SHALL
call `Factory.abort`; the UI SHALL then show the phase from run state. `t` SHALL retry the
selected failed task through `Factory.retry` and SHALL be available only for a failed task. `r`
SHALL resume a paused, aborted or queued run by launching the detached `resume <id>` child.
`l` SHALL land the selected run only when its phase is `done` and SHALL first show a confirmation
that names the change id, says the change branches are merged into their base branches locally,
deleted once merged, its worktrees and run state removed, and that nothing is pushed. Confirming
SHALL launch the detached `land <id>` child through the same launcher seam; cancelling SHALL do
nothing. A run in any other phase SHALL offer no land. While that child is in flight a second `l`
SHALL launch nothing. A zero exit SHALL refresh `status()` and `listRuns()` and, when the run
state is gone, return to the run list with a notice naming the landed id; a non-zero exit SHALL
show the exit code and the last ten lines of the spawn log and SHALL NOT say the change landed.
None of these SHALL block the UI for the length of a pipeline phase.

#### Scenario: abort needs its own confirmation

- **WHEN** the user presses `x` on a running change
- **THEN** a confirmation names the change id and says branches and worktrees are kept
- **AND** `Factory.abort` runs only after it is confirmed
- **AND** cancelling at the confirmation aborts nothing

#### Scenario: retry is limited to failed tasks

- **WHEN** the selected task is failed and the user presses `t`
- **THEN** `Factory.retry` is called with the change id and task id
- **AND** a task that is not failed offers no retry

#### Scenario: resume is a child, not a call

- **WHEN** the user presses `r` on a paused run
- **THEN** `resume <id>` is launched as a detached child
- **AND** `Factory.resume` is not called in the UI process

#### Scenario: land confirms before merging

- **WHEN** the selected run is `done` and the user presses `l`
- **THEN** a confirmation names the change id, the local merges, the cleanup and that nothing is pushed
- **AND** no child runs until `Enter` or `y` confirms
- **AND** confirming launches exactly one `land <id>` child
- **AND** `Esc` or `n` cancels and launches nothing

#### Scenario: land is offered only for a done run

- **WHEN** the selected run is paused, aborted, queued, implementing, reviewing or awaiting approval
- **THEN** the footer lists no `l` hint
- **AND** pressing `l` launches nothing and opens no confirmation

#### Scenario: a double-tapped land launches one child

- **WHEN** `l` is confirmed twice while the first `land <id>` child is still in flight
- **THEN** only one child was launched
- **AND** the second confirmation is ignored

#### Scenario: a landed run leaves the screen

- **WHEN** the `land <id>` child exits `0` and the next `status()` no longer lists the run
- **THEN** the UI returns to the run list with a notice naming the landed id
- **AND** no branch, worktree or run state was removed by the UI process itself

#### Scenario: a failed land is visible

- **WHEN** the `land <id>` child exits non-zero, for example on a merge conflict
- **THEN** the UI shows the exit code and the last ten lines of the spawn log
- **AND** it does not claim the change landed
- **AND** the run stays selected with its branches intact

### Requirement: Layout, keyboard and accessibility

The UI SHALL render at 80×24 and larger; at 100 columns and wider it SHALL use two panes (list or
graph, and detail), and below that a single pane with drill-down. Every region that can grow SHALL be
given a row budget and a scroll offset, and the frame SHALL never exceed `rows` lines with the footer
as its last row. The selected row SHALL stay visible after `j`/`k` at either end, a page move, a data
change and a resize. Every state SHALL be conveyed by a glyph and a label, never by colour alone. The
UI SHALL respect `NO_COLOR`, accept `--ascii`, and SHALL use ASCII glyphs automatically when `TERM`
is `dumb` or the locale is not UTF-8. Input SHALL be keyboard only: no mouse handling is added. The
footer SHALL list the keys valid in the current state, and `docs/tui.md` SHALL document the same
keys.

#### Scenario: two panes become one

- **WHEN** the terminal is 80 columns wide
- **THEN** one pane is shown and `Enter` drills into the selected run or task
- **AND** at 120 columns the list and the detail are shown side by side

#### Scenario: state without colour

- **WHEN** `NO_COLOR` is set
- **THEN** every status still carries its glyph and its label
- **AND** focus is shown by an ASCII-safe marker rather than a hue

#### Scenario: ASCII glyphs are automatic

- **WHEN** `TERM=dumb` or the locale is not UTF-8
- **THEN** the glyph set is ASCII without `--ascii`
- **AND** `--ascii` forces the same set on any terminal

#### Scenario: the keys are documented

- **WHEN** `docs/tui.md` and the footer are read
- **THEN** both list `n`, `Tab` (intake mode and log scope), `a`, `A`, `w`, `R`, `r`, `x`, `t`, `l`,
  `Q`, `L`, `PgUp`/`PgDn`, `g`/`G`, `f`, `Ctrl-J`, `Esc`, `?` and `q`
- **AND** `l` is described as land for a done run, `w` as reword from the run view, and the answer
  semantics are described in both

#### Scenario: the footer is the last row and the frame fits

- **WHEN** a 60-run list renders at 80×24
- **THEN** the frame has at most 24 lines and no line is lost off the top
- **AND** the footer is the last line and the title names the window (`runs 1-9/60`) because the list
  overflows

#### Scenario: the selection stays visible

- **WHEN** the selection moves to the last row of 60 with `G` and back to the first with `g`
- **THEN** the selected row is inside the rendered window both times
- **AND** the terminal never scrolls and the frame does not shift

### Requirement: Brand tokens are followed without adding a hue

The UI SHALL use lilac `#8E9BEA` for focus and running and coral `#E0714F` only for the approval
gate (banner and overlay), SHALL NOT paint a background, and SHALL take truecolor, 256-colour and
16-colour fallbacks from one token module. Failed, blocked and passed states SHALL be told apart by
glyph, label and weight and MUST NOT introduce another hue. If the palette proves insufficient, the
change SHALL propose a token addition in `design.md` for human approval instead of adding one.

#### Scenario: coral appears only at the gate

- **WHEN** any state other than `awaiting-approval` is rendered
- **THEN** no cell uses the coral token
- **AND** the approval banner and overlay do

#### Scenario: one module owns the colours

- **WHEN** the source is scanned for colour codes
- **THEN** only the token module contains hex values and SGR sequences
- **AND** it exposes truecolor, 256 and 16 variants of each token

#### Scenario: no background is painted

- **WHEN** a frame is rendered
- **THEN** it contains no background SGR parameter for a full-width fill
- **AND** the terminal's own background shows through

### Requirement: Rendering and polling stay bounded

The UI SHALL render at most ten frames per second, batching events that arrive faster, SHALL keep
the activity tail in a ring buffer of the last 2,000 lines whatever their event type, and SHALL
poll at most once per second plus immediately after a spawn. While a run is open the poll SHALL
normally request only that run's status (`status(<selected id>)`) and MUST NOT read another run's
usage ledger or the workspace-usage slice. The full document — every run's usage and the
workspace-usage slice — MAY be read only on the initial load, on a run-list refresh, while a spawn
started from the run view is pending and no per-run call can discover it yet, and after the
selected run disappears because landing removed it, where the per-run call cannot resolve; a
control action that settles a land MAY use the same refresh. Folding SHALL stay O(1) per event,
and coalesced heartbeats SHALL NOT grow the retained state. Memory and retained event objects MUST
NOT grow over a long run.

#### Scenario: a burst is coalesced

- **WHEN** 500 events arrive within one frame interval
- **THEN** the UI renders at most one frame for that interval
- **AND** the frame reflects every event

#### Scenario: the tail is capped

- **WHEN** a run emits 100,000 mixed events including heartbeats
- **THEN** the tail holds exactly the last 2,000 lines
- **AND** a consecutive heartbeat run contributes one line, not one per event
- **AND** the retained state stays bounded and the frame is still produced

#### Scenario: status is polled once a second

- **WHEN** the run view is open for ten seconds with no spawn
- **THEN** at most ten status calls were made for the selected run
- **AND** a spawn triggers one immediately

#### Scenario: an open run reads only its own usage ledger

- **WHEN** a poll runs with run `add-health` open and another run on disk
- **THEN** the status call names `add-health`
- **AND** no call without an id is made during that poll
- **AND** the other run's usage ledger is not read

#### Scenario: a pending spawn takes one full refresh

- **WHEN** a spawn is started from the run view and the new run cannot be found by id yet
- **THEN** the poll takes one full `status()` refresh to discover it
- **AND** once the new run is selected, later polls name it again

#### Scenario: a landed run falls back to the full refresh

- **WHEN** the selected run's per-run status call reports that the run is gone
- **THEN** the poll takes one full refresh to settle the landing
- **AND** the other runs' usage ledgers may be read only by that refresh

#### Scenario: the run list still paints every run's usage

- **WHEN** the run list is shown or refreshed
- **THEN** the status call has no id and its document carries every listed run
- **AND** each listed run carries its own usage
- **AND** the open-run poll is not used for the list

### Requirement: Replay renders a recorded stream with every action disabled

`tui --replay <events.jsonl>` SHALL render the same screens from a recorded stream without a
workspace: it SHALL read the file with the same complete-line reader semantics as `readEvents`
(ignore a partial trailing line and blank lines, report corrupt complete lines in `skipped` and
keep the readable events), SHALL feed the result through `reduce`, SHALL mark the run as
replayed, and SHALL disable every write action (intake, approve, reword, reapprove, resume,
abort, retry, answer and land) and the `status()` poll. `--once` SHALL render exactly one frame
through the same component tree into an in-memory stdout, write that text through the command's
output and exit `0`. Replay MUST NOT spawn a child. The checked-in fixtures SHALL include the stub
e2e logs and a stream that ends at the approval gate so the overlay can be replayed.

#### Scenario: replay shows the recorded screens

- **WHEN** `tui --replay test/fixtures/tui/approval-gate.jsonl` runs
- **THEN** the run view and the approval overlay render from the recorded events
- **AND** the pending spec hash comes from the recorded `approval.pending`
- **AND** any `phase.changed`, install and progress lines in the stream appear in the tail

#### Scenario: once prints one frame

- **WHEN** `tui --replay <file> --once` runs with stdout not a TTY
- **THEN** exactly one frame is written and the exit code is `0`
- **AND** the frame contains no cursor-control sequence

#### Scenario: replay is read-only

- **WHEN** any key that would write, including `l`, is pressed in replay
- **THEN** the UI says the stream is replayed and read-only
- **AND** the launcher and `Factory` write methods are never called

### Requirement: Tests pin the behaviour

The suite SHALL contain unit tests for the pure view-model layer with no Ink import, folding tests that feed one event of every protocol type through the facts and assert the resulting activity lines, scope tests for the task/repo/run derivation, viewport tests for every offset at 80×24 and 120×40 (clamp at both ends, resize, selection after a data change, follow on and off), frame snapshots at 80×24 and 120×40 for no runs, running graph, failing task, awaiting approval, question open, finished, new run (text), new run (file), approve-and-run confirm, approve-only confirm and queued after approval plus a design-phase activity state, a land confirmation state, a long run list at the top, middle and bottom, a paused run with three findings, the findings panel, the reword panel with findings and a typed prompt, the reword confirm naming `--prompt`, a 12-task run with a non-zero tail, a task detail with 20 gates and a scrolling tail, questions with 8 records and a composer open (single and multiline), the approval overlay collapsed to the banner and reopened, and the log pane following and scrolled in all three scopes. Launcher tests SHALL assert argv, flags, `detached`, `stdio`, `cwd`, `-C`, the reword prompt as one argv element and the absence of a signal on quit, SIGINT and crash; dialog tests, keybinding tests (approve confirm, abort confirm, land confirm, quit restores the terminal, `Esc` collapsing only at `idle`/`failed`, answers advancing, `Ctrl-J` inserting a newline, `w` from a paused run, `L` scrolling in replay) and `approval.pending` reduction stay. A regression test SHALL assert that no rendered frame exceeds `rows` for a 60-run list and a 12-task run, and the existing accessibility and colour tests SHALL keep passing with updated fixtures.

#### Scenario: the view-model is tested without Ink

- **WHEN** the view-model suite runs
- **THEN** it imports no Ink or React module
- **AND** it covers the header, task order (as stored), gates, questions, approval, the findings,
  the reword availability rule, the all-event activity tail, the derived task scope and the land
  footer hint

#### Scenario: every screen has both sizes

- **WHEN** the frame snapshots run
- **THEN** every state in `test/frame-states.ts`, including the new findings, reword, log, questions
  and long-list states, has an 80×24 and a 120×40 file
- **AND** a diff fails the suite with the state name

#### Scenario: the launcher matrix is complete

- **WHEN** the launcher tests run
- **THEN** they cover text intake, file intake, approve, approve-only, reword with and without a
  prompt, reapprove, resume and land
- **AND** they assert that quitting, SIGINT and a crash send no signal to a child

#### Scenario: every event type is exercised

- **WHEN** the fold tests run
- **THEN** one event of every `EVENT_TYPES` member produces its activity line (or the coalesced
  heartbeat line)
- **AND** a task detail derives its lines from the task's id only, and the repo scope still carries
  the repo's other task, reviewer, explorer and full-suite lines

#### Scenario: the frame budget is pinned

- **WHEN** the budget regression runs
- **THEN** a 60-run list and a 12-task run at 80×24 each render at most 24 lines
- **AND** each frame's last line is the footer

The replay fixture SHALL stay valid without a re-record unless the new layout genuinely changes what it asserts; where it does, the change SHALL re-record it and say why in the final report.

### Requirement: Documentation and the ADR record the UI

`docs/tui.md` SHALL document the TUI layout, keys, intake toggle, answer semantics, findings and reword flow, activity tail, log pane, gate banner, land confirmation, flags, accessibility, styling and replay mode. `docs/cli.md`, `docs/architecture.md`, `docs/events.md` and ADRs 0047 and 0048 SHALL keep the UI documentation and decisions described in the scenarios.

#### Scenario: the docs cover the UI

- **WHEN** `docs/tui.md`, `docs/cli.md`, `docs/architecture.md` and `docs/events.md` are read
- **THEN** `docs/tui.md` documents the layout, the keys including `n`, `a`, `A`, `w`, `R`, `r`, `x`, `t`, `l`, `Q`, `L`, `Tab`, `PgUp`/`PgDn`, `g`/`G`, `f`, `Ctrl-J`, `Esc`, `?` and `q`, the intake mode toggle, the answer semantics, the findings and reword flow, the activity tail and its log references, the scoped log pane, the collapsed gate banner, the land confirmation and what land removes locally, the flags, the accessibility rules, the styling rules and the replay mode
- **AND** they describe the views, the all-event tail, the scoped log, the findings and reword flow, the keys including `L` and `w`, the flags and the honest answer semantics
- **AND** `README.md` has no watching-and-driving TUI section
- **AND** `docs/cli.md` keeps its `tui` entry and mentions `docs/tui.md`
- **AND** `docs/architecture.md` keeps the `packages/tui` row
- **AND** `docs/events.md` keeps documenting `approval.pending` in the approval family

#### Scenario: the ADR is valid and indexed

- **WHEN** `docs/decisions/0047-*.md`, `docs/decisions/0048-*.md` and the decisions index are read
- **THEN** each ADR starts `# 00NN — `, has `## Context`, `## Decision` and `## Consequences`, and is listed in `docs/decisions/README.md`
- **AND** each ADR names the pinned framework versions where it describes the framework
- **AND** ADR-0047 records Ink with its pinned versions, the lazy second bundle, detached children, the phase-driven overlay, the additive `approval.pending` event, replay and the local land action
- **AND** ADR-0048 records the scroll model, the scoped activity log and the collapsed overlay
- **AND** neither file contains the capitalised product name

### Requirement: The published package ships the UI lazily

`bun run build` SHALL produce `packages/cli/dist/tui.js` in addition to `dist/cli.js`, and the
`tui` command SHALL load it with a dynamic import that the CLI bundle does not statically include,
falling back to the `@loomwright/tui/entry` workspace entry when running from source. Other commands
MUST NOT pay the TUI's startup cost. The tarball baseline SHALL gain `package/dist/tui.js`, and the
change SHALL record the size delta and justify anything over 1 MB in the final report.

#### Scenario: the second entry exists and is lazy

- **WHEN** `bun run build` runs
- **THEN** `packages/cli/dist/cli.js` and `packages/cli/dist/tui.js` exist
- **AND** `dist/cli.js` does not contain the Ink module graph
- **AND** `node dist/cli.js --version` does not load `dist/tui.js`

#### Scenario: no startup regression

- **WHEN** `--version` is timed before and after the change
- **THEN** the measured time is recorded in the final report
- **AND** no command other than `tui` imports the TUI entry

#### Scenario: the tarball carries both entries

- **WHEN** `npm pack --dry-run --json` runs in `packages/cli`
- **THEN** the file list contains `package/dist/cli.js` and `package/dist/tui.js`
- **AND** the recorded delta is reported with the change

### Requirement: Protected files, gate scripts and scope stay untouched

This change MUST NOT edit `factory.config.jsonc`, `factory.lock.json`, `.opencode/**`,
`openspec/specs/**`, `AGENTS.md` or `factory-records/**`, and MUST NOT change the root gate scripts
`format:check`, `lint`, `typecheck` and `test`. The final report SHALL name every protected-file
edit the change would need, or say there is none, list the follow-ups, and record the tarball size
delta and the `--version` timing.

#### Scenario: the protected paths have no diff

- **WHEN** the change's diff is inspected
- **THEN** it contains no edit under the protected paths
- **AND** the gate scripts keep their exact commands

#### Scenario: the report lists the follow-ups

- **WHEN** the final report is read
- **THEN** it lists the web UI, daemon, remote nodes, mouse, themes, the unexposed pause control and the remaining out-of-scope items
- **AND** it says whether a protected-file edit is needed

### Requirement: Spec findings are visible and reword is offered where the CLI accepts it

`RunDetail` SHALL carry the run's `specFindings` and `pausedReason`; the list SHALL show the
finding count and the run view SHALL name a findings pause in words. The findings panel SHALL
list findings in `reword --finding` order and scroll. `w` SHALL open the reword panel when the
phase is CLI-accepted, no other change holds the active lock, and either this run has no live
driver or its `rewords` is `true`; otherwise it SHALL stay inert with the CLI's reason. Replay
MUST NOT launch.

#### Scenario: the run list marks findings

- **WHEN** the selected run is paused with two spec findings
- **THEN** its list row reads `2 findings` beside the id and summary
- **AND** a run without findings shows no marker

#### Scenario: the banner says reword is needed

- **WHEN** a run paused on three spec findings is open
- **THEN** the run view reads `paused — 3 spec findings need reword`
- **AND** the phase still carries its glyph and label

#### Scenario: the findings panel lists every finding in order

- **WHEN** the run has findings 1 to 3 with files and lines
- **THEN** the panel lists `1.` to `3.` in that order with each severity, `file:line`, problem and
  fix
- **AND** the order matches `loomwright reword <id> --finding 1` picking the first

#### Scenario: a long problem scrolls instead of being cut

- **WHEN** finding 2's problem is 400 characters and the pane renders at 80×24
- **THEN** every character of the problem is reachable by scrolling the panel
- **AND** the panel shows its window and keeps the footer's keys visible

#### Scenario: w opens the reword panel with findings

- **WHEN** a paused run with two findings is open and the user presses `w`
- **THEN** the reword panel lists the two findings and an empty prompt
- **AND** its confirm line names `reword <id> --prompt <text>`
- **AND** confirming with the empty prompt launches `reword <id>`

#### Scenario: w needs a prompt when there are no findings

- **WHEN** an approved, idle run without findings is open and the user presses `w`
- **THEN** the panel opens with no findings and an empty prompt
- **AND** the confirm is unavailable until the prompt is non-empty
- **AND** confirming after typing launches `reword <id> --prompt "<typed text>"`

#### Scenario: a driven run explains why w is inert

- **WHEN** the selected run is implementing, its `rewords` field is `false`, and its driver is
  alive with pid 4242
- **THEN** the footer shows `w` as unavailable
- **AND** pressing `w` shows the CLI's reason as a notice,
  `add-health is being driven by pid 4242; stop it first`, and launches nothing
- **AND** at 120 columns the footer names the same reason; at 80 columns it clips to the room the
  enabled keys leave, so `q` and `?` stay visible

#### Scenario: a driven run with the mode on offers w

- **WHEN** the selected run is implementing with `rewords: true` and its driver is alive with pid
  4242
- **THEN** the footer shows `w` as reword, enabled
- **AND** pressing `w` opens the reword panel and confirming launches `reword <id>`
- **AND** the launched child is the queued path because the run state carries the mode

#### Scenario: another active change keeps w inert in the mode

- **WHEN** the selected run has `rewords: true` but a different change holds the active lock and
  its driver is alive
- **THEN** `w` is inert with the message naming the other active change
- **AND** no panel opens and nothing is queued

#### Scenario: phases the CLI refuses offer no reword

- **WHEN** the selected run is `design`, `awaiting-approval` or `done`
- **THEN** no `w` hint is shown and pressing `w` does nothing
- **AND** at `awaiting-approval` the overlay offers only the approval actions

#### Scenario: replay refuses the reword key

- **WHEN** `tui --replay` shows a paused run with findings and `w` is pressed
- **THEN** the UI says the stream is replayed and read-only
- **AND** no panel opens and the launcher is never called

### Requirement: Activity is scoped to the task it belongs to

One pure function SHALL map an activity line to the scopes it belongs to, using the run state's task-to-repo table and the step the event named. A line whose step is a task id SHALL belong to that task; a line whose step is `review:<repo>` or `explore:<repo>` SHALL belong to that repo; a line whose step is a repo named by a task SHALL belong to that repo; every other step SHALL belong only to the run. A task's activity SHALL be the lines whose step is that task's id; the reviewer, explorer, install and full-suite gate work for its repo MUST NOT appear in the task's detail. The repo scope SHALL carry that repo's lines, and the run scope SHALL carry every retained line. The mapping SHALL live in one module with tests and MUST NOT be re-implemented in a view.

#### Scenario: reviewer and full-suite lines join the task

- **WHEN** a task `first` in repo `app` has `task.started`, `agent.activity` and `gate.finished` lines whose step is `first`, and the run also has `review:app` lines and `gate.finished` lines whose step is `app`
- **THEN** the detail for `first` lists only the three `first` lines
- **AND** the `review:app` and `app` gate lines are absent from that detail
- **AND** the `app` repo scope still carries them

#### Scenario: the repo scope keeps the reviewer and full-suite lines

- **WHEN** the pane is in the `app` repo scope for a run with `first` lines, `review:app` lines and `app` gate lines
- **THEN** the repo scope lists all three sets
- **AND** every line keeps its own step label

#### Scenario: the tester task's activity joins its repo

- **WHEN** the run has a tester task `test-first` in repo `app` with `agent.activity` lines and a task `first` in the same repo
- **THEN** the detail for `first` does not list the `test-first` lines
- **AND** the detail for `test-first` lists them
- **AND** the `app` repo scope lists both sets

#### Scenario: another repo's lines stay out

- **WHEN** the run has a task `second` in repo `api` with lines and a `review:api` step
- **THEN** the detail for `first` in repo `app` lists neither
- **AND** the detail for `second` lists the `second` lines
- **AND** the `api` repo scope lists both sets

#### Scenario: the task's own lines stay

- **WHEN** a task has `task.started`, `agent.activity` and `gate.finished` lines whose step is its id
- **THEN** its detail lists all three

#### Scenario: the contract review stays run-scoped

- **WHEN** the run emits `agent.activity` for step `contract-review` and contract-fix task lines for repo `app`
- **THEN** the `contract-review` lines appear in the run scope
- **AND** the contract-fix task's lines appear in that task's detail and in the `app` repo scope
- **AND** the `first` task's detail does not list the contract-fix lines

#### Scenario: the run scope carries everything

- **WHEN** the log pane is in the run scope
- **THEN** it lists every retained line, including the ones a task or repo scope includes

### Requirement: The activity log is a scoped, scrollable destination

`L` SHALL open a full-height, read-only activity pane. It SHALL open in the current scope — the
selected task's when a task is selected, otherwise the run's — and its title SHALL name the scope.
`Tab` SHALL cycle run → task → repo and SHALL skip a scope the run cannot name (a run with no tasks
has no task scope; a task without a repo has no repo scope). `j`/`k` SHALL scroll one line,
`PgUp`/`PgDn` a page, `g`/`G` the first and last line, `f` SHALL toggle follow, which SHALL default
on, and `Esc` SHALL return to the view the pane was opened from. While follow is on the pane SHALL
show the newest lines as events arrive; while it is off the viewport MUST NOT move when data arrives.
The pane SHALL be available in replay and SHALL scroll there, but MUST NOT launch or write anything.
Log lines SHALL keep the `source • kind • text` shape, the log-reference arrow, the coalesced
heartbeat and horizontal truncation, and the TUI MUST NOT read the referenced file.

#### Scenario: L opens the run log and follows

- **WHEN** the run view is open with no task selected and the user presses `L`
- **THEN** the pane fills the height and its title names the run
- **AND** it shows the newest lines and `f follow on`

#### Scenario: Tab reaches task and repo scope

- **WHEN** the run has a selected task `first` in repo `app` and the pane is open
- **THEN** `Tab` moves the scope to `first` and then to `app`
- **AND** the title names each scope and the lines listed change accordingly

#### Scenario: follow off keeps the viewport

- **WHEN** follow is off and new events arrive
- **THEN** the pane's first visible line and offset do not change
- **AND** pressing `f` again re-enables follow at the newest line

#### Scenario: paging and first and last

- **WHEN** the pane holds 200 lines and the user presses `PgDn`, `G` and `g`
- **THEN** the offset moves by a page, to the last line and to the first
- **AND** the offset never leaves `[0, lines - height]`

#### Scenario: the overview never loses the tail

- **WHEN** a run's task graph needs more rows than remain at 80×24
- **THEN** the compact tail keeps four rows
- **AND** the graph window scrolls with the selection

#### Scenario: replay scrolls the pane but launches nothing

- **WHEN** `tui --replay` is open and the user presses `L`, `Tab`, `j` and `f`
- **THEN** the pane opens and scrolls
- **AND** no launcher or Factory write is called

### Requirement: Scroll is view state and the frame never exceeds the terminal

The view model SHALL carry a scroll offset per scrolling region — run list, task graph, questions and
activity log — and SHALL clamp it to `[0, max(0, length - size)]` when the data changes and when the
terminal is resized, and so that the selected row is inside the window. `j`/`k` and the arrow keys
SHALL move one row, `PgUp`/`PgDn` a page and `g`/`G` the first and last row on the focused list. A
section title SHALL show its window (`runs 3-11/12`) only when the list overflows. Every rendered frame
SHALL have at most `rows` lines, with the footer last; the two-pane list preview and the task graph
SHALL be clipped to the same budget as the run tail. The TUI MUST NOT use Ink-side scrolling or
mouse input.

#### Scenario: a 60-run list keeps the frame still

- **WHEN** a 60-run list renders at 80×24 and the user presses `G` then `g`
- **THEN** the selected row is visible at both ends
- **AND** the frame stays 24 lines with the footer last and the terminal does not scroll

#### Scenario: resize re-clamps the offset

- **WHEN** the offset is near the end and the terminal grows from 80×24 to 120×40
- **THEN** the offset is clamped so the window still fits
- **AND** the selected row stays visible and the title window is recomputed

#### Scenario: the title names the window only when needed

- **WHEN** the list has 12 runs and 9 fit
- **THEN** the title reads `runs 3-11/12` while the selection is in that window
- **AND** a list that fits shows no window

#### Scenario: a page move keeps the selection in the window

- **WHEN** the graph holds 30 tasks and the user presses `PgDn` twice
- **THEN** the selection moves a page each time and stays visible
- **AND** the offset is a page boundary clamped at the end

### Requirement: The screen is structured by titles, aligned facts and padding

The run view SHALL show a bold run id and phase, muted elapsed, tokens and cost, titled `Tasks` and
`Activity` sections, one column of padding and a blank line between sections. The task graph and task
detail SHALL mark the selected row with the lilac focus token and bold, align gates as
`glyph name status duration` in fixed columns and align label/value facts in a two-column block. The
run list SHALL show the summary on the row, dim the metadata, bold the selected row, colour the phase
glyph with the existing phase token and mark findings with the gate glyph and label, not the coral
hue. A run row SHALL stay one line at 80 columns and truncate rather than wrap. Panels SHALL have a
bold title, a padded body and muted footer hints, separated by a blank line when the panel and the
frame have the room; a full-height panel omits that line instead of exceeding `rows`; the
approval overlay SHALL keep coral and every other panel SHALL use lilac. Empty states (`no activity
yet`, `no gate results`, `No changes exist yet`) SHALL stay muted and honest. Every state SHALL remain
readable with colour off and in ASCII, and no state SHALL paint a background or introduce a colour
outside the token module.

#### Scenario: the run view is structured

- **WHEN** a running run renders at 120×40
- **THEN** the header shows a bold id and phase with muted elapsed, tokens and cost
- **AND** the `Tasks` and `Activity` sections are titled and separated by a blank line
- **AND** the body has one column of padding

#### Scenario: the selected row is marked without colour

- **WHEN** `NO_COLOR` is set and the task graph shows a selection
- **THEN** the selected row carries the focus glyph, bold weight and its label
- **AND** no hue is needed to identify it

#### Scenario: gates and facts align

- **WHEN** a task detail shows two gates and the agent facts
- **THEN** each gate reads `glyph name status duration` in fixed columns
- **AND** the label/value facts line their values up in one column

#### Scenario: empty states stay muted

- **WHEN** a run has no activity or a task has no gate results
- **THEN** the pane says `no activity yet` or `no gate results` in the muted token
- **AND** no colour, glyph or border implies a failure

#### Scenario: no new colour is introduced

- **WHEN** the frame is rendered at truecolor depth
- **THEN** only the token module's hues appear
- **AND** no cell carries a background or reverse-video parameter

### Requirement: Status and control wiring live behind injectable modules

`packages/tui/src/model/status.ts` SHALL own the status source used by the one-second poll, and
`packages/tui/src/model/controls.ts` SHALL own `performControl`, the resume and land guards,
`startResume`, `startLand`, `startReword` and the resume, land and reword state transitions.
`UiData` and its pure helpers SHALL live in `packages/tui/src/model/ui-data.ts`. `entry.tsx`
MUST NOT define those symbols; it MAY re-export them so existing importers keep working. The
entry module SHALL be at most 1,600 lines.

#### Scenario: the entry is a shell

- **WHEN** `packages/tui/src/entry.tsx` is read
- **THEN** it does not define `performControl`, `createResumeGuard`, `createLandGuard`,
  `startResume`, `startLand`, `startReword`, `createStatusSource` or `UiData`
- **AND** it is at most 1,600 lines

#### Scenario: the controllers are testable without Ink

- **WHEN** the extracted status and control modules are imported by their unit tests
- **THEN** neither module imports Ink or React
- **AND** the tests pass a fake `Factory` and launcher without rendering a terminal

#### Scenario: behaviour is unchanged

- **WHEN** the existing controls, replay, approval and view suites run
- **THEN** they pass with their existing assertions
- **AND** no key, argv, notice or frame changes

### Requirement: A done run offers a pre-land diff

A `done` run SHALL offer `d` in its footer, before `l land`, and `d` SHALL open a full-height, read-only diff pane titled `Diff — <change-id>`. The pane SHALL show the change's patch against each touched repo's land base with one header per repo, and SHALL scroll with `j`/`k`, `PgUp`/`PgDn` and `g`/`G`; `Esc` SHALL close it and return to the run view. The footer MUST NOT offer `d` for any other phase or in replay: in any other phase pressing `d` MUST do nothing, while in replay it SHALL show the read-only notice and open no pane. The pane MUST NOT write, merge, fetch or read a log file. A read failure SHALL show its message as a notice and leave the run view open. The rendered frame, including the pane, SHALL never be taller than the terminal's rows.

#### Scenario: a done run opens the diff

- **WHEN** the selected run is `done` and the footer shows `d diff` before `l land`
- **THEN** pressing `d` reads the change diff and opens a pane titled `Diff — <change-id>`
- **AND** the pane lists each repo's header and patch lines
- **AND** no write, merge or fetch is performed

#### Scenario: other phases do not offer a diff

- **WHEN** the selected run is `implementing`, `paused` or `awaiting-approval`
- **THEN** the footer does not show `d diff`
- **AND** pressing `d` opens no pane

#### Scenario: the diff pane scrolls and closes

- **WHEN** the diff pane holds more lines than the body and the user presses `PgDn`, `G`, `g` and `Esc`
- **THEN** the offset moves by a page, to the end and to the start
- **AND** `Esc` closes the pane and returns to the run view
- **AND** the frame stays within the terminal rows

#### Scenario: replay does not read a diff

- **WHEN** `tui --replay` shows a done run and the user presses `d`
- **THEN** the footer does not advertise `d diff`
- **AND** the read-only notice is shown
- **AND** no pane opens and no diff is read

#### Scenario: a diff read failure is shown as a notice

- **WHEN** `d` is pressed and the diff reader rejects
- **THEN** the run view shows the reader's message as a notice
- **AND** no diff pane opens

### Requirement: The rewords mode is toggled from the run view

The run view SHALL bind `M` to toggling the selected run's `rewords` field when the phase is not
`done`, writing through `Factory.setRewords` and refreshing. The footer SHALL show
`M rewords on|off` and help SHALL describe it. A failed write SHALL surface a notice and keep the
previous state. Replay SHALL refuse `M`; no other run and no settings screen SHALL change.

#### Scenario: M turns the mode on and persists it

- **WHEN** a selected paused run has `rewords: false` and the user presses `M`
- **THEN** the run state is written with `rewords: true`
- **AND** the footer reads `M rewords on`
- **AND** after the refresh `w` treats a live driver of this run as available

#### Scenario: M turns the mode off again

- **WHEN** a selected run has `rewords: true` and the user presses `M`
- **THEN** the run state is written with `rewords: false`
- **AND** the footer reads `M rewords off`
- **AND** a live driver again makes `w` inert

#### Scenario: a done run has no toggle

- **WHEN** the selected run's phase is `done`
- **THEN** the footer shows no `M` hint and pressing `M` writes nothing

#### Scenario: replay refuses the toggle

- **WHEN** `tui --replay` shows a run and `M` is pressed
- **THEN** the UI says the stream is replayed and read-only
- **AND** no run state is written

#### Scenario: a failed toggle write is reported

- **WHEN** `setRewords` rejects while the user presses `M`
- **THEN** the notice carries the error message
- **AND** the footer still shows the previous on/off state

### Requirement: The TUI shows spend against budget caps
The TUI view-model SHALL read a run's budget figures from `Factory.status()` and show spent
tokens and cost, the effective cap, the spent percentage and a warning marker at `warnAt` in the
run header and run list, plus the pause reason when paused for budget. `budget.warning` events
SHALL add an activity line; the TUI MUST NOT read budget or usage files directly.

#### Scenario: The header shows a warning marker
- **WHEN** a run has spent `850` tokens of a `1000` token cap with `warnAt` `0.8`
- **THEN** the run view-model reports a warning and the header renders spent, cap, `85%` and the warning marker

#### Scenario: A budget pause shows its reason
- **WHEN** a run's phase is `paused` with `pausedReason` `budget`
- **THEN** the run view-model exposes the budget pause reason and the header renders it

#### Scenario: A budget warning event adds an activity line
- **WHEN** the event tail receives `budget.warning`
- **THEN** the activity list gains a resolution line naming the scope, spent and cap

### Requirement: The run view shows pull request state per repo

For a published run, the run view SHALL show one line per repo with the PR number, its state (`open`, `merged` or `closed`) and its URL, taken only from the optional `forge` field of the status document's run entry. It MUST NOT read `.factory/forge/<id>.json` itself. A run without forge state SHALL show no PR line. Replay SHALL render the same lines from the replayed status.

#### Scenario: Rendered lines for a published run
- **WHEN** the status document's run for `h1` has `forge` repos `api` (#1 open) and `web` (#2 merged)
- **THEN** the run view prints `#1`, `open` and the `api` URL on one line and `#2`, `merged` and the `web` URL on another

#### Scenario: No forge state, no section
- **WHEN** the run entry has no `forge` field
- **THEN** no PR section is rendered and the frame matches the pre-forge layout tests

#### Scenario: The TUI reads no forge file
- **WHEN** every file under `packages/tui/src` is scanned
- **THEN** none reads `.factory/forge` or imports a forge module at value level

### Requirement: `p` launches publish as a detached child

On the run view, `p` SHALL be offered only for a `done` run, SHALL confirm like `land`, and SHALL then launch a detached child through the launcher with action `{ kind: "publish", id }`, which produces `["publish", "<id>"]` (prefixed by the launcher with `-C <workspace>`). The TUI MUST NOT call publish in process. `strings.ts`, the help overlay and `docs/tui.md` SHALL list `p`.

#### Scenario: p launches publish
- **WHEN** the user presses `p` on a `done` run and confirms
- **THEN** the launcher receives `{ kind: "publish", id: "h1" }` and `actionArgs` returns `["publish", "h1"]`

#### Scenario: p is inert for other phases
- **WHEN** the run is `implementing` and the user presses `p`
- **THEN** no child is spawned and the status line says publish needs a done change

#### Scenario: The help names the key
- **WHEN** the help overlay and `loomwright tui --help` are read
- **THEN** both list `p` with its publish meaning
