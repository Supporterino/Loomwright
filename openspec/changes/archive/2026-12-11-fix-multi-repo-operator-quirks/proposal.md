## Why

We drove a multi-repo workspace ("Twenty or One": an AI repo plus the `engine`, `server`, `client` and `deploy` submodules) through about 25 changes with Loomwright 1.4.0 and 1.5.0. Every item below needed a manual workaround at least once. Consumer tasks always blocked on provider artifacts. Retried tasks ran on stale bases. Validation issues and post-gate errors were invisible. A locked commit signer burned the whole retry budget. Operators had to hand-edit `.factory/` state to widen touches, answer questions, refresh gates or discard a change. This change fixes the factory bugs, adds CLI support for those hand edits, and documents the rest.

## What Changes

- **Cross-repo artifacts (A1–A3).** A new `crossRepoArtifacts` config section and a `contracts[].pin` option. Both are steps the orchestrator runs outside the agent sandbox. After a provider task merges, the orchestrator builds or copies the provider output and commits it onto each consumer's `change/<id>` branch before dependent tasks start. The step runs again whenever the provider branch moves, and it clears consumer gate results it made stale. Before the full suite, a drift check re-syncs and warns. When a contract has a `pin`, the contract-order rule only requires the dependency for consumer tasks that touch the pinned copy or its declared `reads` paths.
- **Task recovery (B1–B4, F4).** Before each attempt, a task worktree is rebased onto the current change-branch head, keeping uncommitted work, and the base commit is logged. New `retry --add-touch/--answer/--answer-file` flags; the next prompt shows what they added. `status <id> --task <n>` prints full detail. When a test task finds an implementation gap, it reports a finding that spawns a `fix-*` task instead of burning retries. Test-only review findings in one repo become one fix task, and a `scenario: <name>` comment counts as citing that scenario.
- **Operator CLI (B5, C3, F2).** The CLI flushes stdout and stderr before it exits, so piped output is no longer lost; this is the root cause of `events | grep` printing nothing. New `events --task <n>`, a new `discard <id>` command, `land` offering to commit pointer bumps that match the change-branch heads, and a new `run --request-file`.
- **Spec approval (C1–C3).** OpenSpec warnings whose message matches `openspec.nonBlockingWarnings` no longer block. The installed OpenSpec version is recorded in `factory.lock.json` and in the run, and `doctor` and `reapprove` report drift. The architect is told about the 500-character requirement limit. `resume` is safe straight after `reapprove` or `retry`. New `reapprove --resume` and `reapprove --allow-plan-change` flags.
- **Contract compatibility (C5).** A `direction: "input" | "output"` option for JSON Schema contracts. A breaking-change message names the direction and points to `direction` and `allowBreaking`.
- **Commit reliability and errors (D1–D3).** A `commits.sign: "inherit" | false` option. A commit timeout is detected and pauses the run with a reason that names the signing setup, without spending the retry budget. `doctor` makes a test signed commit. Every retry prints the actual error. If the opencode server is unreachable, the factory reconnects with backoff before it pauses.
- **Gate configuration (E1–E3, F1).** New `gates refresh <id>` command, and a warning on `resume` when the config's gates differ from the snapshot. A `repos` option on `gates.extra` entries. A `doctor` note when a Prisma drift gate would delete TypedSQL output. `doctor` no longer reports shell reserved words or builtins as missing tools.
- **Docs.** Which file wins before and after approval, operator answers, operator commits on change branches, cross-repo artifacts, `--request-file`, and an example `phases: ["full"]` e2e gate. ADR 0057.

## Capabilities

### New Capabilities

- `cross-repo-artifacts`: declared provider-to-consumer artifact and contract-pin steps run by the orchestrator, drift handling, and narrowed contract ordering.
- `task-recovery`: rebasing retried tasks, operator amendments to failed tasks, task detail, test-gap findings and batched test-only fixes.
- `operator-cli`: reliable CLI output, filtered events, discarding a change, pointer bumps on `land`, request files.
- `spec-approval`: non-blocking OpenSpec warnings, OpenSpec version drift, safe resume after re-approval, and plan changes on re-approval.
- `contract-compatibility`: direction-aware JSON Schema contract checks and clearer breaking-change messages.
- `commit-reliability`: commit signing control, commit timeout handling, visible retry errors and runtime reconnection.
- `gate-configuration`: refreshing gate snapshots, repo-scoped extra gates, the Prisma TypedSQL note and the doctor tool scan.

### Modified Capabilities

- `documentation`: operator workflow docs for the new commands and options.

## Impact

- **Repo:** `loomwright` only. Code changes in `packages/core/src/` (config, state, scheduler, pipeline, git, openspec, contracts, gates, doctor, runtime, lock, new `crossrepo/`), `packages/cli/src/` (bin, events, state commands, reword, land, run, the new `discard` and `gates` commands), `packages/protocol/src/events.ts`, `packages/tui/src/model/facts.ts`, and the `tester`, `reviewer`, `implementer` and `architect` agent templates.
- **Config (all optional, existing configs keep their behaviour):** `crossRepoArtifacts[]`, `contracts[].pin`, `contracts[].direction`, `gates.extra[].repos`, `commits.sign`, `openspec.nonBlockingWarnings`.
- **State:** new optional fields on the run and its tasks: `answers`, `base`, `gapRounds`, `artifacts` and `toolVersions`. `factory.lock.json` gains an optional `tools.openspec.installed` field (no lock version bump).
- **Events:** new `task.amended`, `task.rebased`, `artifact.synced`, `artifact.failed`, `artifact.drift` and `gates.refreshed` events. `task.started` gains an optional `base` and `task.retried` an optional `error`.
- **Contracts:** none configured in this workspace.
- **Packages:** a changeset for `@loomwright/cli` for each task. Private packages that change get changesets where the repo convention requires them.
