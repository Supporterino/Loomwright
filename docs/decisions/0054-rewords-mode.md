# 0054 — rewords mode

## Context

A spec finding is fixed with `reword`, which runs one architect session over the change folder,
rewrites the spec and re-stamps the approval. That session ran in the calling process, so the
command refused while the run's own driver was alive: the user had to stop the run, reword and
resume. A long implementing or full-suite phase therefore left findings stranded until the change
paused or finished. The driver already reads a command inbox for `answer` and `pause` between phase
steps, which is the same safe point a spec rewrite needs.

## Decision

1. The mode is opt-in. `workflow.rewords` in `factory.config.jsonc` defaults to `false`, and each
   run records its own `RunState.rewords`, so a later config change cannot enable the mode for a run
   that already exists.
2. `run --rewords` initialises the new run with the mode on, and `resume --rewords` turns it on for
   that run before driving; a later resume without the flag keeps the recorded value.
3. With the mode on and the run's own driver alive, `reword` writes one `reword` command to
   `.factory/commands/<id>/`, prints the driver pid and exits `0`. The prompt and the 1-based
   `--finding` numbers travel with the command. The driver applies the normal reword rules at the
   next phase boundary, between phase steps, so an in-flight task, gate or agent turn is not
   interrupted. A failed queued reword is reported once, its command is removed and run state and
   approval are left as they were.
4. Another change holding the active lock, and a run with `rewords: false`, keep the existing
   refusal. `reapprove` is not covered by the mode and still needs an idle driver.
5. The TUI binds `M` in the run view, when the phase is not `done`, to toggle the selected run's
   `rewords` field through the same run-state write, and shows `M rewords on|off` in the footer.
   Replay refuses the write. With the mode on, `w` stays available while the run's own driver is
   alive, and the launched child takes the queued path.

Rejected: a second architect session alongside the driver (two writers on one spec and approval); a
config-only switch with no per-run value (a config edit would silently change a run already in
flight); a separate daemon that owns the queue (another process, socket and failure mode for one
command file).

## Consequences

- A reword waits for the current phase step to end. The CLI output and the TUI panel mean "queued",
  not "applied".
- Existing run files parse with `rewords: false`; changing the setting only affects runs created
  after the change.
- Users must learn the flag and the `M` toggle, and the mode adds a field to run state, the read
  API and the TUI view model.
- Nothing about what a reword may edit is widened: the task DAG stays immutable, the architect
  still cannot write outside the change folder, and the approval is re-stamped through the same
  validation.
