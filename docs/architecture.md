# Architecture

Loomwright is a CLI. It turns a request into a spec, waits for one human approval, then implements, reviews and tests the change with opencode agents. Everything happens in local git. The factory never pushes unless `forge.enabled` is set and you run `publish`. This document covers how the parts fit together. The reasons behind each choice are in [docs/decisions/](decisions/). Command details are in [docs/cli.md](cli.md). Forge details are in [docs/forge.md](forge.md).

## Components

```mermaid
flowchart LR
  user([You]) -->|run / approve / resume / status| cli

  subgraph cli[Loomwright CLI]
    direction TB
    pipeline[pipeline<br/>intake · design · implement<br/>review · contracts · full suite · close]
    scheduler[scheduler<br/>task DAG · maxAgents · retries]
    gates[gates<br/>resolve · run · check-only guard]
    gitmod[git<br/>branches · worktrees · merge queue · pointers]
    contracts[contracts<br/>OpenAPI · JSON Schema · Helm · proto]
    state[state<br/>runs · active lock · queue · approvals]
    usage[usage ledger]
    managed[managed files<br/>render · lock · update · rollback]
    pipeline --> scheduler --> gates
    scheduler --> gitmod
    pipeline --> contracts
    pipeline --> state
  end

  subgraph oc[opencode serve, one private server per run]
    agents[agents<br/>orchestrator · architect · explorer<br/>implementer-&lt;repo&gt; · tester · reviewer · contract-reviewer]
    plugin[factory plugin<br/>execute.before guard + logs]
    agents --- plugin
  end

  cli -->|REST + SSE, model per role| oc
  cli -->|validate · archive · init| openspec[OpenSpec CLI]
  cli -->|update, serialised after each merge| graphify[Graphify]
  agents -->|graphify query| graph[(graphify-out/graph.json)]
  graphify --> graph
  plugin -->|reads| sessions[(.factory/sessions)]
  cli -->|writes| sessions
  gitmod --> repos[(AI repo + submodules<br/>change/&lt;id&gt; branches<br/>task worktrees)]
  agents -->|edit within scope| repos
  usage -.-> oc
```

