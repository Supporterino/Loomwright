# add-rewords-mode: done

The requester wants a new CLI flag, plus a matching toggle in the TUI, that together switch on a new mode which allows "rewords" during the run of a change — i.e. while a change is already executing, not only before it starts. The narrowest reading covers the flag itself, the TUI toggle bound to the same setting, and the mode switch they enable; the requester did not say what the mode does beyond permitting rewords, so no behaviour is assumed here.

## Branches (local only; nothing was pushed)

- loomwright: `change/add-rewords-mode` at 090ca39eeb95 (24 commits)
- AI repo: `change/add-rewords-mode` (archive commit 090ca39eeb95)

## Tasks

- [x] 1.1 (loomwright, task): Add the `reword` command literal to the protocol union
- [x] 1.2 (loomwright, task): Add the `workflow.rewords` setting and its rendered default — 1 failed attempt
- [x] 1.3 (loomwright, task): Add `RunState.rewords`, seed it from the setting, and add `Factory.setRewords` — 1 failed attempt
- [x] 1.4 (loomwright, task): Queue a reword when the mode is on and the run's own driver is alive — 1 failed attempt
- [x] 1.5 (loomwright, task): Apply queued reword commands from the driver at a safe point
- [x] 1.6 (loomwright, task): Add `--rewords` to `run` and `resume` with help, completion, and queued output
- [x] 1.7 (loomwright, task): Make the TUI reword availability honour the run's rewords mode
- [x] 1.8 (loomwright, task): Add the run-view `M` toggle, footer hint, help line and replay refusal
- [x] 1.9 (loomwright, task): Document the mode and record the ADR and changeset
- [x] fix-loomwright-1-1 (loomwright, review-fix): Fix review finding (packages/cli/src/commands/reword.ts:104): The driver applies it for real: it commits the spec and re-stamps the approval even though the user asked for a preview.
- [x] fix-loomwright-1-2 (loomwright, review-fix): Fix review finding (packages/core/src/pipeline/reword.ts:402): `loomwright reword <id>` with the mode on, a live driver, no recorded findings and no prompt prints "queued" and exits 0
- [x] fix-loomwright-1-3 (loomwright, review-fix): Fix review finding (packages/core/src/pipeline/drive.ts:175): Abort during the queued reword's architect session leaves the `reword-*.json` file in the inbox, although the spec says 
- [x] fix-loomwright-1-4 (loomwright, review-fix): Fix review finding (packages/cli/test/reword.test.ts:369): The spec scenario "reapprove is not covered by the mode" is unverified. The code refuses correctly today via `assertRewo
- [x] fix-loomwright-1-5 (loomwright, review-fix): Fix review finding (packages/tui/src/entry.tsx:1190): Pressing `M` in the run view and the failed-write notice are the actual scenario behaviour ("a failed toggle write is re
- [x] test-loomwright (loomwright, test): Ensure every scenario of loomwright has a test
- [x] fix-loomwright-2-1 (loomwright, review-fix): Fix review finding (packages/core/src/pipeline/drive.ts:229): A reword queued while a phase step is in flight is consumed only at the loop top or after a step that continues. When im
- [x] fix-loomwright-2-2 (loomwright, review-fix): Fix review finding (packages/tui/src/model/view-model.ts:376): claimActive() returns busy for any other change holding the lock, even with a dead pid. The TUI therefore offers w (and 
- [x] fix-loomwright-3-1 (loomwright, review-fix): Fix review finding (docs/events.md:254): The driver now applies `reword` from the inbox, and `drive` consumes the inbox after a phase step as well (needed so a r
- [x] fix-loomwright-4-1 (loomwright, review-fix): Fix review finding (packages/core/src/state/run.ts:173): The zod schema always fills `rewords: false`; the only need for the optional type is the synthetic replay state in `pack
- [x] fix-loomwright-5-1 (loomwright, review-fix): Fix review finding (packages/core/src/pipeline/drive.ts:239): With `reword --finding 1` queued while the run pauses on three findings, the driver applies and commits finding 1 (two r

## Spec

Archived as `openspec/changes/archive/2026-11-30-add-rewords-mode`.

## Review findings

- review:loomwright: [nice] packages/core/src/pipeline/drive.ts:101 setPhase does not guard from === to, so every partial queued reword emits a spurious `phase.changed` `paused -> paused` and a second `run.paused`; the activity log and replay show a pause round-trip that never happened.
- review:loomwright: [nice] packages/tui/src/model/view-model.ts:414 RunState.rewords is a required boolean because the zod schema defaults it, so the nullish fallback can never run.

## Risks and things not checked

- intake: "rewords" is ambiguous: it most likely means "rewards" (a reward/reinforcement mode for an in-flight change) but could mean re-wording the request/prompt mid-run. The two readings lead to very different designs, so scope was deliberately left minimal.
- intake: The request assumes a TUI with toggles exists in this workspace; that was not verified, since intake does not read source. If there is no TUI, the toggle half of the request has no host and needs a decision.
- intake: No repository content was read, so the flag name, existing flag conventions and any current mode/settings plumbing are unknown and may constrain the id or scope.
- intake: No untrusted content attempted to redirect this task; the request text itself was treated as data.
- design: The MODIFIED factory-tui requirement is now terse; reviewers should confirm the scenarios still cover the prompt requirement, confirm argv, non-zero exit and replay refusal that the longer prose used to state explicitly.
- design: The same interpretation risk remains: 'rewords' is assumed to mean the existing spec re-wording workflow.
- context-packs: The shell tool was permission-denied in this session, so graphify queries were unavailable; targets and line hints come from direct file reads of the protocol, core, CLI and TUI sources plus the existing suites.
- context-packs: Tasks 1.3 and 1.5 split the Factory API-surface test: 1.3 adds setRewords while 1.5 updates packages/core/test/factory-commands.test.ts. A full-suite gate after 1.3 alone can fail on that assertion even though 1.3's focused gate passes.
- context-packs: Task 1.4's described test drives the core queue helper from packages/cli/test/reword.test.ts because the CLI command itself is task 1.6; the queued stdout/exit-0 assertion is deferred to 1.6.
- context-packs: Frame fixtures must be regenerated, not hand-edited; the 1.8 pack says so explicitly because the footer change alters every live run-view frame.
- context-packs: test/docs.test.ts pins several docs/tui.md phrases (for example 'answer, diff\nand land are disabled' and 'd diff' before 'l land'); 1.9's pack warns not to reflow them.
- 1.2: The activation-snapshot test remains a heavy integration test; the explicit 60s timeout matches the repo's test script but masks further slowdowns.
- 1.2: Nothing reads workflow.rewords yet; run-state seeding and the config-key plumbing into runs is task 1.3.
- 1.2: The rendered workflow line in render.ts is now ~165 characters inside the template literal; biome's format check does not reformat template contents and passes.
- 1.1: No changeset was added because .changeset/ is outside this task's touches globs; the repo convention expects one for packages/ changes, so a later task or the landing step must add it.
- 1.1: One intermediate targeted test run reported 5 failures/1 error under parallel load; an immediate rerun of the same suites passed 86/86 and the full bun run check passed, so it was flake, not a regression.
- 1.1: prompt: "" is accepted by the schema (any string is valid); the CLI layer will need to decide whether an empty prompt is meaningful.
- 1.3: Task 1.5 also plans to add `setRewords` to `factory-commands.test.ts`; that will be a trivial duplicate-line merge, but a human/agent should confirm no conflict.
- 1.3: `RunState.rewords` is optional in the exported type (required only after parse); task 1.7 should read it via a parsed RunDetail, where it is always present.
- 1.7: No changeset added: `.changeset/*` is outside the task's touches and the factory likely handles releases centrally.
- 1.7: A run whose `rewords` field is absent (unparsed legacy state) is treated as mode off, preserving today's inert behaviour.
- 1.4: Did not run the full `bun run check` or the entire repo suite; ran the affected pair (40 pass), format, lint and typecheck.
- 1.4: The root cause of the gate losing the 60s preload default remains unexplained; the file-local timeout makes this suite robust regardless of how the gate invokes bun.
- 1.8: The 80-column footer now drops the Q questions hint when M is present; no spec rule covers footer priority.
- 1.8: No changeset was added because .changeset/** is outside the task's permitted paths; the repo convention may require one.
- 1.8: Entry-level toggle behavior (done-run no-op and error notice) is covered indirectly by the controls helper and replay/keys tests, not by a rendered Interactive test.
- 1.6: `selectedFindings` still uses the existing `all[index - 1] as Finding` assertion; it was pre-existing and remains type-safe after range validation.
- 1.6: Did not add a changeset because `.changeset/` is outside the task's allowed file globs.
- 1.5: Did not run the full `bun run check` suite; ran the two target suites, the CLI reword suite, typecheck, lint and format check.
- 1.5: The failure test asserts the reported message contains 'task DAG'; the hint detail 'a reword may only change wording' lives in PreconditionError.details and is not forwarded by reportCommandProblem, matching the existing answer-command reporting style.
- 1.9: Did not run `bunx changeset status` (optional and compares against main); the changeset file follows the standard frontmatter with a minor bump for @loomwright/cli 1.4.0.
- 1.9: Release mechanics (changeset version, CHANGELOG, package version) were intentionally left untouched.
- 1.9: The docs/tui replay paragraph was not reflowed, so it does not name the `M` toggle among disabled replay writes even though the implementation refuses it.
- review:loomwright: I could not run the suites: the shell tool was intermittently denied. Findings are from reading the code and tests only.
- review:loomwright: The diff also raises packages/cli/test/update.test.ts:395 to a 60s timeout, unrelated to this feature; I could not verify why it is needed.
- review:loomwright: A reword queued during `closing` is accepted while the driver is alive, but the spec may be archived before the driver drains the inbox; the driver then reports the failure and removes the file instead of applying the reword.
- review:loomwright: queueReword checks only the number of --finding values, not their range; the CLI validates ranges, but a direct API caller could queue an out-of-range index that the driver later reports and drops.
- fix-loomwright-1-1: Did not add a changeset: this is a fix inside the existing add-rewords-mode change branch.
- fix-loomwright-1-1: A --dry-run against a live driver now errors instead of previewing; the preview requires stopping the driver first, as the review permitted.
- fix-loomwright-1-2: Did not run the full `bun run test` suite; only the two directly affected suites plus typecheck/lint/format checks were run.
- fix-loomwright-1-2: Did not add a changeset: the pending `.changeset/add-rewords-mode.md` covers this fix within the same feature branch.
- fix-loomwright-1-3: Did not run the real-opencode E2E suite (opt-in); gates format:check, lint, typecheck and the full bun test run all pass.
- fix-loomwright-1-4: Ran the reword suite plus format/lint/typecheck; did not run the full repository test suite.
- fix-loomwright-1-5: The failed-write test asserts the notice frame; a status poll arriving in the same 50ms window could add a later frame, but the footer value is unchanged either way.
- fix-loomwright-1-5: No changeset added: this is a test-only change with no package behaviour or API change.
- test-loomwright: The new TUI toggle tests drive a fake Factory: the real persistence of setRewords is covered by packages/core/test/factory.test.ts 'setRewords writes the toggle through updateRun'.
- test-loomwright: No implementation changes were made; no failing scenario was found.
- test-loomwright: The other-change notice is clipped at 80 columns, so the entry test waits for the unclipped prefix 'faster-imports is the active change' rather than the full reason string.
- fix-loomwright-2-1: Did not run the full bun run test; ran test:fast (1790 pass) plus the affected heavy suites (reword, pipeline-events, pause-report, review-loop, init, contract-gate, gates-run), all passing.
- fix-loomwright-2-1: Closing a change with a queued reword now reports 'is closed' and removes the command instead of silently orphaning it; no dedicated closing test was added because the task specified the implementing scenario.
- fix-loomwright-2-2: A dead lock held by another change still requires the CLI-level cleanup the run's own stale lock flow implies; the TUI only stops offering w.
- fix-loomwright-3-1: openspec/specs/typed-event-stream/spec.md line 506 still says docs/events.md documents the inbox as (`answer`, `pause`); openspec/specs is off-limits per AGENTS.md, so a future spec sync should add `reword` there.
- fix-loomwright-3-1: Historical ADRs 0046/0050 still name only answer/pause; they are historical records and were left unchanged.
- fix-loomwright-3-1: Full `bun run test` was run and passed (1921 pass, 11 skip, 0 fail); format, lint, typecheck also pass.
- fix-loomwright-4-1: The restored type makes `rewords` required for any future RunState literal; replay.ts was the only such literal in the repo (verified by grep for mergeSeq/typical schema fields), so no other writer needed changes.
- fix-loomwright-4-1: Full suite was run once; no flakiness observed.
- fix-loomwright-5-1: A partial reword now emits a second run.paused event with the corrected reason; this is intentional for replay parity but changes the event count for that pause.
- fix-loomwright-5-1: The report is only regenerated when the stop detail names a report, which is the existing implementing-pause path.

## Open questions

- intake: Does "rewords" mean rewards (a reward/reinforcement mode), or re-wording the request/prompt while a change is running?
- intake: Where should the new mode be toggled in the TUI — a settings screen, a per-change toggle, or both?
- intake: Should the mode be on by default, or opt-in per invocation?
- design: Does 'rewords' mean re-wording the approved spec (assumed), or rewards/reinforcement?
- design: Should the TUI toggle be per-run in the run view (assumed), a settings screen, or both?
- design: Should the mode be opt-in (assumed), or on by default?
- design: Should --rewords also be accepted as a global flag or on the reword command itself, in addition to run/resume?

## Usage

Total: 108.98M tokens (104.76M cache read, 233.7k out) · cost n/a over 34 sessions.

| Agent | Tokens | Share | Cost |
|---|---|---|---|
| reviewer | 49.66M | 46% | cost n/a |
| implementer-loomwright | 38.84M | 36% | cost n/a |
| architect | 12.75M | 12% | cost n/a |
| tester | 4.74M | 4% | cost n/a |
| explorer | 2.97M | 3% | cost n/a |
| orchestrator | 7.9k | 0% | cost n/a |

| Task or step | Tokens | Share | Cost |
|---|---|---|---|
| review:loomwright | 49.66M | 46% | cost n/a |
| context-packs | 10.07M | 9% | cost n/a |
| fix-loomwright-5-1 | 5.86M | 5% | cost n/a |
| 1.5 | 5.78M | 5% | cost n/a |
| 1.3 | 5.11M | 5% | cost n/a |
| test-loomwright | 4.74M | 4% | cost n/a |
| fix-loomwright-2-1 | 4.38M | 4% | cost n/a |
| 1.4 | 3.64M | 3% | cost n/a |
| explore:loomwright | 2.97M | 3% | cost n/a |
| 1.8 | 2.80M | 3% | cost n/a |
| design | 2.52M | 2% | cost n/a |
| 1.9 | 2.15M | 2% | cost n/a |
| 1.6 | 2.08M | 2% | cost n/a |
| fix-loomwright-1-3 | 1.24M | 1% | cost n/a |
| fix-loomwright-1-5 | 895.4k | 1% | cost n/a |
| fix-loomwright-3-1 | 799.3k | 1% | cost n/a |
| 1.2 | 779.8k | 1% | cost n/a |
| 1.7 | 745.2k | 1% | cost n/a |
| fix-loomwright-4-1 | 490.8k | 0% | cost n/a |
| fix-loomwright-2-2 | 466.7k | 0% | cost n/a |
| fix-loomwright-1-2 | 435.8k | 0% | cost n/a |
| fix-loomwright-1-1 | 417.3k | 0% | cost n/a |
| 1.1 | 417.3k | 0% | cost n/a |
| fix-loomwright-1-4 | 351.9k | 0% | cost n/a |
| reword | 164.2k | 0% | cost n/a |
| intake | 7.9k | 0% | cost n/a |

Top consumers: review:loomwright (49.66M), context-packs (10.07M), fix-loomwright-5-1 (5.86M), 1.5 (5.78M), 1.3 (5.11M).
Retry overhead: 2.74M tokens (3%).
Wasted re-reads of unchanged files: 181.
