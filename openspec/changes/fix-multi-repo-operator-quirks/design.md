# Design — fix-multi-repo-operator-quirks

## Context

These items come from about 25 real changes in a five-repo submodule workspace. The user asked for all of them in one change. The workspace graph could not be queried in this session (shell was denied). Paths below come from glob, grep and reads, so implementers should confirm symbols before editing.

Facts found while designing:

- `FactoryError.details` is already printed by `packages/cli/src/main.ts` `report()`, and `reapprove` already passes `check.issues`. `packages/cli/src/bin.ts` calls `process.exit(code)` straight after `process.stdout.write`. On macOS, pipe writes are asynchronous, so pending output is dropped. This explains B5 (`events | grep` printed nothing) and very likely C1's missing issue list (stderr piped through `tee` or `2>&1`). The fix is to flush before exit, not to change the error printers.
- `scheduler.ts #spend` emits `retry` with `reason: event` (`"error"`, `"gate-failed"`) and stores the message only in `lastGateOutput`. That is D2.
- `doctor.ts SHELL_BUILTINS` lacks `continue`, `break`, `case`, `in` and others. That is F1.
- `contracts/gate.ts` diffs every `json-schema` contract with direction `"input"`. That is C5.
- The top-level config key `artifacts` already exists (the records export). The new section is therefore called `crossRepoArtifacts`.
- `profiles/index.ts` has per-language `testGlobs`. Test-path checks reuse them.
- There is no Prisma detection in this checkout (`grep -i prisma` finds nothing in `packages/`), so E3 is a doctor check, not a detection change.

## Decisions