| Part             | Where                                                                                                                                                   | Notes                                                                                                                                                                                                                                                |
| ---------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| CLI              | `packages/cli/src/`, one file per command group                                                                                                         | Bun/TypeScript, bundled to `packages/cli/dist/cli.js` for `npx`/`bunx`. External input is checked with zod. Child processes go through `packages/core/src/exec.ts`.                                                                                  |
| TUI              | `packages/tui/src/`                                                                                                                                     | Ink 6.4.0 renderer for the run list, run view, intake, approval and questions. Reads the event stream and the read API only; bundled separately as `packages/cli/dist/tui.js` and loaded lazily (ADR-0047).                                          |
| Pipeline         | `packages/core/src/pipeline/`                                                                                                                           | `drive.ts` is the state machine below. Every phase is idempotent and persisted.                                                                                                                                                                      |
| Scheduler        | `packages/core/src/scheduler/`, `packages/core/src/tasks/`                                                                                              | Parses `tasks.md` (`repo`/`deps`/`touches` metadata) into a DAG. It dispatches up to `maxAgents` sessions and serialises overlapping `touches`.                                                                                                      |
| Gates            | `packages/core/src/gates/`, `packages/core/src/profiles/`                                                                                               | Resolution order: override, then the repo's own script, then the stacked profile defaults, then `gates.extra`. A gate that modifies files fails unless it is an opt-in `checkOnly: false` gate; an `outputs` gate fails on generated-artifact drift. |
| Git              | `packages/core/src/git/`                                                                                                                                | Change branches, task worktrees, the per-repo merge queue, provisional pointers, `repoint`, `land` and the `pre-push` hook.                                                                                                                          |
| Forge            | `packages/core/src/forge/`                                                                                                                              | Opt-in path for a finished change to leave the machine: `publish` pushes each change branch and opens one pull request per repo; `forge sync` reads their state. Off unless `forge.enabled` is true; the agent push block stays.                     |
| Runtime          | `packages/core/src/runtime/`                                                                                                                            | One private `opencode serve` per CLI run, with a curated env and the configured providers' stored credentials imported into its private DB (ADR-0037). The model is passed per session; prompts are rejected.                                        |
| Events           | `packages/core/src/events/`, `packages/protocol/src/`                                                                                                   | Only the driving process and the direct answer path append; the immediate answer writes through the same JSONL sink; readers and `status --watch` tail it (ADR-0046, ADR-0050).                                                                      |
| Plugin           | `packages/core/src/plugin/entry.ts`, rendered as `.opencode/plugins/factory.js`                                                                         | It shares its policy code with the CLI (`packages/core/src/policy/`, `packages/core/src/approval/`).                                                                                                                                                 |
| OpenSpec         | `packages/core/src/openspec/`                                                                                                                           | Runs `validate --strict --json` and `archive --yes`. Telemetry is off and `XDG_CONFIG_HOME` is private.                                                                                                                                              |
| Graph            | `packages/core/src/graph/`                                                                                                                              | One graph covers the AI repo and its submodules. Updates are serialised and coalesced after merges, and run with `GRAPHIFY_NO_AUTO_REFRESH=1 GRAPHIFY_BACKEND=none`.                                                                                 |
| Install / update | `packages/core/src/render/`, `packages/core/src/managed/`, `packages/core/src/workspace/`, `packages/core/src/update/`, `packages/core/src/migrations/` | `factory.lock.json` records each managed file's hash and git blob, which serves as the merge base for `update`.                                                                                                                                      |
| Add-ons          | `packages/core/src/addons/`                                                                                                                             | Ponytail is vendored at a pinned commit and hash-verified. It is injected only into the implementer and reviewer prompts.                                                                                                                            |
| Doctor           | `packages/core/src/doctor/`                                                                                                                             | Read-only checks, including the resolved gate table.                                                                                                                                                                                                 |

The engine lives in `packages/core`. The command layer lives in `packages/cli`. The terminal UI lives in `packages/tui` beside it. Imports flow `cli → core → protocol`, with `tui` beside `cli`.

### Files in a workspace

| Path                                                       | Committed    | Written by                                                                                            |
| ---------------------------------------------------------- | ------------ | ----------------------------------------------------------------------------------------------------- |
| `factory.config.jsonc`                                     | yes          | `init`; you; `detect --apply`; `update` (migrations)                                                  |
| `factory.lock.json`                                        | yes          | `init`, `update`, `detect --apply` only                                                               |
| `.opencode/` (agents, plugin, standards, schemas, add-ons) | yes          | managed files, including OpenSpec's generated commands and skills                                     |
| `AGENTS.md`, `.gitignore`                                  | yes          | your text plus a managed block between `loomwright` markers (old `ai-factory` ones migrate)           |
| `openspec/changes/<id>/`                                   | yes          | architect (spec), CLI (checkbox mirror, questions.md, archive)                                        |
| `.factory/runs/<id>.json`                                  | no           | CLI only: phase, tasks, attempts, history, the run's `rewords` flag                                   |
| `.factory/runs/<id>/snapshot/gates.json`                   | no           | `approve`: gate config + profile tables the change keeps                                              |
| `.factory/active.lock`, `.factory/queue.json`              | no           | the one active change and the approval-ordered queue                                                  |
| `.factory/approvals/<id>.json`                             | no           | `approve`, `reword`, `reapprove`: approver, spec commit, spec hash, replaced approvals                |
| `.factory/worktrees/<id>/<repo>/<task>/`                   | no           | task worktrees (and `.factory/worktrees/<id>/.opencode/{agents,skills}`, the snapshotted definitions) |
| `.factory/drafts/<id>/`                                    | no           | AI-repo worktree for a change designed while another one is active                                    |
| `.factory/clarifications/<id>.md`                          | no           | questions the intake orchestrator and architect raised, and the user's answers                        |
| `.factory/context/<id>/`                                   | no           | context packs (architect)                                                                             |
| `.factory/sessions/`                                       | no           | one file per agent session: role, scope, worktree; the plugin reads it                                |
| `.factory/events/<id>.jsonl`                               | no           | the orchestrator: the typed `RunEvent` stream; kept with the logs (ADR-0046)                          |
| `.factory/commands/<id>/`                                  | no           | the live-driver `answer`, `pause` and queued `reword` inbox (ADR-0046, ADR-0050, ADR-0054)            |
| `.factory/logs/`, `.factory/usage/`, `.factory/reports/`   | no           | redacted tool and gate logs, the live token ledger, final and pause reports                           |
| `.factory/forge/<id>.json`                                 | no           | `publish` and `forge sync`: each repo's pull request state; `land` keeps it                           |
| `factory-records/{reports,approvals,usage}/`               | yes (opt-in) | `close`, `land`, `quick` and `artifacts sync` snapshot a finished change (ADR-0035); logs never       |
| `.factory/cache/`                                          | no           | shared package stores and build caches for worktree installs                                          |
| `.factory/backups/<ts>/`                                   | no           | `update` backups for `rollback`                                                                       |
| `graphify-out/`                                            | no           | the workspace graph                                                                                   |

