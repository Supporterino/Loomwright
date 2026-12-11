# Tasks — fix-multi-repo-operator-quirks

Every task runs `bun run format` and leaves `bun run check` green. Each task adds its own changeset for `@loomwright/cli` (listed in its touches). Each fixed item gets a fixture-workspace test that reproduces the original symptom, using the stubs in `test/fixtures/bin/` and `ScriptedRuntime`, with no network and no real model. Task 1.1 is the contract task (config keys, run state, events); every consumer task depends on it. Tasks that share a hotspot file are chained through `deps`.

## 1. loomwright

- [x] 1.1 Add the config keys, run-state fields and event types for the operator fixes
  - repo: loomwright
  - deps: none
  - touches: packages/core/src/config/schema.ts, packages/core/src/state/run.ts, packages/protocol/src/events.ts, packages/protocol/test/events.test.ts, packages/core/src/events/parity.ts, packages/core/src/events/terminal.ts, packages/tui/src/model/facts.ts, packages/core/test/operator-config-schema.test.ts, docs/events.md, .changeset/operator-quirks-contracts.md

- [x] 1.2 Flush CLI output before exit and add `events --task`
  - repo: loomwright
  - deps: none
  - touches: packages/cli/src/bin.ts, packages/cli/src/commands/events.ts, packages/cli/test/events-command.test.ts, packages/cli/test/cli-exit-flush.test.ts, .changeset/cli-output-flush.md

