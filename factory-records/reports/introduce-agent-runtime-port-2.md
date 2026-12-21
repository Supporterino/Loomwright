# introduce-agent-runtime-port-2: done

Introduce an `AgentRuntime` port between Loomwright's orchestration (phases, task DAG, gates, merge queue, run state) and the agent runtime, moving all opencode-specific behaviour behind an opencode adapter with no behaviour change. This includes runtime start/stop and availability checks, agent turns with tool permissions and MCP/skills grants, cancellation, model and credential listing, clarification prompts and capability flags, plus normalised events, a `runtime.kind` config key defaulting to `"opencode"`, a `StubRuntime` replacement for the scripted test stub, a dependency-boundary test, an ADR and `docs/runtime-adapters.md`. No new features, prompt or model-default changes, and no ADK adapter in this change.

## Branches (local only; nothing was pushed)

- loomwright: `change/introduce-agent-runtime-port-2` at 99ecfb5538ab (34 commits)
- AI repo: `change/introduce-agent-runtime-port-2` (archive commit 99ecfb5538ab)

## Tasks

- [x] 1.1 (loomwright, task): Define the full `AgentRuntime`/`AgentSession` port in `packages/core/src/runtime/types.ts` (capabilities, availability, model/credential listings, ask, cancel, failure classification, extended turn request) and bring `OpencodeRuntime` into conformance in place, preserving all existing behaviour; convert `test/fixtures/scripted-runtime.ts` to `StubRuntime` implementing the port with `ScriptedRuntime` kept as an alias; update the two literal `AgentRuntime` test doubles; add port/stub unit tests.
- [x] 1.2 (loomwright, task): Add `runtime.kind` to the config schema (`z.enum(["opencode"]).default("opencode")`) and rendered initial config; keep `CONFIG_SCHEMA_VERSION` at 4 and add no migration; update the rendered-config expectation in `context-v3.test.ts` and add config tests for the default, unknown-kind rejection and old-configs load unchanged.
- [x] 1.3 (loomwright, task): Extract all opencode-specific code into `packages/core/src/runtime/adapters/opencode/` (server lifecycle, private DB, auth export/import and credential sync, permission rejection, session context file, model-id parsing, SSE-to-`SessionActivity` mapping, ask, model/credential listings), add neutral `runtime/registry.ts` selecting the adapter by `config.runtime.kind`, route both composition roots (`factory.ts`, CLI `pipeline-commands.ts`) and doctor model/credential checks through it, and update moved imports in adapter/doctor/e2e tests; keep environment names, `.factory/opencode` path and existing outputs unchanged. — 1 failed attempt
- [x] 1.4 (loomwright, task): Move opencode feature floors/version requirements into the adapter descriptor and registry, updating workspace sync, CLI `init`/`update` and doctor tool checks to query the active adapter while preserving lock keys, ranges (`2.1.2`/`2.2.0`) and messages (`mcp.roles`, `@opencode/cli@2.2.0`); update `opencode-features` tests and moved imports.
- [x] 1.5 (loomwright, task): Add the neutral capability validation (`runtime/capabilities.ts`) before a pipeline starts in both composition roots: refuse configured MCP/skills/websearch/variant needs the runtime does not report with an error naming kind, capability and config key; keep `structuredHandoff: false` on the existing handoff extraction/repair path; add tests with `StubRuntime` capability overrides and verify opencode configs unchanged.
- [x] 1.6 (loomwright, task): Route clarification through the port: move/export the neutral `Ask` type, let `createRuntime`/adapter accept the injected ask and implement `ask`, let orchestration use `deps.ask` when present and otherwise `runtime.ask` (`pipeline/design.ts`), and keep pending records, timeouts, waiting heartbeat, events, Ctrl-C and `questions.md` unchanged; add runtime-ask tests and keep clarify tests green.
- [x] 1.7 (loomwright, task): Add the dependency-boundary check to `test/architecture.test.ts`: fail when orchestration directories (`pipeline`, `scheduler`, `gates`, `state`, `usage`, `events`) or `packages/tui/src` import opencode adapter/specific modules, allow only the adapter, neutral registry/composition seam and tests, and prove synthetic violation/allow cases plus the real tree.
- [x] 1.8 (loomwright, task): Write `docs/runtime-adapters.md` (port methods, capabilities, normalised events, model-id parsing, doctor/availability hooks, registry registration, StubRuntime usage, opencode-specific rendering/plugin notes, second-adapter checklist); add ADR `docs/decisions/0063-agent-runtime-port.md` and its row in `docs/decisions/README.md`; document `runtime.kind` in `README.md` and `docs/cli.md`; add docs assertions in `test/docs.test.ts`; add the patch changeset for `@loomwright/cli` under `.changeset/`.
- [x] 1.9 (loomwright, task): Refresh `test/timings.json` with `bun run test:timings` after the new test files, run the full gate `bun run check`, run `bun run build:plugin` only if plugin/policy files changed, and record every modified test with its reason for the final report.
- [x] fix-loomwright-1-1 (loomwright, review-fix): Fix review finding (packages/core/src/pipeline/context.ts:279): The new SessionSpec fields role, workingDir, permissions, skills, mcpGrants and timeoutMs are never populated from confi
- [x] fix-loomwright-1-2 (loomwright, review-fix): Fix review finding (packages/core/src/runtime/handoff.ts:50): A runtime with structuredHandoff:true that returns Turn.handoff is ignored; if its text has no JSON fence the pipeline a
- [x] fix-loomwright-1-3 (loomwright, review-fix): Fix review finding (packages/core/src/runtime/adapters/opencode/runtime.ts:594): If the timeout fires while the final GET is in flight after a completed turn, outcome is succeeded but failureKind timeo
- [x] fix-loomwright-1-4 (loomwright, review-fix): Fix review finding (packages/core/src/pipeline/context.ts:361): The spec says the adapter owns model-id parsing and orchestration MUST NOT parse model ids; docs/runtime-adapters.md als
- [x] fix-loomwright-1-5 (loomwright, review-fix): Fix review finding (packages/core/test/runtime-port.test.ts:474): No such tests exist for: `doctor output is unchanged`, `opencode modules exist only in the adapter`, `feature requiremen
- [x] test-loomwright (loomwright, test): Ensure every scenario of loomwright has a test
- [x] fix-loomwright-2-1 (loomwright, review-fix): Fix review finding (packages/core/src/doctor/doctor.ts:722): The provider scoping rule now lives twice. If one copy changes, doctor's stored-provider list and the credentials the ad
- [x] fix-loomwright-2-2 (loomwright, review-fix): Fix review finding (packages/core/src/runtime/types.ts:179): Failure classification and retry backoff use two copies of the same regex; adding or changing a matched status in one le
- [x] fix-loomwright-2-3 (loomwright, review-fix): Fix review finding (packages/core/src/runtime/registry.ts:55): A second adapter's availability hook would never run, and doctor/init would still hard-require the `opencode` tool inste
- [x] fix-loomwright-3-1 (loomwright, review-fix): Fix review finding (packages/core/src/runtime/rate-limit.ts:3): rate-limit.ts no longer exports RATE_LIMITED, though the spec requires neutral runtime/rate-limit.ts to keep its exports
- [x] fix-loomwright-3-2 (loomwright, review-fix): Fix review finding (packages/core/src/runtime/adapters/opencode/probe.ts:85): The import warning is lost when both auth import and models listing fail; the pre-change doctor reported both the `impor
- [x] fix-loomwright-3-3 (loomwright, review-fix): Fix review finding (packages/core/src/runtime/capabilities.ts:44): allModels does not include CustomAgent.model, so a config with agents[].model = "anthropic/claude-sonnet-5-5#fast" is no
- [x] fix-loomwright-3-4 (loomwright, review-fix): Fix review finding (packages/core/src/pipeline/context.ts:97): No test exercises this branch; the pipeline test only covers a built-in implementer, so drift from renderCustomAgent/cus
- [x] fix-loomwright-3-5 (loomwright, review-fix): Fix review finding (test/fixtures/scripted-runtime.ts:169): A delayed StubRuntime turn with a short configured turn timeout returns succeeded instead of timing out, unlike the open
- [x] fix-loomwright-4-1 (loomwright, review-fix): Fix review finding (packages/core/src/runtime/adapters/opencode/runtime.ts:635): If `start()` and `stop()` overlap before the child is spawned (`const p = runtime.start(); await runtime.stop(); await p
- [x] fix-loomwright-4-2 (loomwright, review-fix): Fix review finding (packages/core/src/pipeline/context.ts:92): The port request and the rendered `.opencode/agents/*.md` permissions are produced by two copies of the same logic, and 
- [x] fix-loomwright-5-1 (loomwright, review-fix): Fix review finding (packages/core/src/runtime/adapters/opencode/runtime.ts:486): If a caller passes a workingDir different from context.directory (the port allows it and only defaults when omitted), op — 2 failed attempts
- [x] fix-loomwright-5-2 (loomwright, review-fix): Fix review finding (packages/core/src/runtime/adapters/opencode/runtime.ts:296): Calling stop()/close() before the first start() leaves #events permanently aborted; a later start()/open() spawns the se
- [x] fix-loomwright-6-1 (loomwright, review-fix): Fix review finding (test/architecture.test.ts:258): The spec says only the adapter, the neutral registry/composition seam and tests may import adapter modules, but a direct
- [x] suite-loomwright-1 (loomwright, suite-fix): Fix the full-suite failures in loomwright
- [x] suite-loomwright-2 (loomwright, suite-fix): Fix the full-suite failures in loomwright

## Spec

Archived as `openspec/changes/archive/2026-12-21-introduce-agent-runtime-port-2`.

## Review findings

- review:loomwright: [nice] openspec/changes/introduce-agent-runtime-port-2/design.md:22 `packages/core/src/runtime/types.ts` requires `AgentSession.provider` (and `docs/runtime-adapters.md` documents it), while the design and ADR 0063 omit it. A second adapter implemented from the design would fail typechecking or skip the field orchestration uses for rate-limit grouping.
- review:loomwright: [nice] docs/deprecations.md:54 That module was moved to `runtime/adapters/opencode/env.ts`; the same stale path appears on lines 55 and 70, plus stale `opencode-features.ts`/`opencodeRequirement` comments in `packages/core/src/versions.ts` (lines 8, 21) and `packages/core/src/lock/lock.ts` (line 64). Readers following these references find dead paths.

## Risks and things not checked

- intake: Large cross-cutting refactor touching gate-sensitive areas (policy, plugin bundle, test stubs); acceptance requires no test weakened and unchanged public CLI surface.
- design: Manual verification is out of the factory unit tier: real-opencode E2E on 2.1.2 and 2.2.0, docs/e2e transcript re-record with no semantic diff, and bench run --repeat 3 / bench compare against the pre-change baseline must be done after landing.
- design: Expected modified tests must be justified in the report: adapter import paths after the module move, context-v3.test.ts runtime default now includes kind, and two literal AgentRuntime test doubles gain new methods.
- design: The existing opencode-compatibility spec still requires versions.ts/tools.ts checkTool("opencode", ...) bounds; those remain generic tool metadata while feature floors and availability move behind the adapter descriptor.
- design: Lockfile tools.opencode and bench environment opencode fields remain unchanged for compatibility; a second adapter will need an additive schema change later.
- design: policy/permissions.ts, paths/sandbox exceptions and render/workspace.ts stay opencode-specific because rendering behaviour must not change in this refactor.
- context-packs: Task 1.4's touches omit packages/core/test/lock.test.ts, which currently imports opencodeRequirement from ../src/opencode-features.ts; removing that old source file may break the test unless its import path is updated, which is outside the listed touches. Flagged in the 1.4 pack.
- context-packs: The spec's structuredHandoff: true direct-handoff scenario may require changes to packages/core/src/runtime/handoff.ts and/or pipeline/context.ts, neither of which appears in tasks 1.1 or 1.5 touches. Flagged in the 1.5 pack for the implementer/factory to resolve.
- context-packs: The spec's request-field scenario (role, workingDir, permissions, skills, mcpGrants, timeoutMs reaching the runtime) may need pipeline/context.ts population, which is not listed in any task's touches. Flagged in the 1.1 pack.
- context-packs: packages/core/test/opencode-adapter.test.ts does not exist in the current tree; the 1.3 pack treats it as a new adapter test file per the task touches.
- context-packs: Context packs were written from static file inspection and the approved spec/design; full gates and timing refresh are for implementation task 1.9, not this context-pack step.
- 1.2: test/timings.json was not refreshed, so new runtime-config.test.ts is untimed and only runs in the full suite, not test:affected.
- 1.2: Full bun run check/full test suite was not run locally; targeted suites and the unit tier passed.
- 1.2: No .opencode/ or factory.config.jsonc rendered workspace files were regenerated (per task scope).
- 1.1: Did not modify auth.ts or doctor.ts; they remain compatible and routing them through the port/registry is deferred to 1.3 as specified.
- 1.1: Full bun run test passed before the final one-line stop() guard change; targeted runtime/opencode suites and all static gates passed after it.
- 1.3: The original testAffected failure output was compacted and did not show the failing test; since it did not reproduce in repeated runs or the full suite, it may have been a transient/flaky failure. No test was skipped or weakened.
- 1.3: opencode-features.ts and its lock.test.ts import remain outside the adapter as planned for task 1.4.
- 1.7: Did not run the full bun run test suite; ran the targeted architecture suite and bun run test:affected instead.
- 1.7: The real tree still contains packages/core/src/opencode-features.ts and imports from doctor/workspace/cli sources; those importers are outside the orchestration/TUI boundary and remain allowed by this rule.
- 1.4: Did not run the full bun run test suite; ran format:check, lint, typecheck, test:affected, architecture test, and targeted core/CLI suites (all passing).
- 1.4: packages/core/src/versions.ts comments still mention `opencode-features.ts`; that file is outside this task's touches, so comments were left untouched.
- 1.5: Gap: spec scenario 'structured runtime returns a handoff directly' is not implemented because runtime/handoff.ts ignores Turn.handoff and promptForHandoff still parses the JSON fence; runtime/handoff.ts and pipeline/context.ts are outside this task's touches.
- 1.5: Full suite was run before the final test-only fix for the architecture import boundary; the architecture suite and test:affected were rerun afterward, but the full suite was not rerun after that test-only edit.
- 1.6: No changeset was added because .changeset is outside this task's allowed edit scope.
- 1.6: Did not run the opt-in real-opencode E2E or full check build; no plugin/policy files changed.
- 1.8: Did not run bun run build:plugin; no plugin or policy source changed.
- 1.8: Manual real-opencode E2E and bench verification remain outside this task.
- 1.9: bun run test:timings also shifted unrelated timing values due to machine variance; kept as Bun generated.
- 1.9: Manual post-landing checks remain environment-dependent and were not run: opt-in real-opencode E2E on 2.1.2/2.2.0 (AI_FACTORY_E2E=1/LOOMWRIGHT_E2E=1 bun test packages/cli/test/opencode-runtime.e2e.test.ts), docs/e2e transcript re-record with no semantic diff, and bench run --repeat 3 + bench compare against pre-change baseline.
- review:loomwright: Did not run `bun run check`, unit tests, typecheck, lint or the opt-in opencode E2E; the shell was permission-blocked.
- review:loomwright: Manual opencode parity checks from the design (real E2E, transcript re-record, bench compare) remain unverified.
- fix-loomwright-1-1: The opencode adapter still relies on rendered .opencode agent definitions for permissions/skills/MCP mapping, as documented in docs/runtime-adapters.md; the new fields are now available for other adapters
- fix-loomwright-1-1: Did not refresh test/timings.json (reserved for task 1.9)
- fix-loomwright-1-2: Did not check downstream callers beyond promptForHandoff; full test suite passed (2595 pass, 17 skip).
- fix-loomwright-1-2: test/timings.json was not refreshed since only an existing test file gained a test.
- fix-loomwright-1-3: Added race tests rely on short 30ms timeout and 100ms final-GET delays; they passed reliably in the full suite but are timing-based.
- fix-loomwright-1-4: Did not run the full `bun run test` suite; ran targeted suites plus docs and architecture tests, typecheck, lint and format checks.
- fix-loomwright-1-4: Config-level `providerIds` in `packages/core/src/config/schema.ts` still splits opencode-style ids; it is outside the cited finding but could matter if a future adapter accepts a different config model-id format.
- fix-loomwright-1-5: Did not run the full bun run test suite after adding tests; only the four touched suites were executed directly alongside the format, lint, and typecheck gates.
- fix-loomwright-1-5: The 'only expected tests are modified' scenario is checked via baseline test counts and expected test markers, since the final report is not stored in the repository.
- fix-loomwright-2-1: Did not run the full `bun run test` suite; ran format:check, lint, typecheck, auth-sync.test.ts and test/architecture.test.ts
- fix-loomwright-2-2: The internal (unexported) name RATE_LIMITED_ERROR in types.ts is gone; no other references were found.
- fix-loomwright-2-2: Did not run the full test suite (only rate-limit.test.ts and runtime-port.test.ts).
- fix-loomwright-2-3: No second adapter is registered yet, so production only exercises the opencode adapter path; the alternate-adapter proxy behavior is covered at the registry mapping level.
- fix-loomwright-2-3: Fresh init now runs workspace detection before reporting missing tools; error precedence for a broken detection plus missing tool is unchanged in existing tests but reordered.
- fix-loomwright-3-1: Did not run the full bun run test suite; ran lint, format:check, typecheck, and the runtime-port and rate-limit suites (23 pass).
- fix-loomwright-3-3: Full `bun run test` suite was not run; only the touched runtime-capabilities suite plus typecheck, format and lint.
- fix-loomwright-3-3: providerIds now also reports providers named only by a CustomAgent.model, which is intended but changes credential scoping inputs for such configs.
- fix-loomwright-3-4: Did not run the full bun run test suite locally; only packages/core/test/runtime-port.test.ts plus typecheck, lint and format:check were run.
- fix-loomwright-3-5: Skipped running the full bun run test suite; ran the runtime-port suite plus format, lint and typecheck gates.
- fix-loomwright-3-5: Timeout classification in the stub uses interrupted outcome to match the opencode adapter.
- fix-loomwright-4-1: Did not run the full repository test suite; ran the three affected runtime test files plus format, lint, and typecheck.
- fix-loomwright-4-1: stop() waits for an in-flight start to unwind, which during the readiness sleep can add up to the 200 ms poll interval.
- fix-loomwright-4-2: Did not run the full `bun run test` suite; ran format:check, lint, typecheck, and the runtime-port/render/architecture suites.
- fix-loomwright-5-1: The previous attempt's commit failure was git exit 128 with no code/gate output; all gates pass now and the changes remain staged for the factory to commit.
- fix-loomwright-5-2: Ran format:check, lint, typecheck and the touched suite (packages/core/test/opencode-activity.test.ts); did not run the full `bun run test` suite.
- fix-loomwright-6-1: Only test/architecture.test.ts was run directly; the full test suite will run in the post-task gate.
- suite-loomwright-1: The earlier full-suite output was compacted to pass lines containing "fail"/"error"; the actual failing test names were not visible in it and the full suite passed on every rerun before and after the change.
- suite-loomwright-1: Only the timing-sensitive tests added by the runtime-port change were hardened; other pre-existing flaky tests in the suite were not touched.
- suite-loomwright-2: Under artificial 3x concurrent full-suite load, unrelated timeout-sensitive tests (bench environment stub version and submodule parallel overlap) still failed; they were stable in single full-suite runs.
- suite-loomwright-2: Existing branch changeset covers this internal fix; no new changeset added.

## Usage

Total: 142.55M tokens (136.13M cache read, 346.9k out) · cost n/a over 46 sessions.

| Agent | Tokens | Share | Cost |
|---|---|---|---|
| reviewer | 68.12M | 48% | cost n/a |
| implementer-loomwright | 61.52M | 43% | cost n/a |
| architect | 11.50M | 8% | cost n/a |
| explorer | 977.1k | 1% | cost n/a |
| tester | 431.0k | 0% | cost n/a |
| orchestrator | 8.4k | 0% | cost n/a |

| Task or step | Tokens | Share | Cost |
|---|---|---|---|
| review:loomwright | 68.12M | 48% | cost n/a |
| suite-loomwright-2 | 10.99M | 8% | cost n/a |
| suite-loomwright-1 | 10.55M | 7% | cost n/a |
| context-packs | 7.17M | 5% | cost n/a |
| 1.1 | 6.23M | 4% | cost n/a |
| 1.3 | 5.84M | 4% | cost n/a |
| design | 4.22M | 3% | cost n/a |
| fix-loomwright-1-1 | 3.56M | 2% | cost n/a |
| 1.5 | 3.31M | 2% | cost n/a |
| 1.8 | 3.22M | 2% | cost n/a |
| fix-loomwright-1-5 | 3.08M | 2% | cost n/a |
| fix-loomwright-2-3 | 3.03M | 2% | cost n/a |
| fix-loomwright-4-2 | 1.58M | 1% | cost n/a |
| 1.6 | 1.31M | 1% | cost n/a |
| fix-loomwright-1-4 | 1.03M | 1% | cost n/a |
| explore:loomwright | 977.1k | 1% | cost n/a |
| 1.4 | 919.4k | 1% | cost n/a |
| 1.2 | 906.3k | 1% | cost n/a |
| fix-loomwright-3-4 | 892.5k | 1% | cost n/a |
| fix-loomwright-5-1 | 680.8k | 0% | cost n/a |
| fix-loomwright-4-1 | 638.1k | 0% | cost n/a |
| fix-loomwright-2-1 | 570.4k | 0% | cost n/a |
| fix-loomwright-6-1 | 484.2k | 0% | cost n/a |
| fix-loomwright-1-3 | 447.6k | 0% | cost n/a |
| test-loomwright | 431.0k | 0% | cost n/a |
| fix-loomwright-3-2 | 336.6k | 0% | cost n/a |
| fix-loomwright-3-5 | 321.0k | 0% | cost n/a |
| fix-loomwright-3-1 | 299.7k | 0% | cost n/a |
| 1.9 | 297.5k | 0% | cost n/a |
| 1.7 | 251.9k | 0% | cost n/a |
| fix-loomwright-5-2 | 220.3k | 0% | cost n/a |
| fix-loomwright-1-2 | 211.8k | 0% | cost n/a |
| fix-loomwright-3-3 | 201.9k | 0% | cost n/a |
| fix-loomwright-2-2 | 114.3k | 0% | cost n/a |
| reword | 110.0k | 0% | cost n/a |
| intake | 8.4k | 0% | cost n/a |

Top consumers: review:loomwright (68.12M), suite-loomwright-2 (10.99M), suite-loomwright-1 (10.55M), context-packs (7.17M), 1.1 (6.23M).
Retry overhead: 1.00M tokens (1%).
Wasted re-reads of unchanged files: 120.
