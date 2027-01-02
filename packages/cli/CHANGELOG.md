# Changelog

All notable changes per release. `loomwright update` applies them to an installed workspace (see [docs/cli.md](docs/cli.md#update)).

## 1.11.0

### Minor Changes

- e0c516e: Add opt-in forge integration: `publish`, `forge sync`, `land --local`, forge events, TUI PR state and a `ForgeProvider` seam.
- f6d7a24: Review and test-gap findings carry optional `touches`; fix tasks scope to the finding's `file` plus its `touches` via `findingTouches`.

### Patch Changes

- bb7efdd: Fix shell-approval mismatch when another opencode plugin rewrites a shell command: re-validate the final command at spawn, return a failing tool result instead of throwing from the shell hook, and document coexistence with external plugins. Run `loomwright update` to install the regenerated plugin bundle.

## 1.10.0

### Minor Changes

- f1f6956: Add Linux bubblewrap and opt-in Docker/Podman containers as sandbox backends, `security.network` modes (`"allow"`, `"install-only"`, `"deny"`) and `security.container.image`. Linux agent shells and gates now run under `bwrap`; `doctor` reports the active backend and runs a self-test.
- facb999: Add a buildable `loomwright/toolchains:latest` toolchains image with `bun run image:build` and `bun run image:check`, and document building it. The container backend still never builds or pulls the image.
- 7c31c04: Review-round and test-gap fix tasks take their `touches` from the finding's file
  (`findingTouches`) with a `["**"]` fallback, so different-file fixes run concurrently while
  same-file fixes still wait; amend ADR-0019 and add ADR-0068.
- 7790cdc: Enforceable token and cost budgets: `tokens.mode` (`"report"`, `"warn"`, `"enforce"`), `tokens.budgets` (`change`, `task`, `quick` caps and `tokens.budgets.warnAt` default `0.8`), `tokens.prices`, `--max-cost <usd>` on `run`/`quick`, `--raise-budget <tokens|cost>` on `resume`, additive `budget.warning`/`budget.exceeded`/`budget.raised` events, status/usage/TUI visibility and exit code 6 budget pauses.

### Patch Changes

- 7914402: Consolidate the shared sandbox PATH and host environment helpers, make `doctor` sandbox fix guidance Windows-aware and update the configuration guide.

## 1.9.0

### Minor Changes

- 94abca3: Add opt-in opencode Code Mode behind `codeMode.enabled` (default `false`) for safe built-in roles and `web: true` custom agents.
- 1cdcc29: Render and complete the full `factory.config.jsonc` on `init` and `update`, adding missing keys, blocks and comments while keeping existing values and comments.

### Patch Changes

- 6f6437e: Internal agent runtime port and opencode adapter refactor with no feature change.
- 8e5e5d4: Agent prompts and rendered workspace rules now require updating matching documentation when a change affects user-visible behaviour: the architect includes docs files in task touches, the implementer updates them or blocks when they lie outside `touches`, and the reviewer reports stale docs.

## 1.8.0

### Minor Changes

- dc7ceb5: Surface clarify waits: a waiting heartbeat with the question repeated and wait time excluded from
  agent duration, pending questions recorded in run state and emitted as `question.raised`,
  `status`/TUI visibility with inbox answers unblocking a live wait, the optional
  `workflow.clarifyTimeoutMinutes` (default 0 = disabled), Ctrl-C resume guidance and stale pending
  normalization on resume.

### Patch Changes

- 7f0d218: Scope the Go profile's full-mode format gate to repository package files from
  `go list ./...` before running `gofmt -l`, ignoring unformatted third-party
  modules under `.factory/cache/go/mod`, `testdata` and dot directories, while
  keeping the task-mode scoped `gofmt -l {files}` command unchanged; `go list`
  failures fail the gate.
- 9d8065e: Cap task, quick and review-fix commit subjects, strip duplicated prefixes and
  area scopes, keep the full title or finding in the commit body, and add the
  optional `commits.subjectMaxLength` setting (default 72).

## 1.7.0

### Minor Changes

- 0347b8c: Add `loomwright bench run`, `bench compare` and `bench list`: a golden-task eval harness that runs ten fixed
  changes in throwaway workspaces, records schema-versioned results with a cost estimate and cap, and flags
  regressions between two runs. `bench ponytail` now runs on the same runner and its output is unchanged.

### Patch Changes

- 4c7015d: Run bench acceptance scripts without provider keys or forge tokens in their environment.
- 8949337: Fix `bench` accept scripts leaking child processes after a timeout: the script now runs in its own process group and the whole group is killed.
- e21307c: Sandbox bench acceptance scripts like the gates and refuse payload targets behind symlinks out of the workspace.
- cc6750a: Fix `bench compare` reporting false regressions when the two runs cover different tasks: the aggregate rows now cover the shared tasks only.
- 64de533: Fix `bench run --max-cost` letting an unpriced model through: every pinned model (all roles, including `contractReviewer`, and per-repo overrides) must now have a price, else the run exits 4.
- 94578f7: Fix the bench runner aborting a run at once when no timeout is set.
- c4b42c7: `bench run` now stops on Ctrl-C/SIGTERM instead of starting the next paid run; the result stays `complete: false` with `stoppedReason: "interrupted"`.
- 5a7de07: `bench run` now stops (`stoppedReason: "interrupted"`) when a timed-out run is still active after the abort, and its temp workspace is removed only after that run has ended.
- a8dd5de: Fix piped CLI output being cut off on macOS when the reader is slower than the CLI (for example `loomwright events <id> | less`): the CLI now waits for every stream to drain before it exits.

## 1.6.1

### Patch Changes

- cc2291f: The old names are deprecated and will be removed in 2.0.0. See `docs/deprecations.md`.
  - Running the `ai-factory` alias prints one warning line on stderr (stdout and exit code unchanged). Set `LOOMWRIGHT_NO_DEPRECATION_WARNINGS=1` to hide it.
  - New environment variables: `LOOMWRIGHT_AGENT`, `LOOMWRIGHT_GRAPH`, `LOOMWRIGHT_WORKSPACE`, `LOOMWRIGHT_E2E`, `LOOMWRIGHT_STRESS`, `LOOMWRIGHT_<TOOL>_BIN`, `LOOMWRIGHT_COMMIT_TIMEOUT_MS` and `LOOMWRIGHT_DOCTOR_SIGN_TIMEOUT_MS`. The `AI_FACTORY_*` names keep working; the new name wins when both are set.
  - `loomwright init`/`update` migrate the pre-push hook (`# loomwright-hook v1`, `pre-push.loomwright-chained`), the `AGENTS.md`/`.gitignore` managed blocks (`loomwright:start/end`), `questions.md` markers and shell completion blocks in place.

## 1.6.0

### Minor Changes

- 1c8cf62: Add `commits.sign` (`inherit` | `false`) to make factory commits unsigned, and pause the run (without spending retry budget) when a commit times out on a locked signer.
- f1ae87d: JSON Schema contracts honour `direction: "output"`, and breaking-change messages name the direction and point at `direction` and `allowBreaking`.
- 3c5315c: The contract-order rule honours a contract's `pin`: for a pinned consumer repo only tasks that touch the pin's `to` or `reads` must depend on the provider's contract-changing tasks. Unpinned consumers keep the strict rule.
- 3ed6bbc: Add the cross-repo artifact and contract-pin sync engine.
- bf410c8: Before the full suite the factory re-runs every cross-repo artifact and contract pin against the current provider heads. A consumer whose vendored files drifted gets a re-sync commit, an `artifact.drift` event and a `⚠ artifact <name> drifted in <repo>` warning, and its full suite runs on the synced content. A failing step pauses the run without spending a fix round.
- bf96342: Cross-repo artifacts and contract pins now sync inside the provider's merge. A failing build pauses the run (exit 6) naming the artifact and the exit code, without spending retry budget; `resume` retries the step before a dependent consumer task starts. A re-sync that commits to a consumer clears the gate results of its unmerged tasks.
- a8e81d0: Add `loomwright discard <change-id>`: removes an unapproved change, its branches, worktrees and run state after archiving them under `.factory/discarded/`. An approved change needs `--force`.
- ce2ea6d: `loomwright doctor` now makes a signed test commit in a temporary repository when `commit.gpgsign` is enabled and `commits.sign` is `inherit`, and reports a failing `commit signing` check (with a fix) when the signer hangs or fails.
- 793f3e8: `gates.extra[].repos` scopes an extra gate to the listed repos, in task and full mode.
- b2362b7: Add `gates refresh <id>` to rewrite a change's gate snapshot from the current config, and warn on `resume` when the config's gates differ from the snapshot.
- 224a05c: `land` offers to commit submodule pointer bumps that match the `change/<id>` heads (`--yes` commits without asking; without a TTY or `--yes` it refuses).
- 20a6cbb: `openspec.nonBlockingWarnings` lets named OpenSpec validation warnings pass `approve`, `reapprove`, `reword` and the design check; they print as `⚠ openspec warning (non-blocking)`. The architect is told to keep requirements under 500 characters.
- ad2bfdb: Record the installed OpenSpec version in `factory.lock.json` (`tools.openspec.installed`) and in the run at approval, and warn about drift in `doctor` and `reapprove`. The lock format is now version 2: a CLI older than this release cannot read it (the strict v1 schema rejects the new key), so upgrade every checkout together. Version 1 locks still read and become version 2 on `update`.
- 02b8377: Add the config keys, run-state fields and events for the multi-repo operator fixes.
- 7329a27: Add `reapprove --allow-plan-change`: re-plan the unmerged tasks from an edited `tasks.md`, keep merged tasks (which must stay with the same repo) and branch repos the plan adds.
- 4b9c014: `loomwright reapprove <id> --resume` re-approves the spec and continues the change in the same command. A runtime whose `close()` throws no longer leaves the exited command holding the driver lock, so `resume` right after `reapprove` or `retry` is never refused.
- 5a72832: `loomwright retry` accepts repeatable `--add-touch <glob>` and one of `--answer <text>` or `--answer-file <path>`, records a `task.amended` event and shows both to the next attempt. `retry` now refuses (exit 4) before `approve`, where `tasks.md` is still the task plan.
- 6888a59: Each implementation attempt in a kept task worktree now starts on the current head of the change branch: the factory rebases the task branch onto it (uncommitted work travels along) and records the base in `task.started`, the task's `base` and its history. Work that conflicts is saved to `.factory/runs/<id>/stale/<task>-<attempt>.patch` and the worktree is reset (`task.rebased`).
- c795131: Batch review findings that all name test files into one fix task per repo, and tell the tester, reviewer and implementer that a `scenario: <name>` comment or tag in a test cites that scenario.
- 7fd18a3: Add `run --request-file <path>` to read the request from a file, e.g. one with backticks or quotes.
- 46126a0: `loomwright status <id> --task <n>` prints one task's full detail: the whole `lastError`, handoff risks and open questions, touches, deps, worktree, branch, base commit, operator answers and the last five history entries.
- cb3aac1: A test task that reports a must or should finding about a non-test file now gets one `fix-<repo>-gap-<k>` fix task per finding and waits for them without spending its retry budget; after two rounds it is blocked.

### Patch Changes

- 1be5508: Artifact failures without a failing command (wrong branch, rebase conflict, empty output glob) now pause with the real cause instead of an empty command.
- 9c9bac1: Flush stdout/stderr before exit so piped output is complete; add `events --task`.
- fd77bd3: A commit-signing timeout before a task's gates no longer marks the gates passed, so a resumed task runs its agent instead of merging unverified.
- 7d106ea: A commit-signing timeout in a task worktree names the repo, not the task id.
- bde68b8: Cross-repo artifact syncs now fast-forward the consumer's change branch through the same per-repo merge queue as task merges (rebasing over merges that landed meanwhile), and syncs of one step run one at a time, so parallel tasks no longer fail at random or delete each other's sync worktree.
- 162e33b: `doctor` warns when an extra gate or generated contract runs `prisma generate` without `--sql` in a repo whose schema enables `typedSql` and whose outputs cover the generated `sql/` directory.
- dabbbe2: The doctor tool scan skips shell reserved words and special builtins such as `continue`, `case`, `eval` and `.`.
- e5694d1: Make the doctor signing check use the workspace `user.name` and `user.email`, so gpg finds the key it would use for real commits.
- 95c827c: A hanging signer during `land` is reported as a commit-signing timeout, not a merge conflict.
- 0d3cb69: A failed artifact sync at merge time now pauses the run at once with its reason, instead of re-running the failing build before each consumer task.
- 8c2535d: Reconnect to an unreachable opencode server with exponential backoff (1, 2, 4, 8 and 16 seconds)
  before raising the transient error that pauses the run. A turn is never sent twice: a POST is only
  retried when the connection was refused. An abort ends the wait at once.
- 737007f: Concurrent turns share one opencode server start instead of each spawning a server.
- 9a8dc36: Document the multi-repo operator workflow (ADR 0057).
- e6d3e3a: `reapprove --allow-plan-change` now re-plans the run before re-stamping the approval, so an interrupted run can be retried instead of losing the plan change.
- bd2d25b: `reapprove --allow-plan-change` deletes the context packs of replaced and removed tasks so they are regenerated from the new plan.
- cec9f89: `reapprove --allow-plan-change` saves the work of replaced and removed tasks as `.factory/runs/<id>/stale/<task>-replanned.patch` before dropping their worktrees and branches.
- 4c45b54: Re-plan drops removed task ids from kept follow-up tasks' deps, so they no longer wait forever.
- 095c4fa: Every `task.retried` event now carries the failure message in `error` (500 characters at most), and the console retry line shows it, with a `loomwright status <id> --task <n>` hint when it was cut.
- 51e9fcf: Serial mode replays a task commit that timed out on its signer before marking the task merged.
- 10cf546: The merge-time artifact sync and the drift check share one event-reporting helper.
- 2c0a0f9: A locked signer (or any git error) during the artifact sync after a merge now pauses the run instead of failing the merged task and cancelling its consumers.
- 9c3627b: Run the merge-time artifact and pin sync after the provider's merge has left its repo's merge queue, so two repos that feed each other no longer wait on each other forever.
- 4adedfd: A failed artifact sync now clears the gate and full-suite results of consumers that already moved.
- 4aea733: Artifact syncs read the run after waiting in the step queue, so a sync that finished meanwhile is skipped instead of rebuilt.
- b09034d: Serialise retry-start rebases per repo so parallel tasks never restore or drop each other's stashed work.
- 69a4e14: Test-task findings on `openspec/` spec paths no longer become `fix-<repo>-gap-<k>` code tasks the implementer cannot edit.

## 1.5.1

### Patch Changes

- dafe235: Reject a task whose `touches` names a path only the factory or a human may edit (`AGENTS.md`, `.opencode/**`, `factory.config.jsonc`, …) before approval, instead of pausing the change when the implementer is blocked.

## 1.5.0

### Minor Changes

- 31c08c3: Add an opt-in rewords mode: `run --rewords` / `resume --rewords`, a per-run
  `rewords` flag, queued rewords applied by the driver at the next phase boundary,
  and the TUI `M` toggle.

### Patch Changes

- ce36c01: Feed OpenSpec validation issues back to the reword architect: the same session gets each
  remaining `checkDesign` issue as a follow-up prompt (up to `gates.maxRetries` rounds), with
  extra guidance when a `MODIFIED` requirement drops a scenario the current spec still has.
  Nothing is committed, re-stamped or rolled back between rounds; an exhausted loop restores
  the change folder and keeps the findings. No new flag, config key or exit code.

## 1.4.0

### Minor Changes

- 0df0f3c: OpenSpec 1.x and 2.x are both supported now: the accepted range is `>= 1.10.0, < 3.0.0` with
  2.2.0 as the tested and recommended version, 2.1+ `init` runs with `--scope project` so it cannot
  install globally, and the generated skills are read from both `.opencode` and `.agents`. The
  `.agents` tree is managed by install and update, and `.agents/skills` is protected from agent
  edits in the path rules, the rendered rules and the worktree sandbox.

  `loomwright diff <change-id>` shows the patch `land` would merge, per touched repo and submodule,
  read against the same merge base. It is read-only, works in any phase, and takes `--stat`,
  `--repo <name>` and `--json`; a done run now prints the diff hint before the land hint. The
  terminal UI opens the same view with `d` on a done run as a full-height read-only pane, and a
  focused task's activity scope is now its own lines only — the repo scope still shows reviewer,
  explorer, install and full-suite work.

### Patch Changes

- cefa562: The full-suite phase now installs the repo's dependencies in the checkout it is about to gate,
  once per repo on every pass, through the same installer and shared caches the task worktrees
  use. A task that merged a `package.json` or lockfile change no longer leaves the checkout with
  stale `node_modules`, so the suite no longer fails on code that is fine and no longer burns its
  two fix rounds on it. An install failure is treated as infrastructure: that repo's gates do not
  run, no suite-fix task and no suite round are spent, and the change pauses with the repo and the
  installer detail in the reason.

  A pause in the full-suite phase now writes `.factory/reports/<id>-paused.md` and names it in the
  stop detail. The report adds a `## Full suite: <repo>` section with the captured failing output
  of every repo whose last result failed, and it no longer offers `loomwright retry <id> --task`
  when no task failed.

  `loomwright gate` is unchanged: it never installs dependencies.
- 4124b53: Answers recorded in the TUI now persist even when no driver owns the run: the answer is applied
  under the run lock, one `question.answered` event is emitted, `.factory/clarifications/<id>.md`
  and the change's `questions.md` are refreshed, and a re-delivered answer is a no-op. A live
  driver keeps consuming the inbox and now refreshes `questions.md` as well.

## 1.3.1

### Patch Changes

- 0c92de1: Ignore a child's stdin write failure in `exec` so `loomwright doctor` prints its report (with a
  credential `import` warning) instead of aborting with an `EPIPE` stack trace.

## 1.3.0

### Minor Changes

- b711355: The shell guard treats `npx` and `pnpx` as package runners: it skips their own flags and inspects the wrapped command with the same wrapped-command, publish and global-install checks `bunx` gets, including `-c`/`--call` text.
- 93c287b: The shell guard resolves package-runner option arity per runner and inspects an option with unknown arity both as a bare flag and as value-taking. `npm exec -p` is the boolean `--parseable`, while npm's value-taking configs and aliases (`--expires`, `--min-release-age`, `--password`, `--name`, `--allow-git`, `--scopes`, `--orgs`, `--packages`, `--token-description`, `--enjoy-by`, `--reg`) can no longer hide `npm publish` or a global install behind their value.
- b41f277: Gates and sandboxed shells mark the commands they wrap with `AI_FACTORY_SANDBOX=wrapped`, so a
  gate that already runs inside a Seatbelt profile is not wrapped again.
- 5bcc334: The terminal UI folds every run event into the activity tail and can land a done run with `l`.
- af740e1: The terminal UI scrolls its lists and log, scopes a task's activity to its repo, surfaces spec
  findings and rewords from the run view; this ships in 1.3.0.

### Patch Changes

- 3d1ca3c: `-h`/`--help` is help only before the command or as its first token after it; later occurrences reach the command as flag values or positional text.
- ce5ee38: `loomwright doctor` no longer warns about a gate script that a `gates.overrides` entry replaces.
- edca7eb: The shell guard routes `npm exec` and its `x` alias through the same wrapped-command and `-c`/`--call` checks as `npx`, so `npm exec -- git push` and `npm x -c 'git push'` are no longer allowed unchecked.
- 01fd664: The shell-policy tests now name every security-critical `npx` value-taking flag (`--shell`, `--prefix`, `--userconfig`, `--registry`, `--cache`, `--node-options`, `--package`), so dropping or misspelling one in the table fails a test instead of reopening the publish/global-install bypass.
- ebf959e: The shell guard dispatches package-manager handling on the version-stripped name, so `npx npm@latest run deploy` and `npx bun@1 run deploy` inspect the named script body instead of being allowed unchecked.
- 72ff30b: The shell guard strips a version tag from a package-manager name before its publish and global-install checks, so `npx npm@latest publish` and `npx npm@10 install -g left-pad` are no longer allowed unchecked.
- 60ad674: The plugin bundle build pins its root to the repository root and normalises module labels, so
  `bun run build:plugin` produces the committed bundle from any working directory.
- 7198943: Every binding-less `catch` in shipped code now states why its failure is ignored, and `doctor`
  warns when a repo's `package.json` cannot be parsed instead of silently treating a configured gate
  script as absent.
- af4e1cc: The shell guard passes a subshell's piped input and input redirects to the shell it runs, so `printf 'git push' | (bash)` and `(bash) < script.sh` are no longer allowed unchecked.
- 5461d27: A run started with `n` from an open run view is found by the next poll, so its view opens instead of leaving the intake dialog stranded.
- 3cda850: The terminal UI polls only the open run's status and its controls and status wiring live behind testable modules.
- 34cd76b: The `status --watch` suite waits for observed frames instead of an 80 ms window, so it is green
  under `--parallel`.

## 1.2.0

### Minor Changes

- 06f4b4a: Add `loomwright tui`: watch runs, start changes, answer questions and approve from the terminal.

## 1.1.0

### Minor Changes

- 4d9d481: Every run now writes an append-only event stream to `.factory/events/<id>.jsonl`, a JSONL file
  with a versioned envelope and one event type per milestone (run, phase, task, gate, review,
  usage). The schemas live in the new `@loomwright/protocol` package and the stream is redacted
  the same way state files are.

  Two commands read it: `loomwright events <id> [--follow] [--from <n>] [--json]` prints the
  stored stream unchanged, and `loomwright status <id> --watch` now reprints its view when an
  event arrives instead of only every two seconds, while `--interval` stays the heartbeat and the
  fallback poll period. The decision is documented in ADR-0046 and `docs/events.md`.

## 1.0.2

### Patch Changes

- a9d57b0: opencode: accept every 2.x minor below 3.0.0 and let features declare their own floor
  (`mcp.roles` needs 2.2.0); the lock records the effective floor and init, update and doctor
  report it.

## 1.0.1

### Patch Changes

- 31c32b1: The shell guard resolves `bun` builtin subcommands before package scripts, so `bun test`,
  `bun run test`, `bun run check` and `bun run build` no longer expand a same-named script into
  itself. Cyclic script expansion stops with one reason naming the script, and JS/TS script
  files are inspected as code, so prose inside a string no longer blocks a recording while a
  literal reaching an execution primitive still does. `bunx` is treated as the `bun x` alias, so
  the command it wraps gets the same publish, global-install and shell checks.
- e56d031: Move the engine and the command layer into Bun workspace packages. The published tarball,
  the CLI entry, both binaries and the workspace file formats are unchanged. A command that
  hits its deadline now settles `exec` itself, instead of waiting for a child exit notification
  that a wedged `bun test` worker can lose.

## 1.0.0

### Major Changes

- d537614: The package and binary are renamed to `@loomwright/cli` and `loomwright`. `ai-factory` keeps working as a deprecated alias, so existing scripts and installs continue to run.

  The on-disk names (`factory.config.jsonc`, `factory.lock.json`, `.factory/`) and the `AI_FACTORY_*` environment variables are unchanged.

### Patch Changes

- b7a5208: Commands spawn fewer git processes. Managed files record their merge base as a git blob written
  in-process (one `rev-parse` per sync instead of one `git hash-object` per file), the check-only
  gate guard takes one `status --porcelain=v2 --branch` snapshot instead of a `status` plus a
  `rev-parse HEAD` on both sides of every gate, and workspace discovery asks `rev-parse` once per
  level. `bun run test` now runs test files in parallel (`bun run test:serial` keeps the old single
  process; `bun run test:fast` skips the integration-heavy files), and the fixtures build their
  workspaces once per process instead of once per test.

## 0.12.0

### Minor Changes

- 416017a: Reviewers and contract reviewers are now told to set `file` to the change's spec path when the correct fix is a wording change, instead of the code file where the mismatch shows. If a `review-fix` task still blocks with a reason naming `openspec`, the factory moves its finding into `specFindings`, drops the impossible task and pauses with the `reword`/`reapprove` reason instead of failing the change. Findings are kept on the fix task so the fallback moves the exact finding, not just the blocked task's free-text reason.

## 0.11.1

### Patch Changes

- Keep generated lockfiles in scope. Implementers and testers may keep `Cargo.lock` and other package-manager lockfiles even when a task's `touches` omits them, and a gate that only refreshes a stale lockfile now passes instead of failing as "not check-only"; task worktrees keep the regenerated file, while full-suite gates still require a clean checkout. The Rust and Tauri standards and the architect prompt now say that a task changing a dependency manifest lists its lockfile in `touches`.

## 0.11.0

### Minor Changes

- 6217ff9: Add `workflow.reviewRounds` (1–10, default 1). Above 1, every touched repo is re-reviewed after a fix round until a pass finds no `must`/`should` code findings or the cap is reached; the last fix round still runs and remaining findings stay in the report. The tester still runs once per repo. Fix task ids are now round-scoped so later passes cannot collide with earlier ones.
- 6217ff9: Spec findings no longer dead-end at the implementer. Review findings that point at `openspec/changes/<id>/` are recorded and pause the change; `ai-factory reword <id>` lets the architect apply them (wording and clarity only, task DAG unchanged) and `ai-factory reapprove <id>` accepts a hand edit. Both commit `docs(spec): reword <id>` and re-stamp the approval hash without reloading task progress, and a failed attempt restores the spec.

## 0.10.2

### Patch Changes

- c761329: Show each completion candidate with its description in zsh, in Homebrew's `value  -- description` style, instead of replacing the candidate with its description.

## 0.10.1

### Patch Changes

- 90e9c5c: Fix zsh and bash completion passing the whole command line as a single word, which broke flag and file completion after a command name. Pressing Tab on an empty word after a command now also offers its flags (but not after `--`).

## 0.10.0

### Minor Changes

- 909ed35: Add `ai-factory adopt` for OpenSpec workspaces that already have pending changes when the factory is installed. It registers changes in `.factory/runs/`, validates them, and leaves all git state and model calls alone. `approve` creates the change branch lazily; `--normalize` lets the architect add the factory's per-task `repo`/`deps`/`touches` metadata without changing intent; `--preserve-progress` keeps already checked tasks merged for partially implemented changes. `init` and `doctor` point at pending changes that are not adopted yet.

## 0.9.0

### Minor Changes

- 607f4f9: Use the credentials stored by `opencode auth login` in the factory's private opencode server. At startup the runtime exports the user's stored credentials, keeps only the configured providers and imports them into the private database; rotated API keys, `auth logout` and `auth switch` propagate on the next run. `doctor` imports the same credentials into its model check and reports how many it found. The private `.factory/opencode` database is now treated as a secret file, and `OPENCODE_DB` is scrubbed from agent shells.

## 0.8.0

### Minor Changes

- 7b6bdef: **Breaking:** `ai-factory run --interactive` was removed. Use `ai-factory refine "<request>"` and `ai-factory run --request <file>` for a pre-run interview.

  `run` now asks the questions the intake orchestrator and architect raise in their handoffs when stdin is a terminal, sends the answers back to the same session, and records the Q&A in `openspec/changes/<id>/questions.md` and `.factory/clarifications/<id>.md`. `workflow.clarifyRounds` (default 2) caps the rounds per phase; questions beyond the cap are recorded unanswered. `--no-interactive`, or no TTY, records the questions without asking and continues.

## 0.7.0

### Minor Changes

- 23422bb: Add opt-in committed change records. `"artifacts": { "mode": "git" }` snapshots a finished change's final report, approval and usage ledger into `factory-records/`, so a clone or another machine keeps them. `close`, `land` and `quick` record automatically; `ai-factory artifacts sync <id>|--all` backfills and retries. `usage` and `doctor` read both the local ledger and the committed snapshot. Config schema v4 adds the block with `"mode": "local"`, which keeps today's behaviour.
- 23d5d6b: Print `next: ai-factory land <id>` when `approve` or `resume` finishes a change; `land` hints at `artifacts sync <id>` when the records stay local.

## 0.6.0

### Minor Changes

- 824ef91: Add `ai-factory land <change-id>`: merge a finished change into its local base branches, update submodule pointers, delete change and task branches, and remove worktrees, drafts, context, approvals and run state while keeping reports, usage and logs.

## 0.5.0

### Minor Changes

- 94f34f1: Add bash, zsh and fish shell completion for commands, optional flags and workspace values, and add `ai-factory usage` for repo-wide AI token and cost reporting across changes and quick tasks.

## 0.4.2

### Patch Changes

- e336261: Fix the factory-side issues found in the Clarion run:
  - add a `websearch` config (default `{ "provider": "random" }`) and render it into opencode, so a headless run no longer waits a minute on the interactive web search provider prompt and then reports `Web search cancelled`
  - let implementers edit the repository's test files even when a task's `touches` omits them, and tell the architect to include test files in `touches`
  - add `runtime.turnTimeoutMinutes` (default 60, up from 30) and pass it to the opencode runtime
  - allow read-only Homebrew queries such as `brew --prefix` and recursive searches over OS-managed trees (`/Applications`, `/System`, `/Library`, `/usr`, `/opt`)

## 0.4.1

### Patch Changes

- eabad62: Detect Swift projects that are not SwiftPM packages. `Package.swift`, XcodeGen's `project.yml` and any `*.xcodeproj` bundle are now detected as Swift, and their gates fall back to `xcodegen generate` plus `xcodebuild build`/`test` (the scheme defaults to the project name). `testAffected` therefore resolves for Xcode projects instead of failing as a missing gate. Workspace scans also skip `.build`.

## 0.4.0

### Minor Changes

- 82c202a: Show what the factory is doing during implementation. Every agent call now prints its task, agent, model, attempt, duration and tokens; the scheduler prints retries, merge conflicts, requeues, infrastructure errors and interrupts; gates and dependency installs print when they start and finish; and a 30-second heartbeat lists running sessions and gates with elapsed time and the current tool. `--verbose` streams every tool call and gate start, while `--quiet` keeps only phase banners, merges, failures and the summary. `ai-factory status --watch [--interval <s>]` reprints the change in a second terminal.

## 0.3.2

### Patch Changes

- 864f387: Allow read-only web search/fetch for every built-in agent except the orchestrator, so explorers, architects, implementers and testers can research external APIs and documentation. Reviewers already had it; custom agents keep the `web` opt-in.
- ac5a965: Support opencode 2.2.0. The supported range is now `>=2.1.2 <2.3.0`; 2.2.0 is tested alongside 2.1.2, and `update` refreshes the lock's tested pin.

  opencode 2.2.0 now exposes MCP/plugin tools directly when `execute` is denied (which every factory agent does). Each tool's own permission still applies, so `mcp.roles` works as documented, but a global `allow` for an MCP action can expose a tool the role did not list.

## 0.3.1

### Patch Changes

- 4ba83db: Keep polling opencode's `/wait` in 60 s slices so an agent turn longer than 5 minutes no longer fails with "opencode server unreachable" (Node's `fetch` headers timeout), and report client-side timeouts as such instead.

