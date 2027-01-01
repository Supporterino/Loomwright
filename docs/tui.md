# The terminal UI

`loomwright tui` watches and drives runs from one terminal. It reads the stored event stream
(`.factory/events/<id>.jsonl`) and the read API (run state, status and the usage ledger). It renders
what they report and never reimplements pipeline rules. Budget figures come only from the `budget`
field of `Factory.status()`; the UI never reads budget or usage files directly.

The UI launches the long actions as detached CLI children and writes their output to a log under
`.factory/logs/`. The long actions are intake, approve, approve only, reword, reapprove, resume and
land. Start reword from the run view, not from the approval overlay. Its prompt travels as one
argv element.

The UI makes the short writes in-process. Answer, abort, retry and the rewords toggle return after
recording into the run's state. The UI persists an answer immediately when no driver owns the run.
Otherwise the answer goes into the run's command inbox and applies at the driver's next safe point.
While a live driver waits on a clarify prompt, it polls the inbox and consumes a matching `answer`
during the wait. This closes the prompt without a terminal keystroke.

Other commands still apply at the next safe point. Abort and retry never wait for a pipeline phase.
Quitting the UI, closing the terminal or crashing it leaves the run exactly as it would be without
the UI. Reopening finds it again.

## Opening it

```
loomwright tui
loomwright -C <dir> tui
```

`-C` selects the workspace exactly as it does for every other command. The UI needs a terminal.
Without a TTY and without `--replay`, it prints a hint that names `loomwright status <id> --watch`
and `loomwright events <id> --follow`, then exits 1. Listing and opening runs needs no install
marker. Starting a new change needs an initialised workspace. If the workspace is not initialised,
the dialog says to run `loomwright init`.

## The run list

The list shows the newest run first and uses a window. When the list outgrows the pane, the title
names the visible slice (`runs 1-9/60`). Use `j`/`k`, the arrow keys, `PgUp`/`PgDn` and `g`/`G` to
move the selection without scrolling the terminal.

Each row shows the change id and summary, the phase, the role, the token count, the cost and the
elapsed time. When a change has a budget, the row shows spent and effective cap with the percentage
(for example `850/1.0k tokens (85%)` and `$0.42/$1.00 (42%)`), a `budget warning` marker once spend
reaches `tokens.budgets.warnAt`, and the pause reason when the run is paused for `budget`. A run with
spec findings shows the count after the id and summary (`2 findings`).
The role is `active (pid <n>)` for the driver that holds the lock, `queued #<n>` for a change that
waits its turn, and `idle` otherwise. With no runs, the list says
`No changes exist yet. Press n to start one.`

## The run view

The header repeats the phase glyph and label, the id, the elapsed time, the token count, the cost
and the role. With a budget it shows spent/cap and percentage, the warning marker at `warnAt`, and
the pause reason when paused for budget (`paused — budget cap exceeded`). The view adds one column
of left padding and titles its two sections `Tasks` and `Activity`. The task graph follows
`tasks.md` order. It shows each task's status glyph and label, repo and attempt.

When a run is published, the run view shows one line per repo from the status document's
`forge` field: `<repo> #number state url`. The state is `open`, `merged` or `closed`. The UI
reads the stored state and never calls the forge API.

Select a task to show the task detail. Below 100 columns, use `Enter` to drill into the task. The
detail shows the agent role and model, retries, a `budget` row with task spent, cap, percentage and
warning marker when a task budget exists, the gates that fit with their step, status and duration,
and the task's activity. When more gates exist than the terminal has rows, the list ends with an
`N more gates` row. This keeps the activity tail and footer in their rows.

A `done` run offers `d diff` in the footer, before `l land`. The `d` key opens a full-height,
read-only pane titled `Diff — <id>`. The pane shows one header per touched repo, followed by its
patch against the land base. Use `j`/`k`, `PgUp`/`PgDn` and `g`/`G` to scroll it. `Esc` returns to
the run view.

The activity tail folds every run event, not only an agent's tool lines. Design, approval,
installs, merges, closing, progress, heartbeats and budget events all land there. A
`budget.warning` or `budget.exceeded` event adds an activity line naming the limit, scope, spent and
cap; a `budget.raised` event adds a line naming the previous cap and new cap.

Each line reads `source • kind • text`. When a line's event names a `.factory/logs/` file, the
line shows that reference after the arrow. The UI never opens the file.

Heartbeats coalesce into one line in place, so a quiet run does not fill the tail. The overview
keeps a four-row floor for the tail. When the tail needs more rows, the task graph gives them up
and scrolls instead, so the log never shrinks to zero.