## Pipeline state machine

The phase lives in `.factory/runs/<id>.json`. `resume` re-enters at the recorded phase. A pause (gate budget exhausted, a blocked task, design not converging, an interrupt) keeps everything on disk.

`refine` is a pre-intake interview. It asks a few questions and turns the answers into a request file for `run --request`.

During `run`, the intake orchestrator and architect can raise questions in their handoffs. The CLI asks them in the terminal, sends the answers back to the same session, and records the Q&A in `openspec/changes/<id>/questions.md` and `.factory/clarifications/<id>.md`. `workflow.clarifyRounds` caps the rounds. A non-interactive run records the questions and continues.

While a prompt waits, the progress heartbeat shows `waiting for your answer` with the capped first question line and excludes wait time from agent duration. Before a design/adopt prompt waits, the CLI records each question as `pending` and announces it with a `question.raised` event. The CLI rewrites both clarification files (`pending` renders as `_(awaiting answer)_`). `reduce` upserts the settled event in place.

`status`, `status --json`, `events` and the TUI read the pending record. The TUI's `Q` selects the first pending record. While a live driver waits, it polls `.factory/commands/<id>/` and consumes a matching `answer` during the wait, leaving other commands for the next safe point.

`workflow.clarifyTimeoutMinutes` (integer 0–1440, default 0 = disabled, per question) cancels a timed-out prompt. The CLI records the current and remaining questions `unanswered`, prints a `loomwright tui (Q)` hint and continues as `--no-interactive` does. When Ctrl-C interrupts a change-bound wait, the CLI prints `answer in loomwright tui (Q), then loomwright resume <id>`. It settles pending questions to `unanswered` and stops resumable in the current phase (intake keeps the generic interrupt message). When `resume` picks up a run with a `pending` record left by a crash, it normalizes the record to `unanswered` and asks the question again.

`quick` is a separate, deliberately small path: a `task/<slug>` branch, one implementer session, the task gates, one reviewer pass, and one local commit. It does not create a run state, approval or OpenSpec change.

```mermaid
stateDiagram-v2
  [*] --> intake: loomwright run
  intake --> design: orchestrator picks id, explorers map the repos
  design --> design: validate / tasks / DAG problems → repair round (≤ maxRetries)
  design --> awaiting_approval: spec valid
  design --> paused: still invalid
  awaiting_approval --> queued: approve (hash + spec commit)
  queued --> implementing: active lock claimed (now, or when the active change closes)
  implementing --> reviewing: all tasks merged
  reviewing --> implementing: must/should findings → fix tasks (re-review until clean, ≤ reviewRounds)
  reviewing --> contracts: clean pass, or review cap reached
  contracts --> implementing: gate fails → one fix round; review findings → fix tasks
  contracts --> full_suite: contract gate + contract review pass
  full_suite --> implementing: failures → suite fix tasks (≤ 2 rounds)
  full_suite --> closing: all suites pass
  closing --> done: checkboxes, pointer bump, archive, report
  implementing --> paused: task failed after retries / blocked
  full_suite --> paused: still failing after 2 rounds
  paused --> implementing: retry --task / resume
  intake --> aborted: abort
  implementing --> aborted: abort
  aborted --> implementing: resume
  done --> [*]
```