## 0.3.0

### Minor Changes

- 7d6bb18: Add config schema v3: project instructions, skills and MCP permissions, custom agents with path routing, per-repo and per-agent models, conditional/generated gates, generated/CRD/IPC/custom contracts, Swift, `refine`/`run --interactive`, `quick`, gitmoji commits, legacy setup archiving and release/CI detection. Existing v2 configs keep working and `update` migrates them to v3.

### Patch Changes

- c0937d5: Ship `dist/package.json` with the CLI bundle so Node 20 parses `dist/cli.js` as ESM instead of failing with `Cannot use import statement outside a module`.

## 0.2.0

### Breaking (handled by `update`)

- Config `schemaVersion` 2. Migration `001-graph-exclude-defaults` replaces the default `graph.exclude` list with the wider v2 default (adds `vendor`, `build`, `coverage`, `.next`, `__pycache__`). A customised list is kept as is. Commands refuse a v1 config until you run `ai-factory update`.

### Added

- `ai-factory update [--dry-run] [--tools] [--restore] [--force]`: config migrations, three-way merge of edited managed files, a backup per update and one `chore(factory): update to vX.Y.Z` commit.
- `ai-factory rollback`: restores the latest update backup, including the previous lock.
- Approving a change snapshots its agent definitions and gate tables, so a forced update never changes a running change.
- `docs/fleet-update.sh`: an example for updating many workspaces.
- Tauri v2 language profile (`tauri`). It is detected from `tauri.conf.json`/`Tauri.toml` next to a `tauri` 2.x dependency. It runs the cargo gates in `src-tauri/` instead of the Rust profile (which also validates capabilities and the config), creates a missing `frontendDist` directory before compiling, and comes with its own standard. Existing workspaces get `.opencode/standards/tauri.md` on `update`; run `detect --apply` to add `tauri` to a repo.
- `ai-factory doctor`: checks tool versions and lock drift, the install, submodules, clean trees, hooks, the resolved gate table with toolchain lookup, cache sizes, model availability, graph freshness and stale locks.
- `README.md`, `ARCHITECTURE.md`, and E2E transcripts per layout in `docs/e2e/`, recorded with real opencode and a scripted model (`scripts/e2e-transcript.ts`).

