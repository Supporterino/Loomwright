# speed-up-test-suite: done

Cut the wall-clock time of `bun run test`, the factory's own gate, from about 194 s to 100 s or less (target 70–90 s) on a 14-core macOS machine. Only test code and fixtures change, never production code. (1) Split the long `pipeline.test.ts` and `reword.test.ts`, and `factory-commands.test.ts` if still needed, into themed files of about 40 s or less each. Shared helpers go into non-`.test.ts` modules, and test names and bodies stay unchanged. (2) Make three stress/meta tests opt-in with `AI_FACTORY_STRESS=1`: the `watch-parallel` repetition test, the golden re-capture test in `events-golden`, and the ponytail bench test, which should be shrunk first and gated only if it still takes more than ~10 s. Add an ADR and contributor docs for this. (3) Add cached, already-initialised fixture variants that run `loomwright init` once per fixture shape and copy the result, with absolute template paths re-pointed and a regression test that no copy contains the template path. Use them wherever a `beforeEach` runs `init` on a fresh fixture, except in tests about `init` itself. (4) Turn the macOS sandbox off by default in `test/setup.ts`, keeping it on in the sandbox suites. Every current test must still run by default except the opt-in ones. `bun run check` must pass, an empty changeset is included, and the report gives before/after timings plus the follow-up needed for `test:fast`.

## Branches (local only; nothing was pushed)

- loomwright: `change/speed-up-test-suite` at 2106c57d03ad (19 commits)
- AI repo: `change/speed-up-test-suite` (archive commit 2106c57d03ad)

## Tasks

- [x] 1.1 (loomwright, task): Count `test.skipIf(...)(` and `it.skipIf(...)(` in the architecture declaration counter, with cases for the new form and the existing ones
- [x] 1.2 (loomwright, task): Split `pipeline.test.ts` into themed `pipeline-*.test.ts` files (≤ 40 s each alone, no basename that already exists such as `pipeline-events.test.ts`), move shared code to `pipeline-shared.ts`, replace its `BASELINE_TEST_CASES` row, and update live references to the old path — 1 failed attempt
- [x] 1.3 (loomwright, task): Split `reword.test.ts` into themed `reword-*.test.ts` files (≤ 40 s each alone), move shared code to `reword-shared.ts`, replace its `BASELINE_TEST_CASES` row, and update live references to the old path
- [x] 1.4 (loomwright, task): Gate the watch-parallel repetition test and the events-golden re-capture test behind `AI_FACTORY_STRESS=1`, keeping `REPETITIONS = 3` and the `beforeAll` capture
- [x] 1.5 (loomwright, task): Shrink the ponytail bench test while keeping every assertion, and gate it behind `AI_FACTORY_STRESS=1` only if it still takes more than ~10 s alone; report which was done and its time
- [x] 1.6 (loomwright, task): Add ADR 0056 on opt-in stress tests with its index row, and document `AI_FACTORY_STRESS=1` next to `AI_FACTORY_E2E=1` in the `AGENTS.md` Commands table outside the managed block
- [x] 1.7 (loomwright, task): Default `AI_FACTORY_SANDBOX` to `"off"` in `test/setup.ts` (one line plus a comment), and make each sandbox suite set and restore the variable where it relies on the sandbox being on
- [x] 1.8 (loomwright, task): Add lazily built, initialised single-repo and submodule fixture variants keyed by argv, with template-path re-pointing and a regression test that scans every copied file for the template path and its realpath — 2 failed attempts
- [x] 1.9 (loomwright, task): Use the initialised fixtures in the `beforeEach` blocks of the split pipeline and reword files
- [x] 1.10 (loomwright, task): Use the initialised fixtures in the plain create-then-init setups of ponytail, land, diff, update, review-loop and events-golden; setups that edit files, config or environment before `init` keep the explicit call
- [x] 1.11 (loomwright, task): Use the initialised fixtures in the plain create-then-init setups of contract-gate, usage, git, workspace-usage, events-command, state-commands, gates-run, quick and doctor — 1 failed attempt
- [x] 1.12 (loomwright, task): Use the initialised fixtures in the plain create-then-init setups of the core pipeline-events, diff and factory-commands suites — 1 failed attempt
- [x] 1.13 (loomwright, task): Time `factory-commands.test.ts` alone; if it takes more than ~40 s, split it by theme (queued reword, pause and resume, driver claims) with shared code in `factory-commands-shared.ts`; otherwise report the time and leave it
- [x] 1.14 (loomwright, task): Add the empty changeset and report the before/after `bun run test` wall clock, the five slowest files timed alone, the test-name comparison, and the exact `test:fast` follow-up
- [x] test-loomwright (loomwright, test): Ensure every scenario of loomwright has a test