- [x] 1.3 Build the cross-repo artifact and contract-pin sync engine
  - repo: loomwright
  - deps: 1.1
  - touches: packages/core/src/crossrepo/**, packages/core/test/crossrepo-sync.test.ts, .changeset/cross-repo-artifacts.md

- [x] 1.4 Sync artifacts inside provider merges, pause on failure and clear stale consumer gates
  - repo: loomwright
  - deps: 1.3
  - touches: packages/core/src/pipeline/implement.ts, packages/core/src/pipeline/drive.ts, packages/cli/test/cross-repo-artifacts.test.ts, test/fixtures/cross-repo/**, .changeset/cross-repo-sync-wiring.md

- [x] 1.5 Re-sync and warn on artifact drift before the full suite
  - repo: loomwright
  - deps: 1.4
  - touches: packages/core/src/pipeline/finish.ts, packages/cli/test/cross-repo-drift.test.ts, .changeset/cross-repo-drift.md

- [x] 1.6 Narrow the contract-order rule to pinned consumer tasks
  - repo: loomwright
  - deps: 1.1
  - touches: packages/core/src/tasks/dag.ts, packages/core/test/tasks.test.ts, packages/core/test/contract-order-pin.test.ts, .changeset/contract-order-pin.md

- [x] 1.7 Rebase task worktrees onto the change-branch head at attempt start and log the base
  - repo: loomwright
  - deps: 1.1, 1.4
  - touches: packages/core/src/git/task-rebase.ts, packages/core/src/pipeline/implement.ts, packages/core/test/task-rebase.test.ts, packages/cli/test/retry-rebase.test.ts, .changeset/retry-rebase.md

- [x] 1.8 Add `retry --add-touch`, `--answer` and `--answer-file`, and refuse retry before approval
  - repo: loomwright
  - deps: 1.1
  - touches: packages/core/src/factory.ts, packages/core/src/scheduler/scheduler.ts, packages/core/src/pipeline/prompts.ts, packages/cli/src/commands/state-commands.ts, packages/cli/test/retry-amend.test.ts, .changeset/retry-amend.md

- [x] 1.9 Print full task detail with `status <id> --task <n>`
  - repo: loomwright
  - deps: 1.8
  - touches: packages/cli/src/commands/state-commands.ts, packages/cli/test/state-commands.test.ts, .changeset/status-task-detail.md

- [x] 1.10 Turn test-task implementation-gap findings into fix tasks
  - repo: loomwright
  - deps: 1.7, 1.8
  - touches: packages/core/src/pipeline/implement.ts, packages/core/src/scheduler/scheduler.ts, templates/agents/tester.md, packages/cli/test/test-gap-findings.test.ts, .changeset/test-gap-findings.md

- [x] 1.11 Batch test-only review findings per repo and accept scenario tags in prompts
  - repo: loomwright
  - deps: 1.5, 1.10
  - touches: packages/core/src/pipeline/finish.ts, templates/agents/reviewer.md, templates/agents/tester.md, templates/agents/implementer.md, packages/cli/test/review-test-batching.test.ts, .changeset/review-test-batching.md

- [x] 1.12 Make named OpenSpec warnings non-blocking, list issues and tell the architect the length limit
  - repo: loomwright
  - deps: 1.1
  - touches: packages/core/src/openspec/cli.ts, packages/core/src/pipeline/approve.ts, packages/core/src/pipeline/reword.ts, templates/agents/architect.md, packages/cli/test/openspec-warnings.test.ts, .changeset/openspec-nonblocking-warnings.md

- [x] 1.13 Record the installed OpenSpec version in the lock and run, and report drift
  - repo: loomwright
  - deps: 1.12
  - touches: packages/core/src/lock/lock.ts, packages/core/src/workspace/sync.ts, packages/core/src/doctor/doctor.ts, packages/core/src/pipeline/approve.ts, packages/core/src/pipeline/reword.ts, packages/core/test/lock.test.ts, packages/cli/test/openspec-version-drift.test.ts, .changeset/openspec-version-drift.md

- [x] 1.14 Make `resume` safe right after `reapprove` or `retry` and add `reapprove --resume`
  - repo: loomwright
  - deps: 1.8, 1.13
  - touches: packages/cli/src/commands/reword.ts, packages/core/src/pipeline/reword.ts, packages/cli/src/commands/pipeline-commands.ts, packages/core/src/state/active.ts, packages/core/src/factory.ts, packages/cli/test/resume-after-reapprove.test.ts, .changeset/reapprove-resume.md

- [x] 1.15 Add `reapprove --allow-plan-change` that re-plans unmerged tasks
  - repo: loomwright
  - deps: 1.14
  - touches: packages/core/src/pipeline/reword.ts, packages/core/src/pipeline/replan.ts, packages/cli/src/commands/reword.ts, packages/cli/test/reapprove-plan-change.test.ts, .changeset/reapprove-plan-change.md

- [x] 1.16 Add the `discard` command with an archive copy
  - repo: loomwright
  - deps: none
  - touches: packages/core/src/pipeline/discard.ts, packages/cli/src/commands/discard.ts, packages/cli/src/main.ts, packages/cli/src/completion/registry.ts, packages/cli/test/discard.test.ts, .changeset/discard-command.md

- [x] 1.17 Add direction-aware JSON Schema contract checks and clearer breaking messages
  - repo: loomwright
  - deps: 1.1
  - touches: packages/core/src/contracts/gate.ts, packages/core/src/contracts/schema-diff.ts, packages/core/src/pipeline/contracts.ts, packages/cli/test/contract-gate.test.ts, .changeset/contract-direction.md

- [x] 1.18 Add `commits.sign` and pause on commit timeouts without spending the budget
  - repo: loomwright
  - deps: 1.4, 1.10
  - touches: packages/core/src/git/signing.ts, packages/core/src/exec.ts, packages/core/src/git/commit.ts, packages/core/src/git/merge-queue.ts, packages/core/src/errors.ts, packages/core/src/scheduler/scheduler.ts, packages/core/src/pipeline/drive.ts, packages/core/src/pipeline/context.ts, packages/core/src/pipeline/land.ts, packages/core/test/commit-signing.test.ts, packages/cli/test/commit-signing-pause.test.ts, test/fixtures/bin/gpg-hang, test/fixtures/bin/gpg-sign, .changeset/commit-signing.md

- [x] 1.19 Add a doctor check that makes a test signed commit
  - repo: loomwright
  - deps: 1.13, 1.18
  - touches: packages/core/src/doctor/doctor.ts, packages/core/src/doctor/signing.ts, packages/cli/test/doctor-signing.test.ts, .changeset/doctor-commit-signing.md

- [x] 1.20 Carry and print the actual error on every task retry
  - repo: loomwright
  - deps: 1.18
  - touches: packages/core/src/scheduler/scheduler.ts, packages/core/src/pipeline/implement.ts, packages/core/src/pipeline/progress.ts, packages/core/src/events/terminal.ts, packages/cli/test/pipeline-retries.test.ts, .changeset/retry-error-visible.md

- [x] 1.21 Reconnect to an unreachable opencode server with backoff before pausing
  - repo: loomwright
  - deps: none
  - touches: packages/core/src/runtime/opencode.ts, packages/core/test/opencode-reconnect.test.ts, .changeset/opencode-reconnect.md

- [x] 1.22 Add `gates refresh <id>` and warn about gate drift on resume
  - repo: loomwright
  - deps: 1.1, 1.14, 1.16
  - touches: packages/core/src/update/snapshot.ts, packages/cli/src/commands/gates.ts, packages/cli/src/main.ts, packages/cli/src/completion/registry.ts, packages/cli/src/commands/pipeline-commands.ts, packages/cli/test/gates-refresh.test.ts, .changeset/gates-refresh.md

- [x] 1.23 Scope extra gates to repos
  - repo: loomwright
  - deps: 1.1
  - touches: packages/core/src/gates/resolve.ts, packages/core/test/gates-resolve.test.ts, .changeset/extra-gate-repos.md

- [x] 1.24 Warn in doctor when a Prisma drift gate would delete TypedSQL output
  - repo: loomwright
  - deps: 1.19
  - touches: packages/core/src/doctor/prisma.ts, packages/core/src/doctor/doctor.ts, packages/cli/test/doctor-prisma.test.ts, .changeset/doctor-prisma-typedsql.md

- [x] 1.25 Skip shell reserved words and builtins in the doctor tool scan
  - repo: loomwright
  - deps: 1.24
  - touches: packages/core/src/doctor/doctor.ts, packages/cli/test/doctor.test.ts, .changeset/doctor-shell-words.md

- [x] 1.26 Offer to commit pointer bumps that match the change-branch heads on `land`
  - repo: loomwright
  - deps: 1.18
  - touches: packages/core/src/pipeline/land.ts, packages/cli/src/commands/land.ts, packages/cli/test/land.test.ts, .changeset/land-pointer-bumps.md

- [x] 1.27 Add `run --request-file`
  - repo: loomwright
  - deps: 1.22
  - touches: packages/cli/src/commands/pipeline-commands.ts, packages/cli/test/run-request-file.test.ts, .changeset/run-request-file.md

- [x] 1.28 Document the operator workflow and record ADR 0057
  - repo: loomwright
  - deps: 1.2, 1.5, 1.6, 1.9, 1.11, 1.15, 1.17, 1.19, 1.20, 1.21, 1.23, 1.25, 1.26, 1.27
  - touches: docs/cli.md, ARCHITECTURE.md, docs/decisions/0057-multi-repo-operator-fixes.md, docs/decisions/README.md, test/docs.test.ts, .changeset/operator-docs.md
