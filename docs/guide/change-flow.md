# The change flow

Loomwright runs a change from a request to a local merge. In Loomwright, spec approval is the only human gate; by default, commits stay local and nothing is pushed. You can opt in to pushing and opening pull requests with `forge.enabled` and `loomwright publish <id>`, as described in [forge](../forge.md).

## Steps

1. **Run.** Start the change with `loomwright run "<request>"`. The orchestrator names the change and picks the likely repos. Explorers map each repo, and the architect writes the spec to `openspec/changes/<id>/`. `run` stops before approval.
2. **Approve.** Read the spec. Edit it if it is not correct. Run `loomwright approve <id>`. Approval commits the spec and records its hash. Spec approval is the only human gate. After approval, Loomwright continues automatically through implementation, review, contracts and the full suite. Pass `--no-continue` to record the approval only.
3. **Implementation.** Loomwright starts the implementation after `approve`. Tasks run in parallel worktrees. Each task gets its affected-test gate. A task that fails three times pauses the change with a report.
4. **Review, contracts and full suite.** Loomwright runs the review after implementation. Each touched repo gets one reviewer and one tester pass. Findings and failures become fix tasks. Then Loomwright runs the contract gate and the contract review, and every touched repo runs its full suite. If a finding concerns the spec, the change pauses until you run `loomwright reword <id>` or `loomwright reapprove <id>`.
5. **Close.** At close, Loomwright mirrors the checkboxes, bumps the pointers, archives the spec and writes the report to `.factory/reports/<id>.md`. It makes local commits only unless you opt in with `forge.enabled` and run `loomwright publish <id>` (see [forge](../forge.md)).

If the review is clean, run `loomwright land <id>`. `loomwright land <id>` merges locally into the base branches and cleans up.

## Status and recovery

Run these commands while a change runs or after it stops. The [CLI reference](../cli.md) lists the flags for each command.

| Situation                                                        | Command                            | Purpose                                                       |
| ---------------------------------------------------------------- | ---------------------------------- | ------------------------------------------------------------- |
| See the phase, task DAG, worktrees, gates and usage.             | `loomwright status`                | Show the change state.                                        |
| See AI usage across changes and quick tasks.                     | `loomwright usage`                 | Show the usage ledger.                                        |
| Read the stored event stream.                                    | `loomwright events`                | Show the JSONL event stream.                                  |
| A task failed three times. Fix it in the task worktree first.    | `loomwright retry <id> --task <n>` | Retry the task.                                               |
| The change paused, was aborted or its process stopped.           | `loomwright resume <id>`           | Continue from the last consistent state.                      |
| A review finding concerns the spec.                              | `loomwright reword <id>`           | Let the architect apply the finding.                          |
| You edited the spec after approval.                              | `loomwright reapprove <id>`        | Accept the edit without reloading the tasks.                  |
| Stop the change safely.                                          | `loomwright abort <id>`            | Keep the branches and worktrees and release the lock.         |
| Run the gates by hand.                                           | `loomwright gate <id>`             | Run the gates for the change.                                 |
| Submodule merge requests merged upstream.                        | `loomwright repoint <id>`          | Replace the provisional pointers.                             |
| Push a finished change and open pull requests (`forge.enabled`). | `loomwright publish <id>`          | Push the branches and open the pull requests.                 |
| Pull request state changed.                                      | `loomwright forge sync <id>`       | Refresh the pull request state and repoint merged submodules. |
| Merge the change locally.                                        | `loomwright land <id>`             | Merge into the base branches and clean up.                    |
| Commit the report, approval and usage, or backfill past changes. | `loomwright artifacts sync <id>`   | Record the change artifacts.                                  |

## Exit codes

| Code | Name          | Meaning                                                                      |
| ---- | ------------- | ---------------------------------------------------------------------------- |
| 0    | Ok            | Success.                                                                     |
| 1    | Failure       | Unexpected internal failure or an unhandled tool error.                      |
| 2    | Usage         | Unknown command or flag, or a missing argument.                              |
| 3    | ConfigInvalid | `factory.config.jsonc` is missing, unparsable or fails validation.           |
| 4    | Precondition  | A precondition is not met: not initialised, dirty tree or missing tool.      |
| 5    | GateFailed    | A gate failed, is missing, timed out or was not check-only.                  |
| 6    | Paused        | `run`, `approve` or `resume` paused the change with a report, or aborted it. |
| 10   | Drift         | `detect --check` found differences.                                          |

See the [exit codes in the CLI reference](../cli.md#exit-codes).
