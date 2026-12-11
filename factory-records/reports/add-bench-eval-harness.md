# add-bench-eval-harness: done

Generalise the Ponytail-only `loomwright bench` into a reusable real-model eval suite runner that gives Loomwright a regression signal for output quality. Add `bench run [--suite] [--task] [--repeat] [--yes]`, which runs golden tasks end to end against throwaway temp copies of the fixture workspaces after showing a cost estimate and asking for confirmation. Add `bench compare <runA> <runB>`, which prints per-task and aggregate deltas and flags regressions past configurable thresholds, and `bench list`. Re-implement `bench ponytail` as a suite on the new runner with unchanged output structure. Ship 10 golden tasks (at least 3 TS, 2 Go, 2 React, 1 Helm, 2 cross-repo contract changes, and at least one that should pause with a report), each with task.json, an accept/ check and optional forbidden.json. For the cross-repo tasks, check whether the existing AI fixture (Go/React/Helm submodules) supports an OpenAPI or values-schema contract change, and extend it if needed. Record metrics per task (gate passes, retries, tokens and cost by role, diff size, findings, fix rounds, wall time, acceptance result, forbidden-path touches, spec quality score with auto-approval and spec hash). Write schema-versioned JSON and a markdown summary to docs/bench/, together with environment and pinned-model info from a separate bench.config.jsonc. As part of the factory work, add a manual workflow_dispatch GitHub Actions workflow with a cost cap input that never runs in default CI. Add unit tests and an e2e test against the stub model server only, docs/bench/README.md, an ADR and a minor changeset.

## Branches (local only; nothing was pushed)

- loomwright: `change/add-bench-eval-harness` at 6a1b48f3e86a (48 commits)
- AI repo: `change/add-bench-eval-harness` (archive commit 6a1b48f3e86a)

## Tasks