1. **One contract-first task (1.1)** adds every config key, run-state field and event type. Each later task depends on it. This keeps `schema.ts`, `run.ts` and `protocol/src/events.ts` out of the parallel tasks.
2. **Artifacts are orchestrator steps, not sandbox exceptions (A1).** The new `packages/core/src/crossrepo/` module builds in a temporary detached worktree of the provider's change-branch head. It copies the outputs, runs `after` in a temporary checkout of the consumer's change branch, and moves the branch through the same path that task merges use. `build` and `after` run under the same execution policy as the existing dependency-install step. They never run inside an agent session. Rejected: widening the sandbox to read sibling repos (out of scope, and it does not commit anything); having agents copy files (the cause of the blocks).
3. **Sync runs inside the provider task's merge**, before the task is reported `merged`. Dependents therefore cannot start early, and no extra scheduling state is needed. A failing sync pauses the run (exit 6) without spending a task's budget, and `resume` retries it.
4. **A2: the step re-runs automatically on every provider-branch move.** The user left this to us, and a warning alone would still let a stale `bun.lock` through. A re-run is skipped when the provider head equals the recorded `artifacts[name].providerHead`. Content-identical results make no commit. A new commit clears `gatesPassed` on unmerged consumer tasks and drops that repo's last full-suite summary. A drift check before the full suite catches edits made outside the factory. Lockfile integrity (`bun add ./vendor/x.tgz`) is the job of the configured `after` command, and the docs say so.
5. **A3:** contract ordering is narrowed only for consumers with a `pin`. Unpinned contracts keep today's rule, so existing configs behave the same. No ordering rule is added for `crossRepoArtifacts`: the sync already happens inside the provider merge, and the architect declares deps.
6. **B1: rebase at attempt start, not in `retry`.** `retry` runs offline with no driver. The attempt is the one place that sees the current change head every time. Uncommitted work is stashed (`-u`) and restored. On conflict, the stale work goes to a patch file and the worktree is reset. Rejected: a `retry --rebase` flag, because operators would forget it. Rejected: failing the task, which is the loop we are fixing.
7. **B2: amendments live in run state** (`tasks[].touches`, `tasks[].answers`). Context packs are no longer hand-edited. The prompt builder (`pipeline/prompts.ts`) renders the answers. Before approval, `retry` refuses and points to `tasks.md` (C4).
8. **B3:** test-gap findings reuse the review-fix machinery (`addTask`, `findingPack`) with ids `fix-<repo>-gap-<k>`. There are at most 2 gap rounds per test task (`gapRounds`) to avoid fix/test ping-pong. The tester prompt changes from "report under risks" to "report a finding".
9. **F4:** batching is deterministic. All of one pass's findings in one repo that match test globs become one task. Scenario tags are a prompt rule (`scenario: <name>`), with no code parser.
10. **C1:** `openspec.nonBlockingWarnings` filters warning-level issues by case-insensitive substring. The installed OpenSpec version goes into an optional `tools.openspec.installed` field in the lock, so there is no `lockVersion` bump and old locks still parse. It also goes into `run.toolVersions.openspec` at approval. Rejected: pinning OpenSpec itself, since Homebrew updates it outside our control. Rejected: dropping `--strict`, since warnings stay useful for new specs.
11. **C2:** the race must be reproduced by a back-to-back test before it is fixed. Candidates: `withPipeline` closes the runtime before releasing the driver lock; the old opencode child process is still shutting down while the next `resume` starts one; the run-state write in `retry` is not yet visible. The task records the root cause in ADR 0057. `reapprove --resume` sidesteps it by driving in the same process.
12. **C3:** `discard` archives before it deletes and needs `--force` once the change is approved. `--allow-plan-change` keeps merged tasks, which must still be present unchanged, and replaces the rest from `tasks.md`.
13. **D1:** `commits.sign: false` adds `-c commit.gpgsign=false -c tag.gpgsign=false` to every factory git invocation (one setting in `git/signing.ts`, applied in `exec.ts`'s `git()`). This covers merges and rebases with no per-caller changes. A timed-out commit, merge or rebase raises `CommitTimeoutError`. The scheduler treats it like a halt: the task goes back to pending with `gatesPassed` kept, its budget is untouched, and the run pauses with the signing settings in the reason.
14. **D3:** reconnect only on connection errors (refused or reset), with delays 1, 2, 4, 8 and 16 s that tests can inject. If the server process exited, it is restarted once before the retries. POSTs are only retried on connection-refused errors, so a turn is never sent twice.
15. **E1:** a new `gates` command with a `refresh` subcommand. `gate` (singular) stays the manual gate runner. `resume` compares only the `gates` section of the config with the snapshot.
16. **Output flush (B5/C1):** `bin.ts` waits for both streams to drain, then exits with the code.
17. **Request file:** `--request-file` exists only in the TUI today, so it is added to `run`. The e2e example goes in `docs/cli.md`. `docs/e2e/*.md` are recorded transcripts and are not hand-edited.

## Contract changes

There are no workspace contracts. Internal surfaces that change:

- Config keys: `crossRepoArtifacts`, `contracts[].pin`, `contracts[].direction` (json-schema only), `gates.extra[].repos`, `commits.sign`, `openspec.nonBlockingWarnings`.
- Run state: `tasks[].answers`, `tasks[].base`, `tasks[].gapRounds`, `artifacts`, `toolVersions`.
- Lock: optional `tools.openspec.installed`.
- Events: `task.amended`, `task.rebased`, `artifact.synced`, `artifact.failed`, `artifact.drift`, `gates.refreshed`, plus optional `task.started.base` and `task.retried.error`. Updates go to `docs/events.md`, the protocol test and the TUI facts.

## Risks

- This is a large change (28 tasks). `implement.ts`, `scheduler.ts`, `finish.ts`, `doctor.ts`, `reword.ts` and `state-commands.ts` are hotspots, so tasks that share them run one after another (declared deps and overlapping touches).
- Artifact `build`/`after` commands run with install-step privileges (they may use the network, for example `bun install`). They are operator-declared commands, like gates, but reviewers should check that they never run inside an agent session.
- `bun pm pack` output may not be byte-reproducible. Re-syncs are keyed on the provider head, so a reproducibility gap causes at most one extra commit per provider move.
- The C2 root cause is not confirmed. The spec fixes the observable behaviour.
- E3 assumes the Prisma gate was operator-configured, because detection has no Prisma support in this checkout.
- Template changes (`tester`, `reviewer`, `implementer`, `architect`) reach this workspace only after `bun run build` plus `loomwright update` on the base branch.
