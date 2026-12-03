# 0055 — reword validator feedback

## Context

`reword` runs one architect session over the change folder, then validates it with
`checkDesign` (OpenSpec strict plus the proposal and `tasks.md` checks) and on any issue rolls
the change folder back and throws. The architect has no shell, so it cannot run
`openspec validate` itself. A reviewer can suggest deleting or renaming a scenario, and every
manual retry repeats the same edit because the validator error was never shown. Design already
repairs itself in the same session through `AgentCall.retry`, so `reword` can use the same
mechanism.

## Decision

1. Reuse `p.call.retry` in one architect session, so the earlier edits and the cached context
   survive into the repair turn. Rejected: a new session per attempt (loses both); a
   factory-driven loop around the whole `reword` command (repeats its checks and its setup).
2. Feedback is the whole `checkDesign` issue list, the same check the commit uses, so nothing
   can exhaust the rounds unmentioned and then fail the commit. Rejected: `validateChange`
   alone, and special-casing only `omits scenario(s)`, which would leave the architect blind
   to the next issue the same validation reports.
3. The budget is `gates.maxRetries` (default 3, maximum 10; `0` disables the rounds), shared
   with design repair and gate retries (ADR-0021 accounting). Rejected: a new
   `workflow.rewordRepairs` key (a second knob for the same concept); an unlimited loop
   (runaway agent cost).
4. A reword-specific prompt, `rewordRepairPrompt`, next to `rewordPrompt` in `prompts.ts`.
   When any fed-back issue contains the OpenSpec 1.14.3 phrase `omits scenario(s)`, it adds a
   fixed block: the requirement and scenarios named by the validator still exist and must be
   retained in the `MODIFIED` block, deleting or renaming them is not a fix, a wording change
   keeps the heading and edits the body, and new scenarios may be added alongside. Rejected:
   static text in `templates/agents/architect.md` (no validator output, no names); giving the
   architect shell access (widens the permission model for something the factory already
   knows).
5. Intermediate edits stay on disk between rounds; nothing is committed, re-stamped or rolled
   back until the change validates or the rounds are exhausted. Exhaustion restores the change
   folder byte-for-byte, keeps the findings and throws the existing `does not validate` error.
   The scope audit, the immutable task DAG and the final validation still run after the loop,
   so they still win over a repaired validation.
6. No new state, event, config key, CLI flag or exit code. `--dry-run` and queued rewords call
   the same `reword`, so both get the rounds.

## Consequences

- A reword can cost more architect turns and usage; at worst it is `gates.maxRetries + 1`
  turns instead of one, and `0` turns the repair off.
- The targeted omission block tracks the pinned OpenSpec 1.14.3 message. A version bump that
  rewords it still feeds the raw issue back, but loses the explicit retention block; the
  integration test fails and forces a refresh.
- A crashed loop leaves the intermediate edits on disk, as a crash during any single architect
  turn does today.
- A queued reword keeps the run's driver busy for up to `maxRetries + 1` architect turns at a
  phase boundary.
- Nothing about what a reword may edit is widened: it stays wording only, the task DAG stays
  immutable, and the architect still cannot write outside the change folder.