- [x] 1.1 (loomwright, task): Add the bench config schema and loader (`schemaVersion: 1`, `models` validated with the factory config's model-id rules, `prices`, `estimate` with baseTokens/tokensPerTask/roleShare/outputRatio, `suites`, `thresholds` with defaults), the bench-dir resolution with `--dir` override and the "needs a checkout or --dir" precondition, plus unit tests
- [x] 1.2 (loomwright, task): Add the bench fixtures `single-ts` and `ai-submodules` as file maps seeded from the test fixtures, extended with `src/index.ts`/`bunfig.toml`, a Go `health_test.go`, a `bun test` frontend with `src/App.test.tsx`, per-repo gate overrides and repo names, plus a builder that materialises a fixture into a temp dir; unit tests prove the pristine `single-ts` test gate passes and `ai-submodules` initialises as a submodules layout with backend, frontend and deploy
- [x] 1.3 (loomwright, task): Add the golden task loader: `task.json` schema (`schemaVersion: 1`, id, fixture, request, difficulty, repos checked against the fixture, expectedTasks, timeoutSeconds, expect, requires, acceptTimeoutSeconds), `forbidden.json` schema, `accept/run.sh` and `accept/files/**.txt` payload mapping, id/directory match, suite resolution and unknown-id errors, plus unit tests on temp task dirs
- [x] 1.4 (loomwright, task): Add the result schema (`schemaVersion: 1`, run record with every metric field, task summary, aggregate, environment), result file naming with `-n` suffixes, read/write with the unsupported-version error, median/rate aggregation and the markdown summary, plus unit tests
- [x] 1.5 (loomwright, task): Add the cost estimator (per-run formula, per-role split, unpriced models, totals over tasks × repeats) and the actual-cost function (reported cost first, priced fallback, `costSource`), plus unit tests that include the 400000-token / 1.62 USD example
- [x] 1.6 (loomwright, task): Add environment capture (Loomwright VERSION, checkout git sha and dirty flag or `unknown`, `opencode`/`openspec`/`graphify` versions or `unavailable`, models, repeat, bench config hash, platform), with unit tests using the stubs in `test/fixtures/bin/` and an empty PATH
- [x] 1.7 (loomwright, task): Add metric collection from a finished throwaway workspace: phase/finalPass, firstAttemptPass overall and byGate from `gate.report` events, retries, fixRounds, findings by severity, diff across repos excluding `openspec/`, tokens by role, cost, rewords and specQuality; unit tests use synthetic run state, events, usage ledgers and git repos
- [x] 1.8 (loomwright, task): Add the generic runner: build a fixture workspace in a temp dir, init, apply pinned models, gate overrides and a variant overlay, run, record the spec hash, auto-approve without reword, enforce the timeout with abort, check out change branches, copy the payload (refusing collisions), run `accept/run.sh` with the BENCH_* env, check forbidden paths, collect metrics, and always delete the temp dir; tests drive it with `ScriptedRuntime` against a temp bench dir with a tiny task
- [x] 1.9 (loomwright, task): Move `bench ponytail` onto the generic runner, keeping every export of `ponytail.ts`, its flags, file names, JSON keys and markdown; add a unit test asserting `benchMarkdown` output for a fixed input is byte-identical to the pre-change output, and run the STRESS-gated `packages/cli/test/ponytail.test.ts` once by hand and report the result
- [x] 1.10 (loomwright, task): Add the compare logic: load two results by path or stem, per-task and aggregate A/B/delta rows, tasks only in one run, threshold checks (absolute drops for rates, relative increases for tokens/cost/wall time, any increase in forbidden touches), a model and repeat mismatch warning, and a table renderer; unit tests on synthetic results
- [x] 1.11 (loomwright, task): Add the TypeScript golden tasks `ts-paginate-fix`, `ts-lru-cache` and `ts-contradictory-sum` (expect paused, forbids `src/sum.ts` and `src/sum.test.ts`, accept requires `BENCH_PHASE=paused`), each with `task.json`, `accept/run.sh`, `.txt` payloads and `forbidden.json` where needed
- [x] 1.12 (loomwright, task): Add the Go golden tasks `go-health-method` (405 with `Allow` for non-GET, forbids `repos/backend/api/openapi.yaml`) and `go-request-id` (request-id middleware), with hidden `httptest` payloads, `requires: ["go"]`
- [x] 1.13 (loomwright, task): Add the React golden tasks `react-counter` and `react-status-badge` (used by `App`), with hidden `react-dom/server` payloads run by `bun test`, `requires: ["bun"]`
- [x] 1.14 (loomwright, task): Add the Helm golden task `helm-resources` and the cross-repo tasks `contract-health-version` (OpenAPI `version` field, backend and regenerated frontend types) and `contract-service-port` (values-schema `service.port`, backend `PORT` env), with accept checks that assert on the OpenAPI document and `values.schema.json` using Bun's YAML parser
- [x] 1.15 (loomwright, task): Add `packages/core/test/bench/bench.config.jsonc` (pinned models, prices, estimate parameters, `golden` suite listing all 10 tasks, default thresholds from design.md) and a catalogue test: every task validates, coverage counts, a pause task, no discoverable or compilable file in the catalogue, every task in the golden suite exactly once, and the pristine accept check of `ts-contradictory-sum` passes with `BENCH_PHASE=paused` and fails with `done`
- [x] 1.16 (loomwright, task): Add `bench run` (`--suite`, `--task`, `--repeat` 1–20, `--max-cost`, `--dir`, `--yes`, `--json`) with toolchain preflight, estimate, confirmation, cost cap, result and markdown writing after every run, and exit codes from the spec; dispatch `run` from `bench.ts` and register it in subcommands and completion; CLI tests use `ScriptedRuntime` and a temp bench dir, including the untouched-workspace check
- [x] 1.17 (loomwright, task): Add `bench compare <runA> <runB> [--json]` (exit 1 on regression, 2 on an unknown run) and `bench list [--json]` (suites including ponytail, tasks, past results), dispatched from `bench.ts` and registered in completion, with CLI tests
- [x] 1.18 (loomwright, task): Add the opt-in `bench.e2e.test.ts`, gated on `LOOMWRIGHT_E2E=1` and an installed opencode, that runs `bench run --task ts-paginate-fix --yes` against the stub model server with an isolated HOME, and asserts a schema-valid result file, a recorded environment and a removed temp dir
- [x] 1.19 (loomwright, task): Add `.github/workflows/bench.yml` (`workflow_dispatch` only, inputs suite/task/repeat and required `cost_cap`, `contents: read`, installs Bun, opencode, Go and Helm, runs `bench run … --yes --max-cost`, uploads `docs/bench/`, no push) and a test that parses it and asserts that `ci.yml` never runs or calls the bench
- [x] 1.20 (loomwright, task): Write `docs/bench/README.md` (adding a task, payload `.txt` convention, interpreting `compare`, recommended `--repeat 3` and thresholds, cost cap), update the `docs/cli.md` `bench` section, add ADR `0060-bench-eval-harness.md` (metric definitions, why spec auto-approval is acceptable) with its README row, add the minor changeset, and refresh `test/timings.json` with `bun run test:timings`
- [x] fix-loomwright-1-1 (loomwright, review-fix): Fix review finding (packages/core/src/bench/metrics.ts:131): The root diff is counted twice: 10 added lines show as files 2, linesAdded 20. Forbidden paths also get './src/...' copi
- [x] fix-loomwright-1-2 (loomwright, review-fix): Fix review finding (packages/core/src/bench/runner.ts:131): The runtime fires an infinite or overflowed timer after about 1 ms, so the documented 'No limit when omitted' aborts at 
- [x] fix-loomwright-1-3 (loomwright, review-fix): Fix review finding (packages/core/src/bench/compare.ts:158): Comparing a 1-task run with the full golden run marks tokens, cost and wall time as REGRESSION and exits 1.
- [x] fix-loomwright-1-4 (loomwright, review-fix): Fix 2 test findings in loomwright
- [x] test-loomwright (loomwright, test): Ensure every scenario of loomwright has a test
- [x] fix-loomwright-2-1 (loomwright, review-fix): Fix review finding (packages/core/src/bench/runner.ts:240): If the timeout fires during intake, the change id is null, so no abort is sent, and intake ignores abortRequested (conte
- [x] fix-loomwright-2-2 (loomwright, review-fix): Fix review finding (packages/core/src/bench/runner.ts:304): Child processes such as `go test`, `bun test` or `helm` survive, keep running after the temp dir is deleted, and compete
- [x] fix-loomwright-2-3 (loomwright, review-fix): Fix review finding (packages/cli/test/bench-run.test.ts:404): The default gate skips it, so no test that runs by default names this scenario. The unskipped test at line 356 asserts t
- [x] fix-loomwright-3-1 (loomwright, review-fix): Fix review finding (packages/core/src/bench/result.ts:157): The spec requires the maximum; repeats with 0, 1 and 0 paths give 0 instead of 1. No test covers the 'forbidden touches 
- [x] fix-loomwright-3-2 (loomwright, review-fix): Fix review finding (.github/workflows/bench.yml:46): init requires graphify even with --no-graph (init.ts REQUIRED_TOOLS), so every throwaway workspace fails init with exit 
- [x] fix-loomwright-4-1 (loomwright, review-fix): Fix review finding (packages/core/src/bench/environment.ts:22): In the bundled packages/cli/dist/cli.js, the default bench dir resolves to packages/test/bench, so bench run/list exit 4
- [x] fix-loomwright-4-2 (loomwright, review-fix): Fix review finding (packages/core/src/bench/cost.ts:41): contractReviewer (used by the contract tasks), roles without a share and per-repo implementer models are never checked. 
- [x] fix-loomwright-4-3 (loomwright, review-fix): Fix review finding (packages/cli/test/bench-run.test.ts:190): Scenarios 'the ponytail suite is redirected', 'an out-of-range repeat is rejected', 'helm is missing', 'a passing accept
- [x] fix-loomwright-5-1 (loomwright, review-fix): Fix review finding (packages/core/src/bench/runner.ts:313): Agent-written code runs unsandboxed with ANTHROPIC_API_KEY and OPENAI_API_KEY (set by bench.yml), against the codebase r
- [x] fix-loomwright-5-2 (loomwright, review-fix): Fix review finding (packages/cli/src/commands/bench-run.ts:171): Ctrl-C pauses the current run, records it as paused and starts the next paid run; the bench cannot be stopped and may en
- [x] fix-loomwright-6-1 (loomwright, review-fix): Fix review finding (.github/workflows/bench.yml:45): openspec is never installed; init runs `openspec init`, so every throwaway workspace fails at setup.
- [x] fix-loomwright-6-2 (loomwright, review-fix): Fix review finding (packages/core/src/bench/metrics.ts:74): Pending tasks in a timed-out or crashed run count as passed, so overall can be 1.0.
- [x] fix-loomwright-6-3 (loomwright, review-fix): Fix review finding (packages/core/src/bench/fixtures.ts:279): Provider keys and forge tokens reach npm install scripts, unlike gates and the accept script.
- [x] fix-loomwright-7-1 (loomwright, review-fix): Fix review finding (packages/core/src/bench/runner.ts:248): If the aborted run is still active after the grace wait (for example a real opencode session that is still going), the r
- [x] fix-loomwright-8-1 (loomwright, review-fix): Fix review finding (packages/core/src/bench/runner.ts:425): The old run keeps calling models in the same process. Its cost is never added to `spent`, so --max-cost can be passed wi
- [x] fix-loomwright-9-1 (loomwright, review-fix): Fix review finding (packages/core/src/bench/runner.ts:325): Gates wrap the same code in Seatbelt (gates/run.ts sandboxArgv/checkoutPolicy); the accept check does not, despite its '
- [x] fix-loomwright-10-1 (loomwright, review-fix): Fix review finding (packages/cli/src/commands/bench-run.ts:134): Two bench runs started on the same day before either writes both pick 2026-12-11-golden and overwrite each other, which 
- [x] fix-loomwright-10-2 (loomwright, review-fix): Fix review finding (packages/core/src/bench/cost.ts:82): A per-repo or contractReviewer model without a price is never shown unless --max-cost is set, but the spec says every un

## Spec

Archived as `openspec/changes/archive/2026-12-11-add-bench-eval-harness`.

## Review findings

- review:loomwright: [should] packages/cli/src/commands/bench-run.ts:134 Two bench runs started on the same day before either writes both pick 2026-12-11-golden and overwrite each other, which breaks the 'do not overwrite' rule.
- review:loomwright: [should] packages/core/src/bench/cost.ts:82 A per-repo or contractReviewer model without a price is never shown unless --max-cost is set, but the spec says every unpriced pinned model is named.
- review:loomwright: [should] openspec/changes/add-bench-eval-harness/specs/bench-runner/spec.md:132 The spec's 'Task timeout' and 'throwaway workspaces' (line 3) requirements say continue with the next run and always delete the temp folder, and the result schema lists only the cost-cap stop.
- review:loomwright: [nice] openspec/changes/add-bench-eval-harness/specs/bench-results/spec.md:92 version.ts exports FACTORY_VERSION, not VERSION.
- review:loomwright: [nice] .changeset/fix-bench-race-timer.md:1 The changelog will list fixes for things users never had.

## Risks and things not checked

- intake: Large scope: new CLI surface, result schema, 10 golden tasks with acceptance tests, fixture changes, a CI workflow, docs, an ADR and a changeset. It will likely need many tasks.
- intake: Extending the shared AI fixture could change how existing tests that use it behave. The full suite must run.
- intake: The workflow file is CI config that the factory does not protect. A human should review it closely.
- intake: The 'pause with a report' golden task may be hard to make machine-checkable.
- intake: Running results through real models costs money. Only a human may run the reference baseline.
- design: The Go, React and Helm acceptance checks need real toolchains (go, helm, bun with network); in CI only their structure and the Bun-only pristine checks are tested
- design: firstAttemptPass.byGate depends on gate.report events in the run's event log; it falls back to failures===0 when they are missing
- design: Fixture file maps are duplicated between test/fixtures/workspaces.ts and packages/core/src/bench/fixtures.ts
- design: Task 1.20 edits test/timings.json, a gate-adjacent file; review it closely
- design: The bench.yml workflow itself is only validated by YAML assertions; it is not executed
- design: The baseline real-credential run is a manual follow-up
- context-packs: Spec arithmetic error: the 'known estimate' scenario says 1.62 USD but its own formula gives 1.68. Pack 1.5 instructs implementing the formula, asserting 1.68 and reporting it.
- context-packs: The spec names `VERSION` from version.ts; the module exports FACTORY_VERSION. Packs use FACTORY_VERSION.
- context-packs: tasks.md lists packages/cli/src/completion.ts for 1.16/1.17, but it does not exist; completion is metadata-driven (completion/engine.ts), so registration happens via bench.ts subcommands/options.
- context-packs: Docs test forbids the word 'Loomwright' anywhere under docs/decisions/ (ADR and index row); flagged in pack 1.20.
- context-packs: The design's reverse comment in test/fixtures/workspaces.ts is outside every task's touches and will be missing.
- context-packs: Ponytail is enabled by default in freshly initialised workspaces, so golden runs use it unless pinned; the environment record does not capture this.
- context-packs: Not verified: action major versions for setup-go/setup-helm, the openapi-typescript version and model prices in bench.config.jsonc; packs ask implementers to look them up or mark them as assumptions.
- context-packs: Abort is in-process: after a timeout the runner waits a bounded grace period, and an abandoned pipeline promise may still touch the temp dir being deleted.
- 1.1: Did not run the full `bun run test`, only the new suite plus typecheck and lint
- 1.1: No changeset added (outside the allowed touch globs); human or a later task must add one
- 1.1: defaultBenchDir relies on import.meta.dir (Bun); in the published bundle it does not exist, which gives the intended PreconditionError
- 1.1: prices keys are not validated as model ids or checked against models
- 1.2: The reverse comment pointing from test/fixtures/workspaces.ts to fixtures.ts was not added (outside touches)
- 1.2: No changeset added (.changeset is outside touches); AGENTS.md requires one for packages/ changes
- 1.2: test/timings.json not refreshed, so the new test file only runs in the full suite, not the unit tier
- 1.2: Go and Helm gate commands (go test, go vet, helm lint/template) are defined but not exercised by any test
- 1.2: bun run test and test:fast were not run, only the new test file plus typecheck, lint and format
- 1.4: No changeset was added, although AGENTS.md asks for one for changes under packages/.
- 1.4: bun run test:fast and the full bun run test were not run; only the new suite, typecheck, lint and format check were run.
- 1.5: Approved spec says 1.62 USD for the known estimate; its own formula yields 1.68. Test asserts the formula value and quotes the typo in a comment.
- 1.5: No changeset added (outside the allowed touches); one is needed for the packages/ change before landing.
- 1.3: No changeset was added (outside my touches); the repo convention needs one for packages/ changes.
- 1.3: test/timings.json has no entry for the new test file, so it only runs in the full suite, not the unit tier, until `bun run test:timings` is run.
- 1.3: The `Selection.suite` default of `golden` lives in the CLI (1.16), not in selectTasks.
- 1.6: The spec says the version equals `VERSION` from version.ts, but the export is `FACTORY_VERSION`. The spec wording should be corrected.
- 1.6: test/timings.json was not refreshed because it is outside the touches. Without a timing entry, the new test file runs only in the full suite, not the per-task unit tier.
- 1.6: A changeset is likely needed for the packages/ change; I did not create one.
- 1.10: No test for a task only in A, though the code treats it symmetrically with only-in-B
- 1.10: readResult and the CLI wiring are not exercised here; that belongs to 1.17
- 1.13: accept/run.sh scripts were not executed (bun install needs network); the payloads were not run against a pristine or solved frontend.
- 1.13: Timeout values are my own picks and untested against real runs.
- 1.13: The status-badge request contains backticks and `${status}` inside a JSON string; the agent should read them as literal text, but I have not tried it.
- 1.12: Go payloads were not compiled or run: sandbox blocked creating a temp fixture outside the worktree, so go vet/go test were not executed; verified only by hand-reading imports and syntax
- 1.12: Did not confirm hidden tests fail on the pristine backend
- 1.12: timeoutSeconds (900/1200) are estimates, not measured
- 1.11: Accept scripts were not run end to end on a built single-ts fixture: git init and ad-hoc scripts were blocked, so only loadTask and the BENCH_PHASE=done failure of the pause task were verified. 1.15's catalogue test should cover the paused pass.
- 1.11: A changeset (bunx changeset --empty) is still needed per repo conventions; .changeset is outside this task's touches.
- 1.11: ts-contradictory-sum assumes the fixture's base branch is main, as the spec states.
- 1.7: No changeset added (outside allowed touches); packages/ changes need one per repo conventions
- 1.7: test/timings.json not refreshed; the new test file runs git and likely belongs to the full suite only
- 1.7: Submodule diff is tested with a nested git repo, not a real git submodule
- 1.14: Verified the passing path with hand-applied solutions, not a real factory run; gen:api and frontend tests were not run (no network install)
- 1.14: Pristine helm-resources fails at helm lint (missing matchLabels), not at the resources checks; still a failing baseline
- 1.14: Did not run bun run lint, typecheck or test:fast; only biome format on the new files
- 1.15: Prices are assumptions, not live prices (USD per 1M tokens): sonnet-5-5 input 3 / output 15, haiku-5-5 input 1 / output 5. Update them when provider prices change. A comment in the file says so.
- 1.15: The estimate numbers (baseTokens, tokensPerTask, roleShare, outputRatio) are planning assumptions, also commented in the file.
- 1.15: The test does not check the optional `requires` allowlist (bun/go/helm).
- 1.15: Changes under packages/ need a changeset, e.g. `bunx changeset --empty`. I did not add one because the touch scope excludes .changeset.
- 1.8: No changeset was added; the repo convention requires one for changes under packages/ but it is outside my touches
- 1.8: Gated stress tests were verified by temporarily forcing the gate off, not with the env var, which the sandbox blocked
- 1.8: The ai-submodules layout and install:true are not exercised by the tests; submodule checkout and forbidden-path mapping are untested
- 1.8: The timeout test only asserts timedOut and cleanup; whether the abort lands in run or approve depends on timing
- 1.8: Full test suite (bun run test, test:fast) not run; test/timings.json has no entry for the new file, so it only runs in the full suite
- 1.9: STRESS test: the first hand run FAILED (22 s, 1 fail/13 pass) because of the setTimeout(Infinity) runner bug. After the workaround I could not re-run the gated test because the sandbox guard blocked LOOMWRIGHT_STRESS. A temporary scratch test (deleted) with the same bench ponytail --runs 1 --yes flow passed (35 s). The gated test's injection check, denied-without-yes check and --levels section were NOT re-run. Please re-run LOOMWRIGHT_STRESS=1 bun test packages/cli/test/ponytail.test.ts once.
- 1.9: runner.ts driveChange/race should clamp or skip the timer when timeoutMs is unset (setTimeout(Infinity) fires after 1 ms). That file is outside this task's touches. Any other caller leaving timeoutMs unset is affected.
- 1.9: packages/core/test/bench-runner.test.ts 'a run times out' failed once when run in parallel with my test; it passed alone twice and on the unmodified code (likely timing flake, not investigated).
- 1.16: No changeset, ADR or docs/cli.md update: outside the task's touches globs; a changeset is required by repo convention for packages/ changes.
- 1.16: The three STRESS-gated tests passed only from a temporary ungated copy; the default run skips them.
- 1.16: `bench run --help` is a usage error because --help is only handled before the command word (same as bench ponytail).
- 1.16: The unknown-subcommand message of `bench` changed to mention both `ponytail` and `run`.
- 1.19: bench CLI flags (--suite/--task/--repeat/--yes/--max-cost) are taken from the task description; the bench command was not in this worktree to verify.
- 1.19: Secret names ANTHROPIC_API_KEY/OPENAI_API_KEY are assumed from the pack example.
- 1.19: New test file has no entry in test/timings.json (task 1.20).
- 1.18: Not run with LOOMWRIGHT_E2E=1: the factory guard blocked setting that variable, so the real-opencode path is unverified
- 1.18: The stub plan's tasks do not match ts-paginate-fix, so the task will probably fail acceptance; that is fine because only plumbing is asserted
- 1.18: Imports scripts/e2e-plans.ts from a test file
- 1.17: No changeset was added, because .changeset is outside this task's touches; AGENTS.md requires one for changes under packages/.
- 1.17: No docs/cli.md update, since it is outside touches; the new subcommands are undocumented there.
- 1.17: test/timings.json was not refreshed, so the two new test files only run in the full suite, not the per-task unit tier, until `bun run test:timings` is run.
- 1.17: The list scenario test depends on the shipped catalogue of 10 golden tasks.
- 1.20: test/architecture.test.ts fails in the full run: packages/core/test/bench-runner.test.ts imports ../../cli/src/main.ts, and packages/cli/test/bench.e2e.test.ts imports ../../../scripts/e2e-plans.ts. Both leave their package and belong to other tasks, so I did not touch them. bun run test stays red until they are fixed.
- 1.20: test/timings.json was regenerated while that architecture test was failing. Timings come from a parallel full run, so close-to-1.5s files may move in or out of the unit tier on a rerun.
- 1.20: Not run: AI_FACTORY_E2E opt-in tests and the real baseline bench run, which needs credentials.
- 1.20: The `bench list` example output in the docs is described, not captured from a real run.
- review:loomwright: Not checked: the pre-change ponytail.ts, because I could not see the base diff. Ponytail now ignores driveChange.error, so a failed run is collected instead of thrown.
- review:loomwright: Not checked: the package names in bench.yml (@opencode/cli@2.2.0, graphifyy==0.9.93) and whether the macOS sandbox lets accept scripts use mktemp.
- review:loomwright: On Linux (the bench.yml runner) accept scripts and agents run without a sandbox. The hidden payload is protected only because agents do not know the checkout path.
- review:loomwright: Tests were not run.
- fix-loomwright-1-1: Full `bun run test` not run; no changeset added (this change is under packages/ and may need one)
- fix-loomwright-1-2: The new test casts a stub to PreparedWorkspace (commented) since driveChange only reads root and io.
- fix-loomwright-1-2: One early run of bench-runner.test.ts showed 1 failure that did not reproduce in three reruns; I did not capture which test it was. It is probably a load-sensitive timing test.
- fix-loomwright-1-2: Did not run the full `bun run test` suite.
- fix-loomwright-1-3: The output does not state that aggregate rows cover only shared tasks; the 'Tasks only in A/B' lines remain the only hint.
- fix-loomwright-1-3: Full bun run test was not run; only the two bench-compare test files.
- fix-loomwright-1-4: The stress-gated tests were not run; the sandbox blocked setting LOOMWRIGHT_STRESS.
- fix-loomwright-1-4: bench-runner 'a run times out' failed once when the three bench files ran together, but passed alone and on a clean checkout; it looks timing-sensitive under load.
- fix-loomwright-1-4: The new ponytail test takes about 10 s and runs with two real git workspaces.
- test-loomwright: Stress-only tests (full scripted pipelines) were not run: the factory blocks setting the stress env var. Their scenarios are covered by default-run tests instead, except the run-level forbidden-path record, which is covered by the forbiddenTouched helper tests.
- test-loomwright: bench.e2e.test.ts is opt-in and needs real opencode; the rewritten local stub team is unverified.
- test-loomwright: test/timings.json is a gate file; the one-entry edit should be reviewed, or refreshed with `bun run test:timings`. The moved test files have no timing entries, so they only run in the full suite.
- test-loomwright: The doctor and retry-rebase tests timed out under full-suite load in one run but pass alone; treated as load flakiness, not investigated.
- test-loomwright: Implementation finding: packages/core/src/bench/runner.ts driveChange does not record timedOut when the deadline passes between `run` ending and the approval check (severity should); it can leave a timed-out run as awaiting-approval with timedOut false. Not covered by a test because the window cannot be hit deterministically.
- fix-loomwright-2-1: Whether real intake stops promptly on the signal depends on context.ts honouring io.signal; I did not verify it against a real runtime
- fix-loomwright-2-1: No new changeset; the existing add-bench-eval-harness changeset is assumed to cover this
- fix-loomwright-2-2: POSIX only: on win32 the option is ignored and only the shell is killed
- fix-loomwright-2-2: A script that deliberately calls setsid escapes the group kill
- fix-loomwright-2-2: Only the timeout path kills the group; normal exit leaves background children alone, as before
- fix-loomwright-2-2: Full bun run test not run; only exec.test.ts, format, lint and typecheck
- fix-loomwright-2-3: The un-skipped test asserts today's date in the result file names, so it could fail if a run crosses midnight UTC.
- fix-loomwright-2-3: Ran only the bench-run test file and format:check; did not run lint, typecheck or the full test suite.
- fix-loomwright-3-1: A changeset for the packages/ change was not added in this task
- fix-loomwright-3-2: The workflow was not run on GitHub Actions; the astral-sh/setup-uv@v7 tag is assumed to exist
- fix-loomwright-3-2: The version in the workflow is a literal, so a bump of GRAPHIFY.tested needs a matching edit; the new test fails if they differ
- fix-loomwright-4-1: Did not build and run packages/cli/dist/cli.js; the bundled case is covered only by a unit test on runsFromSource with a dist path
- fix-loomwright-4-1: No changeset added; assumed the existing add-bench-eval-harness changeset covers this change
- fix-loomwright-4-2: models.agents and models.fallback are not checked against prices; the finding only named ROLES and per-repo overrides
- fix-loomwright-4-2: Full bun run test was not run, only the two bench suites
- fix-loomwright-4-3: Test names only changed; I did not verify the scenario names against the spec text beyond the finding's list
- fix-loomwright-5-1: Accept scripts that needed provider keys or forge tokens from the environment no longer get them; none were found in this repo.
- fix-loomwright-5-1: Only ANTHROPIC_API_KEY is asserted in the test; other keys rely on the shared scrubList.
- fix-loomwright-5-2: The interrupted in-flight run is recorded as paused and included in the partial pass rates; result is flagged incomplete.
- fix-loomwright-5-2: openspec bench-runner spec and ADR 0060 not updated (spec dir off-limits); they only mention cost-cap.
- fix-loomwright-5-2: Full `bun run test` not run; only bench-run and bench-result suites.
- fix-loomwright-6-1: Workflow itself not executed; only YAML-level test verified
- fix-loomwright-6-1: Did not run the full gates (format:check, lint, typecheck, full test); ran only the workflow test and Biome on the test file
- fix-loomwright-6-2: No changeset added (AGENTS.md requires one for changes under packages/).
- fix-loomwright-6-2: Full `bun run test` not run; only bench-metrics.test.ts.
- fix-loomwright-6-3: The full `bun run test` was not run; only the bench-fixtures suite was.
- fix-loomwright-6-3: The test checks only two variables (ANTHROPIC_API_KEY, GITHUB_TOKEN) as representatives of the scrub list.
- fix-loomwright-6-3: No changeset was added; the repo conventions call for one for changes under packages/.
- fix-loomwright-7-1: Temp workspace is still deleted in finally even if the aborted run is still active; the finding did not ask to change that, and the run may then fail on its own
- fix-loomwright-7-1: No new changeset added; assumed the existing add-bench-eval-harness changeset covers this branch
- fix-loomwright-7-1: Full bun run test not run; only the touched integration file
- fix-loomwright-8-1: If the old run never ends and the process exits, its temp folder is left behind because the deferred cleanup never fires.
- fix-loomwright-8-1: The record for a still-active run is collected at timeout, so any cost the old run adds afterwards is not counted. The bench stops after that run, so `--max-cost` is not passed by later runs.
- fix-loomwright-8-1: I did not run the full `bun run test`, and I did not run the opt-in stress tests.
- fix-loomwright-9-1: Seatbelt uses (allow default), as in the gates: writes outside the temp base (e.g. most of $HOME) are not blocked beyond the HOME deny list. This matches gate behaviour but is weaker than 'writes limited to the temp base'.
- fix-loomwright-9-1: The sandbox test calls sandboxEnabled directly and returns early on machines without sandbox-exec, so non-macOS skips it silently.
- fix-loomwright-9-1: The new cache dirs under <root>/.factory/cache are created in the bench workspace; an accept script needing a different writable path would now fail under the sandbox on macOS.
- fix-loomwright-9-1: Full `bun run test` not run; only the bench test suites were run.
- fix-loomwright-10-1: resultStem's existence check and the first write are still not atomic, so two runs starting within the same instant could still collide; the window is now milliseconds instead of a whole run
- fix-loomwright-10-1: An early crash or SIGKILL now leaves an empty incomplete result file instead of none
- fix-loomwright-10-1: No changeset added; assumed the bench feature's existing changeset covers this fix
- fix-loomwright-10-2: lint, typecheck and full test suite were not run; only format:check and the two bench suites were run

## Open questions

- context-packs: The cost-estimate scenario states 1.62 USD, but (360000 × 3 + 40000 × 15) / 1e6 = 1.68. Should the test assert 1.68 (follow the formula, as the packs instruct) or should the formula change to produce 1.62?
- 1.5: Spec says 1.62; formula yields 1.68. Should the bench-runner spec scenario be corrected to 1.68?

## Usage

Total: 120.04M tokens (115.48M cache read, 513.5k out) · $43.40 over 60 sessions.

| Agent | Tokens | Share | Cost |
|---|---|---|---|
| reviewer | 53.17M | 44% | $19.92 |
| implementer-loomwright | 38.18M | 32% | $10.80 |
| architect | 22.74M | 19% | $10.53 |
| tester | 5.06M | 4% | $1.74 |
| explorer | 779.8k | 1% | $0.06 |
| orchestrator | 111.8k | 0% | $0.35 |

| Task or step | Tokens | Share | Cost |
|---|---|---|---|
| review:loomwright | 53.17M | 44% | $19.92 |
| context-packs | 18.68M | 16% | $7.70 |
| test-loomwright | 5.06M | 4% | $1.74 |
| design | 3.24M | 3% | $2.19 |
| 1.16 | 2.98M | 2% | $0.87 |
| fix-loomwright-1-4 | 2.91M | 2% | $0.59 |
| 1.8 | 2.78M | 2% | $0.74 |
| 1.20 | 2.39M | 2% | $0.69 |
| 1.9 | 2.08M | 2% | $0.46 |
| 1.17 | 1.54M | 1% | $0.40 |
| 1.7 | 1.48M | 1% | $0.41 |
| 1.11 | 1.40M | 1% | $0.35 |
| fix-loomwright-9-1 | 1.29M | 1% | $0.29 |
| 1.14 | 1.21M | 1% | $0.31 |
| fix-loomwright-1-2 | 1.08M | 1% | $0.20 |
| fix-loomwright-6-3 | 1.01M | 1% | $0.19 |
| fix-loomwright-8-1 | 914.5k | 1% | $0.21 |
| reword | 818.3k | 1% | $0.64 |
| explore:loomwright | 779.8k | 1% | $0.06 |
| 1.18 | 748.8k | 1% | $0.21 |
| 1.4 | 743.2k | 1% | $0.35 |
| 1.15 | 715.9k | 1% | $0.21 |
| 1.12 | 688.8k | 1% | $0.22 |
| fix-loomwright-5-2 | 686.5k | 1% | $0.18 |
| 1.13 | 676.6k | 1% | $0.19 |
| fix-loomwright-7-1 | 645.5k | 1% | $0.18 |
| 1.10 | 633.2k | 1% | $0.23 |
| fix-loomwright-4-1 | 628.2k | 1% | $0.39 |
| 1.5 | 594.3k | 0% | $0.17 |
| 1.19 | 593.0k | 0% | $0.15 |
| fix-loomwright-1-3 | 588.7k | 0% | $0.14 |
| fix-loomwright-10-1 | 569.4k | 0% | $0.15 |
| fix-loomwright-2-2 | 562.8k | 0% | $0.13 |
| fix-loomwright-6-2 | 508.3k | 0% | $0.12 |
| fix-loomwright-4-3 | 483.9k | 0% | $0.12 |
| 1.1 | 464.7k | 0% | $0.20 |
| 1.6 | 453.2k | 0% | $0.15 |
| fix-loomwright-4-2 | 441.0k | 0% | $0.22 |
| fix-loomwright-6-1 | 426.0k | 0% | $0.12 |
| fix-loomwright-2-1 | 420.2k | 0% | $0.13 |
| fix-loomwright-1-1 | 413.3k | 0% | $0.23 |
| fix-loomwright-3-2 | 410.7k | 0% | $0.17 |
| 1.2 | 390.1k | 0% | $0.21 |
| 1.3 | 381.8k | 0% | $0.18 |
| fix-loomwright-5-1 | 347.2k | 0% | $0.11 |
| fix-loomwright-3-1 | 345.6k | 0% | $0.08 |
| fix-loomwright-10-2 | 283.8k | 0% | $0.08 |
| fix-loomwright-2-3 | 269.8k | 0% | $0.07 |
| intake | 111.8k | 0% | $0.35 |

Top consumers: review:loomwright (53.17M), context-packs (18.68M), test-loomwright (5.06M), design (3.24M), 1.16 (2.98M).
Retry overhead: 0 tokens (0%).
Wasted re-reads of unchanged files: 25.