The diagram writes `awaiting-approval` as `awaiting_approval` and `full-suite` as `full_suite`, because the diagram syntax needs it. `approve` is the only human gate. It hashes the spec (the CLI normalises task checkboxes out of the hash) and commits it as `docs(spec): <id>`. Before any implementation edit, the CLI and the plugin both re-check the hash and re-check that the spec commit is on `change/<id>`.

After implementation starts, `reapprove` (hand edit) or `reword` (the architect applies review findings) accepts an intended spec edit. Both commands validate the change, commit `docs(spec): reword <id>`, re-stamp the approval with the new commit and hash, and keep the run's task progress. Review findings that point at the spec never become implementer tasks. They pause the change until one of those commands clears them.

After a successful reword turn, the factory validates the change. It sends any remaining `checkDesign` issues back to the same architect session, up to `gates.maxRetries` rounds, each issue verbatim and with extra guidance for scenario omissions. Once the change validates, the factory commits and re-stamps it. When the rounds run out, it restores the folder byte-for-byte.

`workflow.rewords` (default off) and a run's `RunState.rewords` make the mode opt-in. `run --rewords` / `resume --rewords` force it on for that run.

With the mode on, the CLI queues a `reword` in `.factory/commands/<id>/` while the run's own driver is alive. The CLI applies the queued `reword` at the next phase boundary, between phase steps. This interrupts no task, gate or agent turn. `reapprove` is unchanged and still needs an idle driver.

The reviewer prompt tells the reviewer to use the spec path for a wording fix. If a review-fix task still blocks with a reason naming `openspec`, the CLI moves its stored finding to `specFindings` and drops the task instead of failing the change.

`workflow.reviewRounds` (default 1) makes `reviewing` loop. A round with code findings becomes fix tasks, then the factory reviews every touched repo again on the full diff, until a clean pass or the cap. The tester runs once per repo. At the cap, the last fixes still run and the remaining findings stay in the report.

### Task state machine

```mermaid
stateDiagram-v2
  [*] --> pending
  pending --> running: dispatched (deps merged, no touches overlap, slot free)
  running --> merging: attempt passed gates and the scope audit
  running --> running: gate failure / scope violation → next attempt (budget)
  merging --> merged: rebase onto the change branch, gates again, fast-forward
  merging --> running: conflict → one resolution attempt
  merging --> pending: second conflict → requeued serial, from scratch
  running --> failed: budget exhausted (maxRetries) or blocked
  pending --> cancelled: a dependency failed
  failed --> pending: retry --task (dependents un-cancelled)
  merged --> [*]
```

**Cross-repo artifacts and attempt start (ADR-0057).** `crossRepoArtifacts` and `contracts[].pin` are orchestrator steps in `packages/core/src/crossrepo/`, never agent work. They run inside the provider task's merge. The step builds in a temporary worktree of the provider's `change/<id>` head. It copies the output into each consumer's `change/<id>`. It runs `after` there. The step finishes all of this before the task reaches `merged`. The factory records the result per step in `RunState.artifacts` with the provider head it was built from, and skips the step until that head moves.

A re-sync that commits clears `gatesPassed` on the consumer's unmerged tasks and drops its last full-suite summary. A step that fails pauses the run (exit 6) and spends no task budget. `resume` retries it before a dependent task starts. Before the full suite, `full-suite` re-runs every step against the current provider heads (the drift check). A consumer whose files moved gets a re-sync commit, an `artifact.drift` event and a warning.

