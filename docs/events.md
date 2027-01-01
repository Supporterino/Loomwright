# The run event stream

The orchestrator writes one append-only JSONL file per run: `.factory/events/<runId>.jsonl`. It is the machine-readable record a future consumer (a TUI, a web UI, a node agent) reads. The schemas live in `packages/protocol/src/`. The writer, reader and sinks live in `packages/core/src/events/`. [ADR-0046](decisions/0046-typed-event-stream.md) records the decision. [docs/cli.md](cli.md) documents the `events` and `status --watch` commands.

This change ships the file format, the reader and two CLI consumers. It does not ship a TUI, a daemon, authentication, or a human renderer for `events`.

## The envelope

Every line is one JSON object with the same six-field envelope:

```json
{
  "v": 1,
  "runId": "add-health",
  "seq": 1,
  "ts": "2026-11-17T09:00:00.000Z",
  "type": "run.started",
  "data": { "phase": "design" }
}
```

- `v` is `PROTOCOL_VERSION`, currently `1`.
- `runId` is the change id, e.g. `add-health`.
- `seq` starts at `1` for each run. It increases by exactly one per event, except in the two-writer race described under [the sequence rule](#the-sequence-rule).
- `ts` is an ISO-8601 UTC timestamp ending in `Z` (`Date.prototype.toISOString`).
- `type` names the event. `data` is that type's payload.

Two lines of a real stream:

```jsonl
{"v":1,"runId":"add-health","seq":1,"ts":"2026-11-17T09:00:00.000Z","type":"run.started","data":{"phase":"design"}}
{"v":1,"runId":"add-health","seq":2,"ts":"2026-11-17T09:00:01.000Z","type":"phase.changed","data":{"from":"design","to":"awaiting-approval"}}
```

The payload schemas are non-strict: zod strips unknown keys. A newer release can therefore add an optional field without breaking an older reader.

## The sequence rule

Each writer allocates `seq`. The emitter counts and seeds itself from the last complete line (`lastCompleteSeq`), then continues at the next number. It never restarts at `1`. A resumed run does not emit a second `run.started`.

While one writer owns the run, the stream is append-only, so per run there is no duplicate and no gap.

Two writers can allocate the same `seq` in the direct-answer race described below. In that case a stored read keeps both lines and reports no gap, while a live follower drops the late duplicate and emits no gap marker.

A crash can leave at most one partial last line, because every write is one flushed `appendFileSync` of a complete line. The next `bind` truncates that tail before appending. Readers ignore a final line without a newline.

## The event families

`TaskRef` is `{ id, repo, title? }`. `GateRef` is `{ name, type, command? }`. Payloads that can grow also accept the cap marker `truncated?` and `ref?` described below.

### run

| Event                 | Payload                                             |
| --------------------- | --------------------------------------------------- |
| `run.started`         | `{ phase }`                                         |
| `run.finished`        | `{ outcome: "done" \| "aborted" \| "paused" }`      |
| `run.paused`          | `{ reason }`                                        |
| `run.resumed`         | `{}`                                                |
| `run.aborted`         | `{}`                                                |
| `run.branches`        | `{ branches: Record<repo, { branch, base }> }`      |
| `run.pause-requested` | `{ reason? }` — the command inbox asked for a pause |

### phase.changed

| Event           | Payload                                       |
| --------------- | --------------------------------------------- |
| `phase.changed` | `{ from: Phase \| null, to: Phase, reason? }` |

`Phase` is one of `intake`, `design`, `awaiting-approval`, `queued`, `implementing`, `reviewing`, `contracts`, `full-suite`, `closing`, `done`, `paused`, `aborted`.

A `phase.changed` away from `paused` also clears `pausedReason`, because the run file drops it when the phase moves on. `run.paused` remains the event that sets it.

### task

| Event              | Payload                                                                |
| ------------------ | ---------------------------------------------------------------------- |
| `task.queued`      | `{ task: TaskRef, attempt? }`                                          |
| `task.started`     | `{ task: TaskRef, attempt, base? }`                                    |
| `task.passed`      | `{ task: TaskRef, attempt? }`                                          |
| `task.failed`      | `{ task: TaskRef, reason, attempt? }`                                  |
| `task.retried`     | `{ task: TaskRef, attempt, reason?, error? }`                          |
| `task.blocked`     | `{ task: TaskRef, reason, attempt? }`                                  |
| `task.skipped`     | `{ task: TaskRef, reason? }`                                           |
| `task.merging`     | `{ task: TaskRef }`                                                    |
| `task.merged`      | `{ task: TaskRef, commit }`                                            |
| `task.conflict`    | `{ task: TaskRef, files: string[] }`                                   |
| `task.requeued`    | `{ task: TaskRef, reason }`                                            |
| `task.transient`   | `{ task: TaskRef, reason }`                                            |
| `task.interrupted` | `{ task: TaskRef }`                                                    |
| `task.waiting`     | `{ tasks: [{ id, reason }] }`                                          |
| `task.removed`     | `{ task: TaskRef, reason? }`                                           |
| `task.amended`     | `{ task: TaskRef, touches: string[], answer? }`                        |
| `task.rebased`     | `{ task: TaskRef, from, onto, outcome: "rebased" \| "reset", patch? }` |

`task.removed` drops the task from the replay. The run file deletes a review-fix task whose finding routes to `specFindings`. A stream without the removal would replay a phantom failed task.

`task.started.base` is the change-branch commit the attempt started on. `task.retried.error` is the error that caused the retry. `task.amended` lists only the `touches` globs that the operator added to the task. `task.rebased` records a task branch that the factory moves from one base to another: `outcome` is `rebased`, or `reset` when the factory discards stale work; in that case `patch` names the file that keeps it.

### gate

| Event           | Payload                                                                                 |
| --------------- | --------------------------------------------------------------------------------------- |
| `gate.planned`  | `{ gates: GateRef[], step?, stage? }`                                                   |
| `gate.started`  | `GateRef & { step? }`                                                                   |
| `gate.finished` | `{ name, type, status, durationMs, step?, outputRef? }`                                 |
| `gate.report`   | `{ passed, results: [{ name, type, status, durationMs }], durationMs?, step?, stage? }` |

`type` is `format`, `lint`, `types`, `test` or `testAffected`. `status` is `pass`, `fail`, `missing`, `skipped`, `not-check-only` or `timeout`.

`gate.finished` never carries the gate output: `outputRef` points at it in `.factory/logs/`. `gate.report.durationMs` is the elapsed wall clock of the whole gate run (`results[].durationMs` is one gate's own runtime). It is absent in streams that predate it, and the terminal falls back to the sum.

When `stage` is not the default, it names the run (`gates`, `gates after rebase`), so the terminal replays the same line it printed. `step` names the pipeline step the gates ran for (a task id or repo name). It is absent in older streams, where the terminal falls back to the latest `agent.*` or `install.*` step.

### gates.refreshed

| Event             | Payload                                   |
| ----------------- | ----------------------------------------- |
| `gates.refreshed` | `{ oldHash, newHash, changed: string[] }` |

The factory emits `gates.refreshed` when the resolved gate configuration changes during a run. It carries the hash before and after and the gates that differ.

### agent

| Event            | Payload                                                                          |
| ---------------- | -------------------------------------------------------------------------------- |
| `agent.started`  | `{ step, agent, model, label?, attempt? }`                                       |
| `agent.finished` | `{ step, role, outcome, durationMs, usage, sessionId, problem? }`                |
| `agent.activity` | `{ step, detail, kind, status?, usage? }` — tool and step detail for `--verbose` |
| `agent.retry`    | `{ step, reason? }`                                                              |

`outcome` is `succeeded`, `failed` or `interrupted`. `usage` is `{ input, output, reasoning, cacheRead, cacheWrite, cost }`. A `step-done` activity carries the turn's `usage`, so the heartbeat line keeps its token count and reaches the stream as a `heartbeat` event.

### install

| Event              | Payload                                |
| ------------------ | -------------------------------------- |
| `install.started`  | `{ step, repo, durationMs?, detail? }` |
| `install.finished` | `{ step, repo, durationMs?, detail? }` |
| `install.failed`   | `{ step, repo, durationMs?, detail? }` |

### artifact

| Event             | Payload                                                                                     |
| ----------------- | ------------------------------------------------------------------------------------------- |
| `artifact.synced` | `{ name, provider, providerHead, changed, consumers: [{ repo, changed, commit?, paths }] }` |
| `artifact.failed` | `{ name, provider, command, exitCode: number \| null, reason }`                             |
| `artifact.drift`  | `{ name, repo, paths: string[] }`                                                           |

`artifact.synced` records a cross-repo artifact that the factory builds in its provider and copies into each consumer. `changed` is false when the copy matched what the consumer already had. `artifact.failed` records a build or consumer step that exited non-zero (`exitCode` is `null` when the process did not exit normally). `artifact.drift` records a consumer whose copied files no longer match the provider's output.

### question

| Event               | Payload                               |
| ------------------- | ------------------------------------- |
| `question.raised`   | `{ step, question, status, answer? }` |
| `question.answered` | `{ step, question, status, answer? }` |

`status` is `pending`, `answered`, `skipped` or `unanswered`.

When a run exists (design or adopt) and a clarify prompt waits, the CLI records every question of the round in run state as `pending`. It rewrites both clarification files; `questions.md` renders a pending record as `_(awaiting answer)_`. It emits one `question.raised` with `status: "pending"` per question.

Settling replaces each pending record with its final `answered`, `skipped` or `unanswered` status. It emits the settled `question.raised` or `question.answered`, and leaves no `pending` record. `reduce` upserts `question.raised` by step and question, so a settled event updates the pending row in place instead of adding a duplicate.

Intake clarify runs before a run file or stream exists, so it emits no pending record or event. Its final records replay when the factory creates the run.

`pending` is additive: `PROTOCOL_VERSION` stays `1`. An older reader skips the pending line per the reader rule and still sees the settled `question.raised`.

A per-question timeout (`workflow.clarifyTimeoutMinutes`) settles the current and remaining questions as `unanswered`.

### approval

| Event                | Payload                              |
| -------------------- | ------------------------------------ |
| `approval.pending`   | `{ specHash, changeDir }`            |
| `approval.requested` | `{ specHash, specCommit }`           |
| `approval.granted`   | `{ approver, specHash, specCommit }` |

The design step emits `approval.pending` when it sets the phase to `awaiting-approval`. It carries no commit and no approver. `approval.requested` and `approval.granted` stay the only source for those.

### usage.delta

| Event         | Payload                                  |
| ------------- | ---------------------------------------- |
| `usage.delta` | `{ step, agent?, role?, model?, usage }` |

`role` is the agent role (`architect`, `implementer`, …) recorded from the agent call. Entries from older streams without `role` bucket by their agent id. Budget accounting counts both the ledger and `usage.delta` roles.

### budget

| Event             | Payload                                                                                                  |
| ----------------- | -------------------------------------------------------------------------------------------------------- |
| `budget.warning`  | `{ scope: "change" \| "task" \| "quick", limit: "tokens" \| "cost", spent, cap, warnAt?, step?, task? }` |
| `budget.exceeded` | `{ scope: "change" \| "task" \| "quick", limit: "tokens" \| "cost", spent, cap, step?, task? }`          |
| `budget.raised`   | `{ limit: "tokens" \| "cost", previousCap, cap? }`                                                       |

Budget events are emitted in `warn` and `enforce` modes. `budget.warning` fires once per scope and limit when spend reaches `tokens.budgets.warnAt` of a cap; repeated usage updates do not duplicate it. `budget.exceeded` is emitted when a change or task cap is exceeded; a change pause also emits `run.paused` with reason `budget` and the command exits with exit code 6 (a budget pause). `budget.raised` records `resume --raise-budget <tokens|cost>` lifting a change cap for the run only, with the previous cap; `--max-cost` sets a one-off cap. The common fields are bounded, so `truncated?` and `ref?` may appear as on other payloads.

Budget events are display-only for `reduce`: they add activity lines in the TUI and fields in `status`/`usage`, but they do not project into `RunSnapshot`. The protocol stays at `v: 1`; these event types are additive, and older readers skip an unknown type and continue.

### progress.line

| Event           | Payload           |
| --------------- | ----------------- |
| `progress.line` | `{ level, text }` |

`level` is `always` (the CLI shows it even with `--quiet`), `normal` (the CLI hides it with `--quiet`) or `verbose` (the CLI shows it only with `--verbose`). The event exists so the terminal rendering survives a move to event sinks. The same text a command printed before is now one event, and the terminal sink replays it through the existing renderer. It is also why the event stream is the single source for progress, not a second log. The `implement: N/N merged` summary is one `progress.line` at `always`.

### heartbeat

| Event       | Payload    |
| ----------- | ---------- |
| `heartbeat` | `{ text }` |

The renderer builds the line (one entry per running session, gate and install, with elapsed time and tokens). The stream carries it pre-rendered, once per heartbeat interval.

While a clarify prompt waits, the renderer reports the session as

```
  ? waiting for your answer (<step>, <n> question[s]) · <wait elapsed> · <question first line>
```

instead of under `running N`. The heartbeat excludes the waiting session from the `running` total. When no other session, gate or install is active, the heartbeat prints only the waiting line. Other active work still prints its `running N` line in the same heartbeat text.

The renderer collapses whitespace in the question's first line and caps it so the line stays within its 220-character limit. It repeats on every heartbeat so the question stays visible after earlier output has scrolled away. Waiting time pauses the session's elapsed time, and `agent.finished.durationMs` excludes it, so only actual agent work accumulates as agent duration.

### forge

| Event             | Payload                                                          |
| ----------------- | ---------------------------------------------------------------- |
| `forge.published` | `{ provider, repos: [{ repo, remote, branch, number?, url? }] }` |
| `forge.pr.opened` | `{ repo, number, url, draft, base? }`                            |
| `forge.pr.merged` | `{ repo, number, url, commit? }`                                 |

`publish` appends one `forge.published` with every published repo and one `forge.pr.opened` per pull request it created. A re-publish that only updates appends `forge.published` and no new `forge.pr.opened`. `forge sync` appends one `forge.pr.merged` per pull request newly seen merged. A dry run appends nothing.

`provider` is the configured `forge.provider`. The payloads carry no token. PR URLs are redacted like any other payload, so a URL that contains a secret is scrubbed before it is stored. The three types are additive: `PROTOCOL_VERSION` stays `1`, and an older reader skips them and continues.

## The 8 KiB cap and truncation references

The emitter serialises and measures a payload before it writes it. It does not store one over 8 KiB (8192 bytes) inline. It appends the full, already-redacted value to `.factory/logs/<runId>/`, and the event carries

```json
{
  "truncated": true,
  "ref": { "path": ".factory/logs/add-health/2026-11-17.jsonl", "offset": 0, "bytes": 41234 }
}
```

`path` is relative to the workspace. `offset` is the byte position of the value in that file. `bytes` is its length. The stored event line is therefore at most 8 KiB plus the envelope. The schema only carries the marker; the emitter in core enforces the cap.

## Redaction

The emitter redacts every payload before it measures, caps and writes it, with the log rules (`redact` and `secretEnvValues` in `packages/core/src/logs/redact.ts`). No token, credential, environment value or full tool, gate or agent output enters the event log. `gate.finished` carries an `outputRef` reference, never the output itself. The cap stores the redacted value, so following a `ref` does not expose what redaction removed.

## The single writer

Only the process driving the run, or the direct answer path when no driver owns it, appends events. The plugin, readers, `status --watch`, `events` and the `Factory` read methods never write. There is no daemon, socket or message bus: the JSONL file is the stream. Each writer's emitter seeds `seq` from the last complete line.

## Reader semantics

`readEvents(root, runId, { fromSeq })` returns `{ events, missing, skipped }`:
- `fromSeq` is inclusive and defaults to `1`.
- A missing file is an empty result, not an error.
- The reader ignores a trailing partial line.
- `missing` lists sequence numbers expected but absent; duplicates are not gaps.
- `skipped` lists complete lines that did not parse, failed the envelope, or named an unknown type, with their 1-based line numbers. The rest of the stream still returns.

`tailEvents(root, runId, { fromSeq, signal })` is an async iterator over `{ kind: "event" }`, `{ kind: "raw", text, reason, seq? }` and `{ kind: "gap", missing }` items. `tailEvents` yields a stored line that is malformed, has a bad envelope or names an unknown type as `raw` rather than dropping it, so a follower prints what a replay prints.

It watches `.factory/events` with `fs.watch` and also polls, so a change the watch coalesces or drops still arrives within the poll period. It emits a gap marker whenever a sequence number is absent, and completes without error when the abort signal fires.

## The command inbox

Commands that have no existing on-disk path arrive as files in `.factory/commands/<runId>/`. Each file is a JSON `Command` (from `packages/protocol/src/command.ts`), and the factory validates the file before it applies the command. Only `answer`, `pause` and `reword` apply here.

`approve`, `abort`, `retry` and `resume` keep their existing files and state paths, and the inbox rejects them with a pointer to the command that does own them. A `reword` applies the same rules as `loomwright reword`, so it cannot change task ids, deps or `touches`.

On failure, the command reports the error, removes the file and leaves the run usable.

An `answer` uses the inbox only while a live driver owns the run: the active lock names that run and `driverAlive` is true. With no live driver, the writing process writes the answer directly, so it is persisted immediately instead of leaving a file for a later reader.

The process takes the run's state lock and re-checks liveness there. It marks the matching clarification answered, or it appends the unrecorded-question fallback at step `answer`. It appends exactly one `question.answered`. It rewrites both `.factory/clarifications/<id>.md` and the change's `questions.md`. When the run has a `draft`, it rewrites the draft's copy.

It leaves no `answer` file behind and removes a stale file for the same question, so a later driver cannot apply an outdated answer.

A run id whose run file does not exist is the one exception: that missing-run case keeps the inbox write and leaves the file for a later process. When the log was empty, that first write also appends `run.started`.

The state change, the fallback and the file rewrite are one shared function, so the driver and the direct path apply an answer the same way. The direct path does not load the install config or the install marker. An already-answered record is a no-op: it appends no second `question.answered` and keeps the recorded text.

While a clarify prompt waits with a live driver, the driver polls the inbox and consumes an `answer` whose question matches a pending clarification of the waiting round. It applies the answer through the same shared answer path.

Answering the current question closes the prompt. The factory records an answer for a later pending question of the round and skips it when its turn comes. The factory removes the command file.

The driver leaves other commands (`pause`, `reword`), invalid files and answers naming no pending question for `consumeCommands` at the next safe point.

If Ctrl-C interrupts a wait tied to a change, the CLI prints `answer in loomwright tui (Q), then loomwright resume <id>` instead of the generic interrupt message.

`pause` stays an inbox request consumed at a safe point.

The driver consumes the inbox at a safe point:
- at the top of each pipeline step, before the next phase work starts;
- again after a phase step, before the driver stops or hands over to the next step.

The second drain applies a reword that the operator queued while `implementing` ran, before that step's pause. The run then does not stop with a reword still waiting.

A writer creates a temp file and renames it into place, so a reader never sees a partial file. A reader only applies complete `*.json` files.

The factory removes a consumed file only after it persists the effect, so a crash before that point re-delivers the command. The factory reports a file that does not parse or names another run and leaves it unapplied.

The direct path re-checks liveness under the run lock, but a driver can still claim the lock between that re-check and the event append. The answer stays correct in the run file and the clarification files.

Each writer seeds its counter from the last complete line, so in the worst case the two writers allocate the same `seq`. The state is still correct.

A stored read keeps both lines and reports no gap. A live follower (`events --follow`, `status --watch`) drops the late duplicate instead of emitting a gap marker. That residual is the price of writing without a daemon.

## The two consumers

`loomwright events <runId> --json` prints the stored JSONL verbatim: one stored line per line, no wrapper, sort or reformatting. The default output is already that canonical JSONL, so `--json` is only the explicit spelling. `--follow` keeps printing. `--from <n>` starts at a sequence number. The command reports a corrupt line on stderr while the rest still prints.

`loomwright status <runId> --watch` reprints its frame after each event, with an idle heartbeat and a polling fallback, until Ctrl-C. Both read; neither writes the stream.

## The retention rule

The factory keeps the event log with `.factory/logs/<id>`. `land` keeps it, like the reports, usage and logs it already keeps. There is no separate retention knob. A future `clean` command deletes it together with the logs it belongs to.

## The additive evolution checklist

The protocol evolves additively. A release may, without a version bump:
- add an event type;
- add an optional field to an existing event;
- add an optional field to an existing payload;
- add an enum value to a payload, as `pending` did for the question status, when older readers skip a payload they cannot validate and the new value adds no meaning to an existing one.

`forge.published`, `forge.pr.opened` and `forge.pr.merged` are additive event types. They do not bump `PROTOCOL_VERSION`.

A release must bump `PROTOCOL_VERSION` and the envelope `v` to:
- remove or rename an event type or a field;
- change an existing field's meaning;
- make an optional field required.

Consumers ignore an unknown `type` and unknown optional fields. A reader validates the envelope of every line, skips a line whose type is unknown or whose payload does not validate, and continues with the rest rather than failing the stream.

## Parity and the projection boundary

`RunSnapshot` (from `packages/protocol/src/snapshot.ts`) is a projection of the stream, not a mirror of `.factory/runs/<id>.json`.

Replaying every event rebuilds exactly these fields: `phase`, `pausedReason`, `abortRequested`, `branches`, each task's `status` and `attempt`, `questions`, `approval`, `pendingApproval` (which `approval.granted` clears), and `usage` (which must equal the `.factory/usage/<id>.json` ledger, not the sum of `agent.finished.usage`).

A parity check compares those fields at checkpoints, except `pendingApproval`: the run file has no equivalent for it. The snapshot question status includes `pending`. `reduce` upserts `question.raised` by step and question, so it updates a pending row in place and parity holds while a record is pending.

Handoffs, context-pack paths and review bookkeeping are not replayable. The run file also keeps `draft`, `serialOwner`, `graphSeq`, `reviewed`, `reReview`, `specFindings`, pointer and archive data, `reportPath`, `artifacts`, `toolVersions` and the task fields `answers`, `base` and `gapRounds`, and none of it is in the snapshot. A consumer that needs one of those reads the run file; it cannot rebuild it from events.
