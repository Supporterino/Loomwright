## Why

`reword` runs one architect session, validates the result once and, when OpenSpec rejects it, rolls the change folder back and discards the validator output. The architect has no shell and cannot run `openspec validate`, so it never learns why the edit failed. When a reviewer asks for a scenario to be dropped or renamed inside a `MODIFIED` requirement, OpenSpec 1.14.3 answers `MODIFIED "<requirement>" omits scenario(s) the current spec still has: "<scenario>"`; the next manual `reword` edits the same way and fails again.

## What Changes

- `reword` keeps the architect session open after a successful turn and validates the change; when issues remain, it sends them back to the same session as a follow-up prompt, up to `gates.maxRetries` rounds.
- A new `rewordRepairPrompt` lists every issue verbatim and, for an `omits scenario(s)` issue, adds a fixed block naming the requirement and scenario(s): they must be retained, and deleting or renaming them is not a fix.
- Intermediate edits stay on disk between rounds; nothing is committed, re-stamped or rolled back until the change validates or the rounds are exhausted.
- An exhausted loop restores the change folder byte-for-byte, keeps the findings and throws the existing `does not validate` error with the remaining issues.
- The guardrails stay: the scope audit, the immutable task DAG and the final validation run after the loop; `--dry-run` and queued rewords get the same rounds.
- Documentation: a new ADR, the decisions index, `ARCHITECTURE.md` prose and the `reword` section of `docs/cli.md`, plus a changeset.

## Capabilities

### New Capabilities

- `reword-repair`: feeding OpenSpec validation issues back to the reword architect, the scenario-retention guidance, and the limits that keep the reword contract intact.

### Modified Capabilities

- none

## Impact

- Repo: `loomwright` (`packages/core/src/pipeline/reword.ts`, `packages/core/src/pipeline/prompts.ts`, tests in `packages/cli/test/reword.test.ts` and `packages/core/test/reword-repair.test.ts`, the reword branch of `test/fixtures/factory-script.ts`).
- Public surface: no new CLI flag, exit code or config key. `gates.maxRetries` (default 3, max 10) now also bounds reword repair rounds.
- Contracts: none configured; no protocol, event or run-state change. Feedback is prompt text only; the architect's permissions are unchanged.
- Data: no migration. Findings, approvals and run state keep their shape.
- Tests: unit tests for the repair prompt and its omission guidance, plus CLI tests with the pinned OpenSpec binary for a deleted scenario that is restored, the round cap and the dry-run path.
- Release: a changeset is required for the `packages/` edits.