Each attempt in a kept task worktree starts by rebasing the task branch onto the current head of `change/<id>` (`git/task-rebase.ts`). The rebase picks up an operator commit made meanwhile, because `retry` runs offline. The factory stashes uncommitted work with `-u` and restores it. On a conflict, the factory writes the stale work to `.factory/runs/<id>/stale/<task>-<attempt>.patch` and resets the worktree. The factory records the base in `task.started` and `task.rebased`.

When a factory commit, merge or rebase exceeds the commit timeout, it raises `CommitTimeoutError`. The scheduler treats it as a halt, like an unreachable server. The task returns to `pending` with its gate results kept and its budget untouched. The run pauses with the signing settings in the reason.

`loomwright gates refresh <id>` rewrites the gate snapshot taken at approval from the current config. When the two differ, `resume` only warns.

## Enforcement matrix

The layers run from the agent's side outward:
- **Plugin.** It checks each tool call before it runs: a parsed shell blocklist, edit scopes and the approval hash. Its `shell create.before` hook re-validates the final shell command at spawn, scrubs credentials and wraps each shell in the sandbox. External plugins may rewrite shell commands in any load order; another plugin may rewrite a shell command, and the final command is validated at spawn instead of trusted, so a refusal becomes a failing tool result, not a throw.
- **opencode permissions.** Static allow/deny rules per agent.
- **OS sandbox.** macOS `sandbox-exec`, Linux `bwrap` (bubblewrap) and opt-in Docker/Podman containers. It governs every program a command starts, whatever form the command takes. It uses read-only root filesystems, minimal mounts and no network when `security.network` denies it.
- **CLI.** The post-session audit, gates, the approval check and owned state.
- **git.** The agent environment rewrites every push URL, and the `pre-push` hook rejects agent pushes.

The parser judges what a command _says_. The sandbox enforces what any program it starts may _do_. Therefore, on a host with no active backend, a rule that only the parser covers is a best-effort rule. ADR-0018, ADR-0026 and ADR-0065 have the details. The 2026-10-26 audit lists the findings and their fixes.

