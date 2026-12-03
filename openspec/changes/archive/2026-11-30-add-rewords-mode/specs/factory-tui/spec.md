# factory-tui Specification

## MODIFIED Requirements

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

## ADDED Requirements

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
