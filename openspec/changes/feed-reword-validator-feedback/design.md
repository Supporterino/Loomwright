## Context

`reword` (`packages/core/src/pipeline/reword.ts`) opens one architect session, then validates once through `checkDesign` (OpenSpec strict plus the proposal and tasks checks) and on any issue rolls the change folder back and throws. `p.call` already supports same-session follow-up prompts through `AgentCall.retry` (`context.ts`), and design uses exactly that: `design.ts` returns `designRepairPrompt(issues)` while issues remain, bounded by `gates.maxRetries`.

The architect has no shell (`policy/permissions.ts` grants read/edit under `openspec/changes/*` plus graph queries), so it cannot run `openspec validate`. OpenSpec 1.14.3 rejects a `MODIFIED` requirement that omits a scenario the main spec still has with `MODIFIED "<requirement>" omits scenario(s) the current spec still has: "<scenario>"`; a reviewer can suggest deleting or renaming that scenario, and every manual retry repeats the same edit because the error was never shown.

## Decisions

1. **Reuse `p.call.retry`, one session.** The follow-up prompt goes to the same architect session, so the edits from the previous turn and the cached context stay available. Rejected: opening a new session per attempt (loses both). Rejected: a factory-driven loop around `reword` (would repeat the whole command and its checks).
2. **Feedback is the whole `checkDesign` issue list.** The loop validates with the same function the final gate uses, so nothing can exhaust the rounds unmentioned and then fail the commit. Rejected: `validateChange` only, which would leave a proposal or tasks.md issue invisible for every round and then fail at the end anyway.
3. **Bound by `gates.maxRetries`.** Default 3, maximum 10, the same budget design repair uses (ADR-0021 accounting). `0` means no repair rounds. Rejected: a new `workflow.rewordRepairs` key (a second knob for the same "how many repair rounds" concept) and an unlimited loop (runaway agent cost).
4. **A reword-specific prompt with a fixed omission block.** `rewordRepairPrompt(issues)` sits next to `rewordPrompt` in `prompts.ts`. Detection is the `omits scenario(s)` phrase, not parsing requirement or scenario names: the exact issue line already carries both, and the block adds the rule that the named scenarios must be retained, that deleting or renaming them is not a fix, and that a wording change keeps the heading and edits the body. Rejected: changing `templates/agents/architect.md` only, because static text carries neither the validator output nor the names; rejected: giving the architect shell access, which widens the permission model for something the factory already knows.
5. **Loop boundaries and rollback.** The retry callback returns `undefined` on a handoff that is not `done` — blocked or failed — and after the cap, so no repair prompt follows either case. Intermediate edits stay on disk. All existing post-call checks (problem, scope audit, DAG signature, final validate) run unchanged after the loop; the problem check turns a non-`done` handoff into the existing `could not reword` error whose text is `the architect reported <status>` (`the architect reported failed` for a failed handoff). Only the final failure rolls back, and the `before` snapshot still covers the whole attempt. A DAG or scope violation therefore still wins over a repaired validation.
6. **No new state, event, config or CLI surface.** `--dry-run` and queued rewords call the same `reword`, so both get the rounds without edits to the command or `drive.ts`.
7. **Documentation.** ADR-0055 records the shared `gates.maxRetries` budget; `ARCHITECTURE.md` prose and `docs/cli.md` mention the repair rounds.

## Contract changes

None. No API schema, event payload, run-state field or config key changes.

## Risks

- **Assumption on the unanswered clarification:** every `checkDesign` issue is fed back, not only `omits scenario(s)`. Special-casing one message would still leave the architect blind to the next issue the same validation reports; the omission phrase gets additional guidance. If the intent was strictly one message, the loop can be narrowed later without a contract change.
- The targeted guidance matches the OpenSpec 1.14.3 phrase `omits scenario(s)` (pinned devDependency). A version bump that rewords it still feeds the raw issue back, but loses the explicit "retain the name" block; the integration test fails and forces a refresh.
- Repair rounds share the `gates.maxRetries` budget with design repair and gate retries, and `0` disables repair entirely. That matches the existing accounting and needs the ADR note.
- A queued reword keeps the run's driver busy for up to `maxRetries + 1` architect turns at a phase boundary; the command has no timeout beyond the runtime session.
- A crash mid-loop leaves the intermediate edits on disk, as a crash during any single architect turn does today. `reword` still refuses an uncommitted spec, so the next invocation asks for a commit or `reapprove`.
- The CLI test needs a real base spec under `openspec/specs/<capability>/spec.md` and a `MODIFIED` delta; the current fixture only writes `ADDED` deltas. `factoryScript` must route the repair prompt to the reword callback, and the tests branch on `call.turn` (the runtime already exposes it).