### Distribution

- The npm package is now `@supporterino/ai-factory`. The unscoped `ai-factory` on npm is an unrelated project. Run it with `npx @supporterino/ai-factory@0.2.0 init`; the command is still `ai-factory`.
- MIT LICENSE added.
- `prepack` builds the bundle, and the package ships only the bundle, docs and licences.
- GitHub Actions CI runs the full suite on Ubuntu and macOS; releases publish from `main` with provenance and create a GitHub Release.
- `init`, `update` and `detect --apply` refuse to downgrade a workspace a newer version installed (`--allow-downgrade` to override).

### Security

- **Second hardening batch (S11, S14–S17, S19).**
  - Secret files can no longer be read through globs, `git show <rev>:.env`, recursive `grep -r`/`rg --hidden`, inline code or the grep/glob tools; on macOS agent shells cannot read workspace secrets at all (gates still can). The two secret lists agree and cover `~/.kube/*.yaml`.
  - `npm run`/`pnpm`/`yarn`/`bun run` scripts and `make` recipes are checked like the commands they run; concatenated strings in other languages are joined before scanning.
  - Implementers and testers cannot edit `openspec/`. Patches the plugin cannot read are refused.
  - Redaction covers auth headers, bearer tokens, `-u user:pass` and URL tokens, runs before JSON escaping, applies to gate output, and `logs.redact: false` no longer turns off credential redaction.
  - Untrusted text is fenced so it cannot close its fence; edit and patch contents are not logged.

