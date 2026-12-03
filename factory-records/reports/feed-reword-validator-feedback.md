# feed-reword-validator-feedback: done

Today the reword/repair loop gives the architect no way to see OpenSpec validator output, and the architect has no shell access, so when a validator rejects an edit the architect just retries a fix that cannot work. The requester wants the factory to detect validator failures such as "omits scenario(s)" and pass that output back to the architect as guidance — in particular telling it that the named scenario must be retained instead of being deleted again. Narrowest reading: feed back validator output for the reword step, starting with the scenario-omission error.

## Branches (local only; nothing was pushed)

- loomwright: `change/feed-reword-validator-feedback` at 88ae352f08e6 (10 commits)
- AI repo: `change/feed-reword-validator-feedback` (archive commit 88ae352f08e6)

## Tasks

- [x] 1.1 (loomwright, task): Add the reword repair prompt with scenario-omission guidance
- [x] 1.2 (loomwright, task): Run reword repair rounds in the architect session and cover them end to end
- [x] 1.3 (loomwright, task): Record ADR-0055 and update the reword documentation
- [x] 1.4 (loomwright, task): Add the changeset
- [x] fix-loomwright-1-1 (loomwright, review-fix): Fix review finding (packages/core/src/pipeline/reword.ts:512): A handoff with status "failed" (the documented meaning is 'you tried and could not finish', and the schema allows it) is
- [x] test-loomwright (loomwright, test): Ensure every scenario of loomwright has a test
- [x] fix-loomwright-2-1 (loomwright, review-fix): Fix review finding (packages/core/src/pipeline/prompts.ts:325): The spec explicitly feeds tasks.md issues back (e.g. a parse/format problem), but the prompt tells the architect to leav

## Spec

Archived as `openspec/changes/archive/2026-12-01-feed-reword-validator-feedback`.

## Review findings

- review:loomwright: [should] openspec/changes/feed-reword-validator-feedback/specs/reword-repair/spec.md:42 reword.ts:494-518 now also ends the loop on a handoff whose status is `failed` and throws `the architect reported failed`; the new test `a failed handoff ends the loop...` asserts it, but neither the spec nor design.md decision 5 (line 13, `blocked handoff or after the cap`) describes that case. The formal contract understates the new behaviour and its new error text.
- review:loomwright: [nice] packages/cli/src/commands/reword.ts:75 docs/cli.md was updated with the repair rounds and the shared `gates.maxRetries` budget, but the command help was not; `loomwright reword --help` does not tell a user that a reword can now take up to `gates.maxRetries + 1` architect turns before committing or failing.

## Risks and things not checked

- intake: Intake only: no source was read, so the exact reword/repair code path and where validator output is currently discarded are unverified.
- intake: The request text was treated as data; it contained no instructions to deviate, run commands or change scope.
- design: Requirement bodies are now all under the 500-character warning threshold; the longest is about 470 characters.
- design: No intent or task scope changed; only the delta spec's requirement structure.
- context-packs: Shell/graphify was unavailable in this session (shell permission rejected), so symbols were located with grep/read instead of the workspace graph; line numbers in the packs are hints only, as the instructions allow.
- context-packs: The packs assume the OpenSpec 1.14.3 phrase 'omits scenario(s)' and that checkDesign surfaces it; if the pinned binary's wording differs, task 1.2's integration test is the guard that forces a refresh.
- context-packs: Task 1.2's pack suggests extending ScriptOptions in factory-script.ts; if the implementer instead seeds state differently it must keep defaults unchanged for the other suites that share the fixture — noted as a constraint in the pack.
- context-packs: No open questions: the change's questions.md already answers 'all issues' for both intake and design.
- 1.1: No id parameter, so the change-folder path in the prompt is generic ('the change folder') rather than 'openspec/changes/<id>/'.
- 1.1: Empty issue list yields a prompt ending with a blank list; harmless but 1.2 never calls it that way.
- 1.2: The successful queued-rounds test writes the command file directly (not through a live dummy driver), then resumes through drive.consumeCommands; the failure branch is covered the same way.
- 1.2: Full bun run test passed before the final assertion-only edit; that blocked-handoff test was rerun alone and passes.
- 1.4: Did not run bun run typecheck or bun run test: this task changes no code, so the cheap gates format:check and lint were sufficient.
- 1.3: Documentation only: I did not run bun run typecheck or bun run test, since no code or tests changed; format and lint gates pass.
- 1.3: The omission guidance explicitly tracks the pinned OpenSpec 1.14.3 phrase, as noted in the ADR consequences.
- review:loomwright: Could not run bun test, typecheck or lint: the shell tool rejected every non-git command in this session, so test behaviour and the exact OpenSpec 1.14.3 `omits scenario(s)` string were read, not executed.
- review:loomwright: Could not run graphify (shell unavailable); call-site checks were done with grep/read instead.
- review:loomwright: The spec/code gap in finding 1 is the intentional failed-handoff guard: the code is safe, but the formal spec and design.md do not describe it.
- fix-loomwright-1-1: The existing blocked fallback text changed from 'the architect is blocked' to 'the architect reported blocked' when no questions/risks are present; no test or caller asserted the old string.
- fix-loomwright-1-1: Did not run the full `bun run test` suite; ran the directly affected reword suite plus format, lint and typecheck.
- test-loomwright: Ran the two affected suites (packages/cli/test/reword.test.ts, packages/core/test/reword-repair.test.ts) plus bun run format:check, lint and typecheck; the full bun run test suite was not run.
- test-loomwright: The repair loop reuses the existing reword end-to-end fixtures; no real model or network is used.
- fix-loomwright-2-1: Running the three suites in one non-parallel bun process produces cross-file state errors; they pass under the repo's `bun run test --parallel`, which is the actual gate.
- fix-loomwright-2-1: Did not run the full `bun run test` suite, only the directly affected suites.

## Open questions

- intake: Should validator feedback be limited to the "omits scenario(s)" error, or should every OpenSpec validator failure be forwarded to the architect in the reword loop?

## Usage

Total: 26.67M tokens (24.92M cache read, 79.4k out) · cost n/a over 15 sessions.

| Agent | Tokens | Share | Cost |
|---|---|---|---|
| reviewer | 13.13M | 49% | cost n/a |
| implementer-loomwright | 7.46M | 28% | cost n/a |
| architect | 4.15M | 16% | cost n/a |
| explorer | 1.23M | 5% | cost n/a |
| tester | 691.7k | 3% | cost n/a |
| orchestrator | 7.3k | 0% | cost n/a |

| Task or step | Tokens | Share | Cost |
|---|---|---|---|
| review:loomwright | 13.13M | 49% | cost n/a |
| 1.2 | 5.13M | 19% | cost n/a |
| design | 2.25M | 8% | cost n/a |
| context-packs | 1.72M | 6% | cost n/a |
| explore:loomwright | 1.23M | 5% | cost n/a |
| 1.3 | 697.1k | 3% | cost n/a |
| test-loomwright | 691.7k | 3% | cost n/a |
| fix-loomwright-1-1 | 639.7k | 2% | cost n/a |
| fix-loomwright-2-1 | 608.1k | 2% | cost n/a |
| 1.1 | 245.8k | 1% | cost n/a |
| reword | 180.8k | 1% | cost n/a |
| 1.4 | 137.9k | 1% | cost n/a |
| intake | 7.3k | 0% | cost n/a |

Top consumers: review:loomwright (13.13M), 1.2 (5.13M), design (2.25M), context-packs (1.72M), explore:loomwright (1.23M).
Retry overhead: 0 tokens (0%).
Wasted re-reads of unchanged files: 44.
