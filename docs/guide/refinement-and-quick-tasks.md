# Refinement and quick tasks

This page explains the refinement flow, agent-raised questions and the quick-task path.
Spec approval remains the only hard gate. For all flags, see [the CLI reference](../cli.md).

## Refine a request first

Use `refine` to shape a request before any model work starts.
It asks scope, out-of-scope, verification and constraint questions, then writes the result to
`.factory/requests/<slug>.md`. It designs and implements nothing.
1. Run `loomwright refine "<request>"`.
2. Answer the questions in the terminal.
3. Read the file under `.factory/requests/`.

Feed the file to `run --request`:
1. Run `loomwright run --request .factory/requests/<slug>.md`.
2. Wait for the change to reach spec approval.

If the request contains backticks, quotes or `$`, use `--request-file <file>` to pass the path
without shell expansion. `run --interactive` was removed; use `refine` and `run --request`.

## Answer agent-raised questions

During `run`, the intake orchestrator and architect can raise `openQuestions` in a handoff.
When stdin is a terminal, the CLI asks each question and sends the answer back to the same
session. The Q&A is recorded in `openspec/changes/<id>/questions.md` and
`.factory/clarifications/<id>.md`.
1. Read the question in the terminal.
2. Type the answer and submit it.

`workflow.refine` gates asking, and `workflow.clarifyRounds` (default `2`) caps the rounds per
phase. Questions beyond the cap are recorded `unanswered`.

When no one can answer, pass `--no-interactive`. Without a TTY, the CLI records the questions
without asking and continues as if `--no-interactive` were set.

## Set a clarify timeout

`workflow.clarifyTimeoutMinutes` bounds the wait for each question. It takes an integer from
`0` to `1440`; the default is `0`, and `0` disables the timeout.

When the timeout expires, the CLI closes the prompt, records the current and remaining
questions as `unanswered`, keeps earlier answers and continues as with `--no-interactive`. A
hint names `loomwright tui (Q)`.

While a prompt waits, the heartbeat reports `waiting for your answer` and the wait does not
count as agent time.

## Answer from the TUI

If you press Ctrl-C during a clarify wait tied to a change, the CLI prints:

```
answer in loomwright tui (Q), then loomwright resume <id>
```

The CLI cancels the prompt, records pending questions as `unanswered` and stops resumable in
the current phase with exit code `6`.
1. Run `loomwright tui`.
2. Press `Q` to open the questions pane.
3. Select the pending question and write the answer.
4. Run `loomwright resume <id>`.

The recorded answer is used at the next step, and the question is not asked again. See the
[TUI reference](../tui.md) for the questions pane.

## Run a quick task without OpenSpec

`loomwright quick "<task>"` is the no-OpenSpec path. It creates a `task/<slug>` branch (with
the prefix from `workflow.quick.branchPrefix`), implements the task, runs the repository gates,
runs one review pass and makes one local commit. It never pushes, and the branch stays checked
out. It still applies edit scope, secret rules and gates; it skips only the spec and the
approval hash.
1. Run `loomwright quick "<task>"`.
2. Add `--repo <name>` if you want to target one repository.
3. Add `--agent <id>` if you want a custom implementer.
4. Add `--no-review` if you do not want the review pass.
5. Review the local commit on the checked-out branch.

For every flag and option, see [the CLI reference](../cli.md).