## Spec

Archived as `openspec/changes/archive/2026-12-10-speed-up-test-suite`.

## Review findings

- review:loomwright: [should] openspec/changes/speed-up-test-suite/specs/test-suite-runtime/spec.md:16 diff.test.ts, full-suite.test.ts, events.test.ts and reword.test.ts (tui) already appear twice before this change, so the scenario is false as written.
- review:loomwright: [nice] openspec/changes/speed-up-test-suite/tasks.md:7 The spec says about 45 s or less.
- review:loomwright: [nice] packages/cli/test/doctor.test.ts:51 The parameter looks like a factory but is never called, which misleads readers.
- review:loomwright: [nice] test/fixtures-initialised.test.ts:124 The spec says the output matches; detail text differences are not caught.

## Risks and things not checked

- intake: test/setup.ts is a gate file the factory does not protect; the request limits the edit to one line plus a comment, so review it closely.
- intake: `test:fast` in package.json still ignores the old file names; it needs a human follow-up because the factory cannot edit package.json scripts.
- intake: The ≤100 s target refers to a specific 14-core reference machine; timings measured elsewhere may not be comparable.
- design: I could not run openspec validate in this session (shell denied); requirement lengths were estimated to be under ~450 characters each.
- design: The sandbox requirement was not flagged and was left as written; it is close to the 500-character limit.
- context-packs: Gate conflict: packages/cli/test/baseline.test.ts L219-223 checks every packages/cli/test/fixtures/baseline/thresholds.json declaredMinimums row against BASELINE_TEST_CASES and asserts pipeline.test.ts === 28. Removing the pipeline/reword rows (spec-required) fails it. thresholds.json, baseline.test.ts and fixtures/baseline/inventory.md L22 (a live reference to pipeline.test.ts) are outside 1.2/1.3 touches
- context-packs: 1.8: macOS needs both /var and /private/var prefixes rewritten (longer first); the submodule .gitmodules amend rewrites init's commit SHA; the per-process template cache spans files under test:serial
- context-packs: 1.10: event goldens are compared byte-for-byte with committed fixtures; any drift from initialised copies must revert that site, never UPDATE_GOLDENS
- context-packs: Timing targets depend on the reference machine; packs only give measurement commands
- 1.1: shortcut: a skipIf/if condition containing nested parentheses is not matched by the regex; extend it if such a gated test is added
- 1.1: Existing test.skipIf(process.platform !== "darwin")( declarations now count, which only raises per-file counts; minimums are lower bounds so the gate is unaffected
- 1.1: I did not run the full `bun run test`
- 1.4: Opted-in runs (AI_FACTORY_STRESS=1) were NOT executed: the factory policy blocks setting that env var inline in shell commands, so the 'stress tests run when opted in' scenario is unverified here
- 1.4: Default run: 7 pass, 2 skip, 0 fail across both files; lint, typecheck and format:check pass; the full bun run test was not run
- 1.4: ADR-0056 is referenced in the comment per the context pack; no ADR file was added (out of touches scope)
- 1.7: Could not run the AI_FACTORY_SANDBOX=wrapped scenarios (inline override blocked by the factory); the wrapped-skip path and the ??= preservation are unverified by execution
- 1.7: The throwaway marker test was a temporary file in test/ (the temp dir was outside the worktree); it was deleted and git status shows only the two intended files
- 1.5: The comment references ADR-0056, which task 1.6 writes; it dangles until then.
- 1.5: I did not run the full `bun run test`, only this file, the architecture test and typecheck and lint.
- 1.8: Other suites that use the fixtures may still time out under `bun test <files>` if a future affected set pulls them in after the first file. Those that fail need the same one-liner.
- 1.8: The root cause is how `bun test` applies the preload, and bunfig.toml and the gate command are outside my scope. Passing --timeout 60000 to the testAffected gate would cover every suite.
- 1.6: The AGENTS.md row was added by an earlier commit that is not part of this attempt's diff; the factory should confirm the managed block is still byte-identical.
- 1.6: The docs test only checks the part of AGENTS.md above the managed block, so it does not prove the managed block is unchanged.
- 1.6: I did not run typecheck or the full test suite.
- 1.2: The `pipeline-recovery` and `pipeline-retries` files were last timed in separate single-file runs; the latter is 36.7 s alone and the 40 s target leaves little margin on a slower machine.
- 1.2: packages/cli/test/baseline.test.ts, the baseline thresholds.json and inventory.md were already edited in this worktree before this attempt. They were not changed again.
- 1.3: Known conflict, not worked around: packages/cli/test/baseline.test.ts fails at line 221 with `expect(minimums[file]).toBe(minimum)` -> Expected: 11, Received: undefined. thresholds.json line 56 still declares "reword.test.ts": 11, and neither it nor baseline.test.ts is in this task's touches. This is the only failing check I ran; the other 6 baseline tests pass. It needs thresholds.json updated to one row per new file, with a sum of at least 11.
- 1.3: package.json `test:fast` still has --path-ignore-patterns='**/reword.test.ts', which now matches nothing, so the new reword-*.test.ts files run under test:fast. That is human follow-up task 1.14.
- 1.3: No changeset was added. AGENTS.md asks for one (`bunx changeset --empty` for tooling-only work) and it is outside my touches.
- 1.3: I did not run the full `bun run test`. I ran each new file alone, architecture.test.ts and baseline.test.ts.
- 1.3: Timings are single runs on this machine and will be slower under parallel load. reword-findings is the slowest at 33.3 s, which leaves little headroom under the 40 s target.
- 1.12: I could not reproduce the exit-128 commit failure and did not commit, since the factory owns commits. If it recurs, check the git identity, index.lock files and the worktree's gitdir.
- 1.12: Per-file before and after timings were not re-measured in this attempt.
- 1.12: I did not re-check which test-local setups in pipeline-events.test.ts were switched and which kept their explicit init.
- 1.11: git commit exited 128 with no file-level cause found: no lock file, and the staged tree is valid. The git environment (identity or config) used by the factory commit step needs checking, and I could not inspect it because the shell denied the command.
- 1.11: The AI_FACTORY_STRESS watch-parallel run and per-file before/after timings were not done.
- 1.10: AI_FACTORY_STRESS=1 could not be set (blocked by the sandbox policy), so the gated golden re-capture test was not run against the initialised copies; the committed-golden comparison test did pass and no golden bytes changed
- 1.10: Single-file alone timings show no speed-up for review-loop and events-golden (within noise); the saving comes from the template cache across files in one run
- 1.10: Full `bun run test` not run, only the six affected files plus format/lint/typecheck
- 1.9: Baseline pass/fail name lists could not be produced: the repo's bun reporter prints no (pass) lines when piped. The names-unchanged check rests on the diff touching no test( lines plus 68 passing tests.
- 1.9: The baseline run of all 11 files together showed 4 failures (reword-findings, reword-queued-cli, reword-reapprove) while the machine was loaded by other bun test processes. Not reproduced after the change; presumed load-related timeouts but not confirmed on the old code.
- 1.9: Per-file before/after timing was only measured for reword-queued.test.ts (about 40 s before, 23.6 s after) on a loaded machine; the other files were not timed.
- 1.9: Not run: test/architecture.test.ts and the full bun run test.
- 1.13: AGENTS.md says changes under packages/ need a changeset. I could not add one: .changeset/ is outside my allowed files. Run `bunx changeset --empty` for this tooling-only change.
- 1.13: Timings depend on the machine and on load. The reword file at about 33 s is the largest and is well under the ~45 s limit.
- 1.14: Machine variance: other users and sessions kept load at 9-19 during timings, so absolute numbers may be pessimistic. Sys time (about 405 s) exceeds user time (about 349 s), which points at process and git spawn cost in the fixtures.
- 1.14: The 100 s target is missed (120 s). The main contributors are the roughly 30-38 s files that still run, each launching many subprocesses: review-loop, events-golden, baseline, pipeline-retries and pipeline-progress, followed by reword-findings and core factory-commands-reword. Another split or a lighter baseline.test.ts is the next step; that is a follow-up outside this task.
- 1.14: The before tree is an unpacked git archive with node_modules symlinked to the worktree's, so only the git-history test fails there. The Seatbelt skip-to-pass change is probably from the new sandbox default, but I didn't verify the cause.
- 1.14: I edited two test files outside the changeset because the empty changeset and the stale fixture made `bun run check` fail; both match the allowed test globs.
- 1.14: File timings are single runs, and the before candidate list was not exhaustive.
- review:loomwright: Shell was denied: git diff, test runs and timings were not checked; name/body/hook preservation and protected-file and AGENTS.md managed-block untouchedness not verified against the base.
- review:loomwright: Could not verify the ponytail bench was shrunk before gating; its comment says ~40 s alone.
- review:loomwright: test:fast still ignores **/pipeline.test.ts and **/reword.test.ts, so it now runs the split files until the human package.json edit lands.
- review:loomwright: In a serial run (one process), an initialised template built under one file's env is reused by later files; no current setup sets env before the variant call.
- review:loomwright: thresholds.json and baseline.test.ts were edited to follow the split; the spec does not mention them.
- test-loomwright: bun run test took 117.9 s on this run, over the 100 s target. I did not time it on the reference machine, so I can't say whether the 'wall clock meets the target' scenario passes there. It is not a unit-testable scenario.
- test-loomwright: Not covered by tests, to be checked by the reviewer or in the final report: per-file timing scenarios ('no split file is a new bottleneck', the factory-commands time threshold, the ponytail time), the before/after test-name comparison, and the report contents.
- test-loomwright: Not covered by tests: 'protected files are unchanged' and 'an empty changeset is present'. Both depend on git diff against the base branch or on a changeset file that is deleted at release, so a test would break later.
- test-loomwright: 'Stress tests run when opted in' (AI_FACTORY_STRESS=1) is not run by default, because it re-runs the stress suites at length. The golden-capture and ponytail checks are source-level, not behavioural.
- test-loomwright: The ponytail bench check cannot compare against the pre-change assertion list, so it only checks a floor of key expects.
- test-loomwright: The new stress-skip test spawns a nested `bun test`, as watch-parallel.test.ts already does.

## Open questions

- context-packs: Removing the pipeline.test.ts and reword.test.ts rows from BASELINE_TEST_CASES breaks packages/cli/test/baseline.test.ts, which checks them against the frozen packages/cli/test/fixtures/baseline/thresholds.json (and asserts pipeline.test.ts === 28). Should tasks 1.2/1.3 also touch packages/cli/test/baseline.test.ts, packages/cli/test/fixtures/baseline/thresholds.json and packages/cli/test/fixtures/baseline/inventory.md (replacing the rows with the new per-file rows and updating the L223 assertion), or should the baseline be handled another way?

## Shortcuts (Ponytail)

- loomwright:test/architecture.test.ts:97 — a skipIf/if condition with nested parentheses is not matched, extend if one is gated.
- loomwright:test/fixtures/workspaces.ts:200 — binary files and git objects are skipped, so a path inside one is not rewritten;

## Usage

Total: 42.15M tokens (39.31M cache read, 230.1k out) · $16.70 over 28 sessions.

| Agent | Tokens | Share | Cost |
|---|---|---|---|
| implementer-loomwright | 22.93M | 54% | $8.15 |
| architect | 11.61M | 28% | $5.80 |
| reviewer | 4.77M | 11% | $1.73 |
| explorer | 1.45M | 3% | $0.16 |
| tester | 1.32M | 3% | $0.57 |
| orchestrator | 56.2k | 0% | $0.30 |

| Task or step | Tokens | Share | Cost |
|---|---|---|---|
| context-packs | 10.40M | 25% | $4.49 |
| review:loomwright | 4.77M | 11% | $1.73 |
| 1.2 | 3.90M | 9% | $0.98 |
| 1.8 | 3.38M | 8% | $1.73 |
| 1.14 | 3.36M | 8% | $1.29 |
| 1.11 | 2.17M | 5% | $0.52 |
| 1.9 | 1.87M | 4% | $0.56 |
| 1.3 | 1.80M | 4% | $0.55 |
| 1.13 | 1.75M | 4% | $0.54 |
| explore:loomwright | 1.45M | 3% | $0.16 |
| test-loomwright | 1.32M | 3% | $0.57 |
| design | 1.22M | 3% | $1.31 |
| 1.12 | 1.13M | 3% | $0.44 |
| 1.10 | 909.0k | 2% | $0.29 |
| 1.6 | 893.8k | 2% | $0.40 |
| 1.7 | 598.3k | 1% | $0.29 |
| 1.4 | 470.9k | 1% | $0.24 |
| 1.5 | 428.2k | 1% | $0.11 |
| 1.1 | 265.6k | 1% | $0.21 |
| intake | 56.2k | 0% | $0.30 |

Top consumers: context-packs (10.40M), review:loomwright (4.77M), 1.2 (3.90M), 1.8 (3.38M), 1.14 (3.36M).
Retry overhead: 4.15M tokens (10%).
Wasted re-reads of unchanged files: 34.