- **Shell-policy and git hardening.** Fixes all enforcement bypasses from the 2026-10-26 audit (S1–S10, S12):
  - shell keywords and `cd` are parsed and tracked;
  - xargs, interpreter, awk/sed and runner evasions are closed;
  - git env, `-c` keys and exec options are restricted; `fetch` refspecs and agent commits are blocked;
  - writes are judged on real paths (symlinks), more writers are covered, and protected paths match case-insensitively.
- **Every shell spawn is guarded.** opencode's `shell create.before` hook only spawns approved commands and scrubs the server password, model keys and forge tokens. Non-factory agents and opencode's REST shell are refused.
- **OS sandbox (macOS `sandbox-exec`).**
  - Covers agent shells and gates.
  - Writes are limited to the session's own directories; run state, factory files and `.git` stay read-only.
  - Credential files and git credential helpers are off-limits, and ssh (port 22) is blocked.
  - New config key `security.sandbox` (`"auto"` | `"off"`).
- **Gates and installs.** Both run without credentials and with pushes blocked. A task may not change the scripts or targets its gates run.

### Changed: language standards

- Every standard (TypeScript, React, Python, Go, Rust, Helm, Tauri) is rewritten from its primary docs, e.g. Effective Go and Go Code Review Comments, the TypeScript Handbook's Do's and Don'ts, react.dev's Rules of React, PEP 8/257 and the typing best practices, the Rust API Guidelines, Helm's chart best practices and the Pod Security Standards, and the v2.tauri.app security and IPC guides.
- Each standard lists its sources in an HTML comment, cites them per section, and marks factory-specific rules (such as Rust unit tests in a sibling `tests.rs`, which keeps them within the tester's edit scope). Comments are stripped from agent prompts.
- Corrections: Tauri app commands need no capability unless they are listed in `AppManifest::commands`; Tauri state uses `std::sync::Mutex` by default, with no `Arc`.

### Fixed

- **Retries.** Every retry gets the full gate output; repeated failures no longer arrive as an empty note (audit P1).
- **Abort.** `abort` stops a change in every phase, interrupts running agents, frees the workspace when the driver stops, and `resume` continues the change (P2).
- **Branching.** If branching fails after intake, the next run branches first; the spec is only ever committed on `change/<id>` (P3).
- **Merges.** A task whose conflict was resolved while another task merged now catches up instead of failing (P4).
- **Server crashes.** A crashed opencode server is restarted. Server failures never spend retry budget, and the change pauses after three in a row (P5).
- **OpenSpec files.** OpenSpec's opencode commands and skills are managed files: `init` and `update --tools` no longer overwrite your edits (P19).
- **Approval.** A spec edited after approval is caught on entry to every later phase, not only at activation; the error shows how to restore the approved spec (P9).
- **Reviews.** A reviewer or contract reviewer that returns no result pauses the change instead of counting as a clean review (P13).
- **Close.** Closing records each step, so a resume after a crash finishes the close instead of failing (P6).
- **Concurrent drivers.** Every phase after approval takes the driver lock, so two `resume`s cannot run a review or close twice; `approve` re-checks the phase under the run lock (P14).
- **Corrupt state files.** A corrupt run file, `active.lock` or `queue.json` gives a clear error with a fix; `status` and `doctor` list it instead of crashing (P15). A corrupt usage ledger is set aside and a new one started; unreadable graph metadata is ignored.
- **Budget.** Ctrl-C during a merge or a conflict resolution spends nothing and keeps the branch (P7). After a crash, tasks that already passed their gates go straight to the merge (P8). A provider that stays rate-limited, and a failed dependency install, pause the change instead of spending budget; installs are retried, also in kept worktrees (P12, P16).
- **Serial mode.** Work a failed task left in the shared checkout is stashed under its name, not reverted and charged to the next task (P10).
- **Queue.** A queued change resumed by hand leaves the queue, so it is not started a second time and the next change still auto-starts (P11).
- **Snapshots.** Agent and gate definitions are fixed at `approve`, not at activation (P18). `update` never commits onto a `change/*` branch, even with `--force`, so a running change keeps its agents in every session (P17, G7). `gate <id>` uses the change's snapshot (G9).
- **Smaller gaps (P20).** Context packs and the spec in review/test prompts are capped at a whole line; one failing explorer no longer sinks the design; graph updates take a workspace lock; a submodule branches from the newer of its local and fetched base branch.
- **`init`** keeps an existing `openspec/config.yaml` and lists it as unmanaged (G2). **`detect --apply`** merges edited implementer agents and never leaves a half-applied config (G3).
- **`update --restore`** repairs tampered or deleted vendored Ponytail files (G5). `--tools` also rebuilds a graph built by another Graphify release; a plain `update` warns about it (G6). `--dry-run --json` lists paths, not file contents (G9).
- **Helm** types gate fails when `helm template` fails (G8). Monorepo packages' languages bring their standards and test globs (G9). Design validation requires consumer tasks to depend on contract changes, and rejects invalid `touches` globs (G9).
- **Handoffs.** A reply without any JSON is reported as a missing block, not a parse error.

- The architect and tester agents get edit permissions for their own paths (change and context folders, test globs). Before, opencode's permission layer denied their writes.
- Closing a change removes its agent snapshot and empty worktree folders, and `status` no longer lists the snapshot as a worktree.
- Full-suite gate results are written to the change's log.

### Changed

- `bench ponytail` has two cases (a new function and a fix in existing code), `--case` and `--levels` options, medians of quality metrics over finished runs only, and saves results after every run (G1). It has still not been run on real models.
- `status` shows full-suite results, contract results and provisional pointers; reports list usage per task and step (G4).
- `doctor` warns about a non-strict `tsconfig.json`, a graph built by another Graphify release, and proxy variables, and checks Graphify's safety env.
- ADR-0028 records the default models, time limits and rate-limit parameters.

- Implementer agents: a rule for merge-conflict tasks (change only the conflicted files, keep both intents).
- `AGENTS.md` block: query the workspace graph before reading files.

## 0.1.0

First release: `init`, `detect`, `gate`, `repoint`, `run`, `approve`, `resume`, `status`, `retry`, `abort`, `graph` and `bench`. Includes the OpenSpec workflow, the Graphify workspace graph, the opencode agents and plugin guard, the contract gate and the Ponytail add-on.