A run paused on spec findings says `paused — 2 spec findings need reword` under the header, in
words as well as the phase glyph. At `awaiting-approval`, the header carries the approval banner
and the overlay opens over the run (see [Approving](#approving)).

## Findings and reword

The run view offers `w` when the CLI accepts a reword. This condition holds for an approved,
non-done run in `queued`, `implementing`, `reviewing`, `contracts`, `full-suite`, `closing`,
`paused` or `aborted`, when either no driver is alive or the run's `rewords` is true. The `design`,
`awaiting-approval` and `done` phases offer no `w`. Another change that holds the lock stays inert
in every mode.

The panel lists every spec finding 1-based, in the same order as `reword --finding <n>`. Each
finding shows its severity, `file:line` when known, problem and fix. The findings are read-only.
The prompt is optional when findings exist and required when there are none. The confirm is
unavailable until the prompt is non-empty. `Ctrl-J` inserts a newline, `Enter` confirms and `Esc`
backs out. The confirm line shows the argv template `reword <id> --prompt <text>` with the typed
prompt substituted. Confirming with an empty prompt launches `reword <id>`. The prompt travels as
one argv element.

Confirming launches the reword child detached through the same launcher and logs it under
`.factory/logs/`. A non-zero exit shows the exit code and the log tail in the panel, then leaves
the panel actionable again. With the run's mode on, the launched reword queues itself and the live
driver applies it at the next phase boundary. The panel's success therefore means "queued", not
"applied".

When a live driver owns the run and the mode is off, `w` stays inert and the CLI's reason names
the pid (`<id> is being driven by pid <n>; stop it first`). If another change holds the lock, the
footer names it instead
(`<other> is the active change; finish or abort it before rewording <id>`). When the footer is too
narrow for the reason, it clips the reason to the room the enabled keys leave, so `q` and `?` stay
visible. Press `w` to show the full reason as a notice.

## The activity log

`L` opens a full-height read-only pane over the current view, in the current scope. `Tab` cycles
run → task → repo and skips a scope the run cannot name. `j`/`k` and the arrows move one line.
`PgUp`/`PgDn` page through the log. `g`/`G` jump to the ends. `f` toggles follow, which is on by
default. `Esc` returns to the view. The pane works the same in replay and writes nothing.

A task's scope is its own step lines only. Reviewer, explorer, install and full-suite lines stay
out of it even when they belong to the same repo. `Tab` moves to the repo scope for those lines.
`review:<repo>` and `explore:<repo>` map to that repo, and a full-suite gate named after it maps to
that repo too. Each line keeps its own step label. The contract review is cross-repo and stays
run-scoped.

## Layout

The UI renders at 80×24 and larger. Every region that can grow carries a row budget and a scroll
offset. The frame never exceeds `rows` lines and the footer is always its last row.

At 100 columns and wider, the UI uses two panes. The left pane shows the run list or the task
graph. The right pane shows the detail and the run-level activity tail.

Below 100 columns, the UI uses one pane. The run view shows the task graph followed by the
run-level activity tail, sized to the rows left. Drilling into a task replaces both with its
detail.

The UI windows the two-pane list preview and the task graph; Ink does not scroll them. `Enter`
drills from the list into the run and from the task graph into the task detail. `Esc` backs out of
the detail to the graph, then out of the run to the list.

## Keys

| Key             | Action                                                                                  | When                                                   |
| --------------- | --------------------------------------------------------------------------------------- | ------------------------------------------------------ |
| `n`             | Start a new change (text or request file)                                               | Run list                                               |
| `Tab`           | Toggle text mode and file mode                                                          | New-run dialog                                         |
| `Tab`           | Cycle the log scope run → task → repo                                                   | Activity log                                           |
| `Enter`         | Open the selected run or task; confirm; open the answer composer; record                | List, task graph, confirmations, questions             |
| `Esc`           | Back out of a panel or the task detail; cancel; collapse the gate overlay to the banner | Panels, confirmations, `idle`/`failed` gate            |
| `j` / `k`       | Move the selection or scroll                                                            | List, task graph, questions, activity log              |
| `PgUp` / `PgDn` | Page the selection or the log                                                           | List, task graph, activity log                         |
| `g` / `G`       | Jump to the first or last row                                                           | List, task graph, activity log                         |
| `f`             | Toggle follow in the log                                                                | Activity log                                           |
| `a`             | Approve and run: record the approval and start implementation                           | Gate overlay or its banner, with `git user.email`      |
| `A`             | Approve only: record the approval, implement nothing                                    | Gate overlay or its banner, with `git user.email`      |
| `w`             | Reword: let the architect apply the spec findings, or use a prompt                      | Run view, when the CLI accepts a reword                |
| `M`             | Toggle the rewords mode for the selected run                                            | Run view, when the phase is not done                   |
| `R`             | Reapprove: accept a hand-edited spec                                                    | Gate overlay or its banner, after an approval recorded |
| `r`             | Resume a paused, aborted or queued run                                                  | Paused/aborted/queued run, and the approve-only wait   |
| `x`             | Abort, after a confirmation                                                             | Any run not done or aborted                            |
| `t`             | Retry the selected failed task                                                          | Only when the selected task is failed                  |
| `d`             | Show the change diff against each touched repo's land base                              | A `done` run                                           |
| `l`             | Land: merge the change branches into their base branches locally                        | A `done` run                                           |
| `p`             | Publish a done run: push branches and open pull requests (detached)                     | A `done` run                                           |
| `L`             | Open the activity log in the current scope                                              | Run view                                               |
| `Q`             | Open the questions pane (selects the first pending record)                              | Only when the run has questions                        |
| `Ctrl-J`        | Insert a newline                                                                        | Intake text, answer composer, reword prompt            |
| `?`             | Help                                                                                    | Everywhere                                             |
| `q`             | Quit                                                                                    | Run list, run view, help and the approval overlay      |

The approval keys are conditional. `a`, `A` and `R` act on the overlay or its collapsed banner.
`R` only appears after the factory records an approval. `w` appears only when the CLI accepts a
reword. `M` appears only when the phase is not `done`. `t` appears only for a failed task. `Q` appears only
when questions exist. `d`, `l` and `p` appear only for a `done` run. The footer lists the keys valid in
the current state with the same labels. Both the footer and this table name the keys above.

## Starting a change

1. Press `n` to open the intake dialog.
2. Press `Tab` to switch between text mode and file mode.
3. In text mode, type the request.
4. In text mode, press `Ctrl-J` to insert a newline.
5. In text mode, press `Enter` to start the change.
6. In file mode, type a path; completion lists matches.

In text mode, the UI refuses a blank or whitespace-only request with `the request is empty` and starts
nothing. In file mode, the panel shows the resolved path, the byte size and a preview of the first
20 lines, trimmed to what the terminal has room for with the shown count named. The UI refuses each
missing path, directory, non-regular file, unreadable file and empty file with the reason and
starts nothing.

Starting the change launches `loomwright run` as a detached child (`--no-interactive`) from the
current workspace. The dialog shows the spawn log path (`.factory/logs/tui-spawn-*.log`) and its
last lines. If another change is active, the dialog says the factory drafts the change under
`.factory/drafts/<id>` and queues it after approval. A non-zero exit shows `exited with code <n>`
with the log tail and leaves the dialog open. Correct the request and retry.

## Approving

A run at `awaiting-approval` opens the approval overlay on its own. The phase drives the overlay,
not a keystroke. Three actions are available, each behind a confirmation:
- `a` **approve and run** records the approval, commits the spec and starts implementation locally.
- `A` **approve only** records the approval and implements nothing. The waiting state then shows
  the `r` resume hint and the equivalent CLI command. The `r` key launches `resume <id>` through
  the same launcher seam. It stays offered on the `queued` run after the overlay closes, so
  approving only never strands a run in the UI.
- `R` **reapprove** accepts a spec edited after approval, naming the short spec commit.

At `idle` or `failed`, `Esc` collapses the overlay to the coral banner under the header. The banner
names `a approve and run`, `A approve only` and `R reapprove`. Pressing one of those keys reopens
the overlay without acting. The next press confirms. `Esc` is inert while the overlay is
confirming, launching or waiting, and the footer says so. `n` cancels a confirmation.

Approving (`a`, `A`, `R`) requires `git user.email`. Without it, the overlay shows exactly
`git user.email is not set; it records who approved` and the actions stay unavailable. `Enter` or
`y` confirms. `n` cancels. While the child runs, the overlay is read-only and waits for the phase
to move (`approve` for `queued`/`implementing`, `approve only` for `queued`, `reapprove` for
`awaiting-approval`/`queued`). Where the action records one, it also waits for `approval.granted`.
A non-zero exit shows the code and the log tail and makes the overlay actionable again.

## Landing

To land a `done` run:
1. Press `l` to open the confirmation. It names the change id. It states that landing merges the
   change branches into their base branches locally, deletes those branches once merged, and
   removes the run's worktrees and run state. It also states that landing pushes nothing.
2. Press `Enter` or `y` to confirm. The UI starts one detached `loomwright land <id>` child through
   the same launcher as the other long actions.
3. To cancel, press `Esc` or `n`.

A failed land shows the exit code and the spawn log tail and leaves the run selected with its
branches intact. On success, the run leaves the screen and the list comes back with a notice. The
`--dry-run` and `--local` flags stay CLI flags, and the UI does not offer them. Publish (`p`) is
offered only for a `done` run, so the TUI does not need `land --local`; see
[docs/cli.md](cli.md#land).

To publish a `done` run, press `p`. The UI confirms that the change branches are pushed and pull
requests are opened, then starts one detached `loomwright publish <id>` child. Publishing needs
`forge.enabled`; without it the child exits 4 and the UI shows the log tail.

## Questions and answers

When the run has questions, press `Q` to open the questions pane. Its first line is the run's
questions file (`openspec/changes/<id>/questions.md`). Each record shows the step, the question
and its status. A long list scrolls.

To answer a question:
1. Select an unanswered record.
2. Press `Enter` to open the composer.
3. Type text with the printable keys, including `j` and `k`.
4. Press `Ctrl-J` to insert a newline.
5. Press Backspace to delete a character.
6. Press `Enter` to record the answer.
7. To discard the draft, press `Esc`. The pane returns to the records and stays open.
8. Press `Esc` again to close the pane.

Recording keeps the pane open and advances to the next unanswered record. The UI refuses an
empty answer with `the answer is empty` and records nothing.

A `pending` record from a waiting clarify prompt renders as awaiting answer with an `Enter` answer
hint, and `Q` selects the first pending record. Recording an answer for a pending question while
no driver owns the run settles it to `answered` and writes `question.answered` and both
clarification files.

While a live driver waits on the prompt, `Factory.answer` writes the answer to the run's inbox
and the driver consumes it during the wait, so the prompt closes without a terminal keystroke. A
non-matching answer or another command stays queued for the next safe point.

The heartbeat shows `waiting for your answer` with the pending question line. The
`workflow.clarifyTimeoutMinutes` key bounds how long the wait continues before it records the
question unanswered.

When Ctrl-C or SIGTERM interrupts a wait tied to a change, the CLI prints
`answer in loomwright tui (Q), then loomwright resume <id>`.

The UI is honest about what that means. While a live driver owns the run, an answer waits for the
driver's next safe point. After recording, the record reads exactly
`recorded — applies at the next step` until the run emits its `question.answered` event. When no
driver owns the run, the UI persists the answer immediately. The record then reads
`answered — <answer>` straight away. It still reads that way after a restart because the UI reads
it from refreshed run state, not from its own memory. The UI never claims the answer was applied
before the run emits the event, and the live-driver wording promises only the next safe point. The
UI does not ask the run on its stdin, so it records the answers that you type here.

Answering at `awaiting-approval` or `paused` changes only the Q&A. It causes no phase change, no
approval, no task and no redesign. An approved spec stays approved until `reword` or `reapprove`.

## Flags

```
loomwright tui [--replay <file>] [--once] [--ascii]
```

- `--replay <file>` renders a recorded JSONL event stream instead of a workspace.
- `--once` renders exactly one frame, prints it and exits; it requires `--replay`.
- `--ascii` forces the ASCII glyph set.

Exit codes: `0` ok; `1` no TTY and no `--replay`; `2` invalid flags, `--once` without `--replay`,
or an unreadable `--replay` file.

## Accessibility

Every state carries a glyph and a label and never relies on colour alone. Titles are bold and
metadata is muted. Gate names, statuses and durations sit in aligned columns. The task facts form
a two-column block. Lilac (`#8E9BEA`) marks focus and running. Coral (`#E0714F`) appears only at
the approval gate. Nothing paints a background. The UI writes no colour outside the token module.
Glyph, label and weight tell failed, blocked and passed apart. The selected row still reads
without colour because its focus marker and bold carry it.

`NO_COLOR` disables colour while the glyphs and labels stay. The `--ascii` flag forces the
printable ASCII glyph set, as do `TERM=dumb` and a locale that is not UTF-8. Input is keyboard
only. The UI adds no mouse handling.

## Replay

`--replay` renders a recorded stream through the same tree and view-model as a live run, without a
workspace. It is read-only. Intake, approve, reword, reapprove, resume, abort, retry, answer, diff
and land are disabled. No status poll starts and no child spawns. Pressing a write key says the UI
replays the stream and treats it as read-only. The activity log opens and scrolls in replay too.
`L`, `Tab`, `f`, `j`/`k` and `g`/`G` move through the recorded lines, and nothing launches or
writes. `--once` renders that one frame into stdout with no cursor-control sequences and exits 0,
which is what CI runs. A replay is not a workspace. It reads the file, writes nothing and changes
nothing in `.factory/`.

## Not in this release

The release has no daemon, no web UI and no browser UI. Remote nodes are not addressable. The UI
ignores mouse input. Themes stay fixed to the brand tokens. The UI does not expose the run state's
`pause` control. Log search, filter and copy, per-finding `--finding` selection and finding editing
are follow-ups.