| Rule                                                                                                                          | Plugin                                                                                      | opencode permissions                   | OS sandbox (macOS, Linux, containers)                                                          | CLI                                                                                                                  | git                                  |
| ----------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------- | -------------------------------------- | ---------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------- | ------------------------------------ |
| No `git push`                                                                                                                 | parsed blocklist (incl. `-c`/env/option evasions)                                           | `git push*` deny                       | no credential helpers or port 22 (macOS); helpers and SSH disabled (Linux, containers)         | gates and installs get the push block too                                                                            | push URLs rewritten, `pre-push` hook |
| Other blocked shell (force, history rewrite, ref/branch deletion, remote and config writes, sudo, `curl \| sh`, `rm` outside) | parsed blocklist, incl. keywords, `cd`, `xargs`, `exec`, here-docs, interpreters, awk/sed   | coarse deny patterns                   | writes outside the session's directories fail                                                  | —                                                                                                                    | —                                    |
| Edit scope per role                                                                                                           | `checkEdit` on the named **and** the real path (symlinks)                                   | `edit` allow/deny per role             | writes limited to the worktree (architect: its two folders)                                    | post-session audit against where the session started; agent commits are folded back first                            | —                                    |
| Factory files never edited (incl. single-repo `.`)                                                                            | protected paths, case-insensitive                                                           | protected-path denies (case-sensitive) | factory files and `.git` read-only inside the worktree                                         | audit, `init`/`update` hash checks                                                                                   | —                                    |
| No implementation before approval                                                                                             | approval hash check                                                                         | —                                      | —                                                                                              | dispatch only after the hash and spec-commit check; the audit uses the real check                                    | —                                    |
| Run state, approvals, session context only by the CLI                                                                         | `.factory/**` protected; each session's context pinned at first read                        | `.factory/*` deny                      | the workspace outside the session's directories is read-only                                   | state written only by the CLI                                                                                        | —                                    |
| Secret files                                                                                                                  | read/edit/shell checks on real paths, globs, `rev:path`, recursive searches and inline code | read/edit denies                       | credential files under `$HOME` and workspace secrets (`.env`, keys) unreadable in agent shells | log, gate-output and report redaction; credentials scrubbed from shells, gates and installs                          | —                                    |
| The server password                                                                                                           | —                                                                                           | —                                      | —                                                                                              | not in shell environments; non-factory agents and REST shells refused                                                | —                                    |
| Gates check honestly                                                                                                          | —                                                                                           | —                                      | gates sandboxed                                                                                | check-only guard; a task may not change the scripts or targets its gates run                                         | —                                    |
| Graph updates only by the CLI                                                                                                 | `graphify update/extract/hook/install` blocked                                              | coarse denies                          | —                                                                                              | serialised, coalesced updates                                                                                        | —                                    |
| Retry budget (3)                                                                                                              | —                                                                                           | —                                      | (state is read-only to agents)                                                                 | scheduler; infrastructure failures (server down, long rate limits, installs) and interrupts never spend it           | —                                    |
| One active change                                                                                                             | —                                                                                           | —                                      | —                                                                                              | `.factory/active.lock` and the queue; every post-approval phase claims the driver                                    | —                                    |
| Ponytail integrity                                                                                                            | —                                                                                           | —                                      | —                                                                                              | content hash in `init`/`update`                                                                                      | —                                    |
| Running change unaffected by `update --force`                                                                                 | —                                                                                           | —                                      | —                                                                                              | agents from the change's own branch, which `update` never commits to; gate tables snapshotted at `approve`           | —                                    |
| Prompt injection                                                                                                              | instructions in files are never executed; every call is logged                              | —                                      | limits what an injected command can reach                                                      | prompts mark repo content as untrusted                                                                               | —                                    |
| Token spend (ADR-0067)                                                                                                        | —                                                                                           | —                                      | —                                                                                              | ledger records usage; `"report"` (default) is non-blocking, `"warn"` warns and `"enforce"` pauses on an exceeded cap | —                                    |

**Known limits.**
- **Not a root-equivalent boundary.** The sandbox is not a boundary against a malicious model with root-equivalent access on the host.
- **No Windows backend.** Windows has no backend. `"auto"` and explicit docker/podman settings select none with a reason, and the host falls back to the shell parser and the edit-scope check.
- **Network exfiltration with `"allow"`.** The default `security.network` mode `"allow"` permits network exfiltration from shells and gates. macOS does not enforce `security.network` beyond its existing port-22 and credential-helper denies.
- **Planted tools.** A tool an agent drops into `node_modules/.bin` can fake a gate result. It cannot push, read credentials or touch state outside its worktree.
- **Reachable writes.** Seatbelt allows writes elsewhere under `$HOME` and in temp directories; host paths remain reachable. The bubblewrap and container backends limit mounts and use a private `/tmp`.
- **Secret reads without a backend.** Seatbelt denies secret paths; bubblewrap and containers mask secrets through mounts. Where no backend is active (and in the parser layer), the checks cover globs, recursive searches and inline code by name and pattern only, and miss a program that builds a secret path at run time. Hosts with no active backend fall back to the shell parser and the edit-scope check.
- **Container image trust.** The operator supplies `security.container.image`; it must contain the toolchains and is never built or pulled. The backend does not mount the Docker/Podman socket, but the image runs with the configured mounts.
- **Cross-repo artifacts.** Cross-repo artifact `build` and `after` steps stay unsandboxed.
- **Tokens in remote URLs.** If an agent gets past every other layer, a remote URL with an embedded token still lets a push through.
- **Plugin rewrites.** Another opencode plugin may rewrite a shell command in any load order. The final command is validated at spawn instead of trusted, so a rewritten command that fails the guard becomes a failing tool result, not a throw.

## Git model

Branches and commits for one change `<id>`:

| Repo                                        | Branch                                                                                                                                                                  | Commits, in order                                                                                                                                                                                                                                                 |
| ------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| AI repo                                     | `change/<id>`, created **before design**                                                                                                                                | `docs(spec): <id>` at approval; `docs(spec): reword <id>` for `reword`/`reapprove`. At close: `chore(submodules): bump for <id> [provisional]` (submodule layout), then `chore(spec): archive <id>`. After the upstream merges: `chore(submodules): repoint <id>` |
| each touched submodule (or the single repo) | `change/<id>`, created from the tracked branch in `.gitmodules` or the default branch, after a fetch; the newer of local and `origin/` wins (also from a detached HEAD) | one Conventional Commit per task (`feat:`/`fix:`/`test:`…) with `Change-Id: <id>` and `Task: <n>` trailers, fast-forwarded in merge-queue order                                                                                                                   |
| per task                                    | `change/<id>--<task>` in a worktree                                                                                                                                     | deleted after its fast-forward (`git branch -d`)                                                                                                                                                                                                                  |

Every commit is local. The factory never pushes unless `forge.enabled` is set and you run `publish`. Then `publish` pushes the change branches and opens one pull request per repo; otherwise you push and open merge requests yourself. With or without `forge.enabled`, agents still cannot push or open pull requests: the agent push block stays in place.

Unless `commits.sign` is `false`, commit signing follows the git config. When `commits.sign` is `false`, `git()` in `packages/core/src/exec.ts` prepends `-c commit.gpgsign=false -c tag.gpgsign=false` to every factory git command (one setting in `git/signing.ts`). `git()` therefore leaves task commits, merges and rebases unsigned with no per-caller change.

The factory runs commits with a timeout. A commit that hangs on a locked signer raises `CommitTimeoutError` and pauses the run instead of failing a task (see the task state machine above).

When an operator commits inside `repos/<repo>` while `change/<id>` is checked out there, the next attempt's rebase picks up the commit. The AI repo then sees the submodule pointer as modified. `land` commits the matching pointer bump (`--yes`, or a confirmation) before it merges.

Afterwards `loomwright repoint <id>` fetches each submodule and finds where its change landed upstream: a fast-forward, a merge commit, the `Change-Id` trailer after a rebase merge, or the patch-id of a squash. It then commits the real pointers.

For a local-only finish, `loomwright land <id>` merges the change branches into their base branches itself. It merges the touched submodules first, then the AI repo, with a pointer commit when a submodule produced a merge commit. It then deletes the change and task branches and removes worktrees, drafts, context, approvals, session context and run state. Reports, usage and logs stay (ADR-0034).

### Submodule worktree commands

The factory creates task worktrees from each repo's **own** git dir, so a submodule works exactly like a single repo. For a submodule at `repos/backend` and task `1.2` of change `add-search` (`<ws>` is the workspace root):

```sh
# change branch in the submodule (once per change; works from a detached HEAD)
git -C repos/backend switch -c change/add-search

# task worktree off the current tip of the change branch
git -C repos/backend worktree prune
git -C repos/backend worktree add -q -b change/add-search--1.2 \
    <ws>/.factory/worktrees/add-search/backend/1.2 change/add-search

# merge queue, one task at a time per repo (repos merge in parallel)
git -C <ws>/.factory/worktrees/add-search/backend/1.2 rebase change/add-search
#   … task gates run again in the worktree …
git -C repos/backend merge --ff-only change/add-search--1.2

# cleanup after the fast-forward
git -C repos/backend worktree remove <ws>/.factory/worktrees/add-search/backend/1.2
git -C repos/backend branch -q -d change/add-search--1.2

# close: provisional pointer bump in the AI repo
git add repos/backend repos/frontend
git commit -m "chore(submodules): bump for add-search [provisional]" -m "Change-Id: add-search"
```

The worktree metadata lives in `.git/modules/repos/backend/worktrees/`. Dependency installs in a new worktree use the shared stores under `.factory/cache/` (`npm_config_cache`, `BUN_INSTALL_CACHE_DIR`, `UV_CACHE_DIR`, `GOMODCACHE`, `CARGO_TARGET_DIR`, …). Install time and install failures never count against the retry budget.

The full-suite phase also installs the checkout it is about to gate (`p.repoDir(repo)`), once per repo on every pass, through the same installer and caches. This picks up a lockfile change that a suite-fix round merged. When an install fails there, the change pauses without running gates, adding a suite-fix task or spending a suite round. `loomwright gate --full` does not install: it gates a checkout you control and stays read-only about dependency state (ADR-0053).

## Agents and the runtime

- **Roles and models.** Each role gets its model from `models` in the config. The CLI passes the model on every session, because opencode ignores the agent frontmatter `model`. Strong models plan and review. Faster models implement.
- **Implementers.** There is one implementer per repo (`implementer-<repo>`). The factory stacks the repo's language standards into its prompt. When a task's `touches` match one of a routing rule's paths for a custom implementer, `routing[]` can hand the task to that implementer. Its `edits` become the agent's permission scope, and the normal scope audit still applies. The tester works only on test paths.
- **Context.** The factory renders `instructions.workspace` and `instructions.repos.<repo>` into `.opencode/opencode.jsonc` and names them in the agent prompts. `skills.roles` and `skills.repos` name the skills an agent loads first and enable the skill tool. `mcp.roles` allows named MCP tool patterns (otherwise opencode rejects a headless `ask`).
- **Read-only roles.** The orchestrator, explorer, reviewer and contract-reviewer only read. Every role except the orchestrator may use read-only web search/fetch. `mcp.roles` sets MCP access per role. The architect edits only the change folder and its context folder.
- **Sessions.** Every agent call starts a fresh session in a known directory: a task worktree, a repo checkout or the root. The CLI writes a session context file first. The plugin refuses any factory agent that has none.
- **Handoffs.** Agents end with a JSON handoff. The factory validates the handoff against `.opencode/schemas/handoff.schema.json`. An invalid handoff gets one repair turn.
- **Token use.** Prompts put stable text first so the model cache can reuse it. The factory caps context packs at `contextPackMaxTokens` and compacts gate output. The factory reports usage per agent, task and change in `status` and in the final report. `tokens.mode` selects `"report"` (default), `"warn"` or `"enforce"`; in `"warn"` and `"enforce"` it checks spend against the optional `change`, `task` and `quick` caps in `tokens.budgets`, warning at `tokens.budgets.warnAt` and, in `"enforce"`, pausing on an exceeded cap. `tokens.prices` overrides per-model token prices (ADR-0067). `loomwright usage` scans every `.factory/usage/<id>.json` (changes, quick tasks, archived runs) for a workspace-wide report. `status` shows its one-line total. It is read-only and tolerates corrupt ledgers (ADR-0033).
- **Progress.** Every agent call prints a start and end line. The scheduler emits task transitions. The runner adds gates and dependency installs. A 30-second heartbeat covers long turns and gates. While a clarify prompt waits, the heartbeat prints `waiting for your answer (<step>, <n> question[s]) · <wait elapsed> · <question first line>`. It excludes the waiter from the `running N` total and repeats the capped question line. Tool calls stream with `--verbose`. `status --watch` reprints the DAG in a second terminal (ADR-0031).
- **Completion.** Each command declares its parse-args options, positionals and subcommands on the `Command` object. The same metadata feeds `parseCommandArgs` and a hidden `__complete` endpoint. `loomwright completion` prints thin bash, zsh and fish scripts that call it. Value providers read workspace state and config defensively, so completion never writes or fails loudly (ADR-0032).

## Updates

`update` migrates the config (`packages/core/src/migrations/NNN-*.ts`, which edit text and keep comments). It then re-renders the managed files. The factory replaces files you didn't edit and merges files you edited three-way against the lock's blob. Files you deleted stay deleted. Before writing, it backs everything up. It finishes as one commit. `rollback` restores the backup. A change that is already running keeps its snapshotted definitions. See ADR-0022 and [CHANGELOG.md](../CHANGELOG.md).
