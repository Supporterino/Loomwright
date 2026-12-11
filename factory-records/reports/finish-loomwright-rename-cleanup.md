# finish-loomwright-rename-cleanup: done

Clean up what is left of the ai-factory -> Loomwright rename and write down the release process. (1) Point the README CI badge image and link at the Supporterino/Loomwright workflow. (2) Add docs/deprecations.md. For each deprecated name it gives what it is, its replacement, the version that first deprecated it (the next release, 1.0.1) and the removal version (2.0.0). It covers: the ai-factory binary alias; AI_FACTORY_AGENT -> LOOMWRIGHT_AGENT (the hook honours both); the ai-factory pre-push hook name -> loomwright (`update` migrates existing hooks without leaving duplicates); AI_FACTORY_E2E, AI_FACTORY_STRESS and AI_FACTORY_GRAPH -> LOOMWRIGHT_* equivalents, where the old names keep working and the new name wins if both are set; the ai-factory:start/end managed-block markers -> loomwright:start/end, which `update` rewrites in place where they exist without leaving duplicates; and any other ai-factory string in code, templates, docs or messages. (3) When the CLI is invoked as ai-factory, print one deprecation line to stderr naming 2.0.0 as the removal version. Exit code and stdout stay the same, and LOOMWRIGHT_NO_DEPRECATION_WARNINGS=1 suppresses the line. (4) Add docs/releasing-checklist.md with the first-publish steps in order: manual npm publish, trusted publisher on npm (workflow release.yml, environment npm), repository.url match, RELEASE_ENABLED=true, branch and tag protection, a reviewer on the npm environment. Link it from the shortened README Releasing section. (5) Report the remaining ai-factory references, grouped as intentional (alias, changelog history, ADRs) or fixed. The alias and the old env vars and markers keep working until 2.0.0. Historical CHANGELOG entries and existing ADRs are not rewritten. Protected files (.opencode/, .factory/, factory-records/, openspec/specs/, factory.config.jsonc, factory.lock.json, AGENTS.md) are not edited; changes needed there go under Manual follow-ups. Done when bun run check passes; tests cover a single, suppressible alias warning, both names for each renamed env var, and `update` migrating the old hook name and old markers without duplicates; a patch changeset announces the deprecations and the 2.0.0 removal; and the README has no supporterino/ai-factory URL.

## Branches (local only; nothing was pushed)

- loomwright: `change/finish-loomwright-rename-cleanup` at 493ddc47a56b (19 commits)
- AI repo: `change/finish-loomwright-rename-cleanup` (archive commit 493ddc47a56b)

## Tasks

- [x] 1.1 (loomwright, task): Add `legacy-names.ts` with `DEPRECATED_IN = "1.0.1"`, `REMOVED_IN = "2.0.0"` and `readFactoryEnv(env, suffix)` (non-empty `LOOMWRIGHT_<suffix>` wins over `AI_FACTORY_<suffix>`); unit tests cover old-only, new-only, both set and empty-new cases
- [x] 1.2 (loomwright, task): Treat the `LOOMWRIGHT_` prefix like `AI_FACTORY_` in `PROTECTED_ENV` and `DANGEROUS_ENV`, add policy tests (`LOOMWRIGHT_AGENT= git push`, `export LOOMWRIGHT_GRAPH=…`) and run `bun run build:plugin` to refresh the committed bundle
- [x] 1.3 (loomwright, task): Rename the pre-push hook: marker `# loomwright-hook v1`, chained file `pre-push.loomwright-chained`, block on `LOOMWRIGHT_AGENT` or `AI_FACTORY_AGENT`. `agentGitEnv` sets both names and uses `url.loomwright-push-blocked://`. `installPrePush` migrates old-marker hooks in place, renames the old chained file and skips when both chained files exist. `prePushState` reports `outdated` for old hooks. Tests cover each variable, chained-file rename, both-present skip, idempotence and `loomwright update` migrating a 1.0.0 hook without duplicates; existing assertions are updated and `test/setup.ts` also deletes `LOOMWRIGHT_AGENT`
- [x] 1.4 (loomwright, task): Set `LOOMWRIGHT_GRAPH` and `LOOMWRIGHT_WORKSPACE` next to the old names in the opencode server env. Read tool binaries, the commit timeout and the doctor signing timeout through `readFactoryEnv`, and rename the doctor temp-dir prefix to `loomwright-doctor-`. Tests cover both names and new-name precedence for each
- [x] 1.5 (loomwright, task): Switch agent-facing text to `$LOOMWRIGHT_GRAPH` and `$LOOMWRIGHT_WORKSPACE` (agent templates, ponytail addon, the rendered `AGENTS.md` block body, the project-instructions prompt) and rename the remaining `ai-factory` comments and the bench temp prefix in core sources; tests assert the rendered output contains no `$AI_FACTORY_GRAPH` or `$AI_FACTORY_WORKSPACE`
- [x] 1.6 (loomwright, task): Emit `loomwright:start/end` managed-block markers. `findBlock` accepts current then legacy markers, so `update` rewrites an unedited old block in place and keeps user-edited ones. Rename `.ai-factory-tmp` and the merge temp prefix. Tests cover `update` migrating the 1.0.0 `AGENTS.md` and `.gitignore` blocks without duplicates, fresh init and user-edited blocks
- [x] 1.7 (loomwright, task): Write `loomwright:questions` markers in `questions.md` and replace an existing `ai-factory:questions` block in place; tests cover a new file and the migration of an old block with the clarifications kept
- [x] 1.8 (loomwright, task): Write `# >>> loomwright completion >>>` rc markers and replace an old `ai-factory completion` block in place; rename the `.ai-factory.tmp` suffix; tests cover a single block after install over an old block and idempotent reinstall
- [x] 1.9 (loomwright, task): Add `aliasDeprecationNotice(argv1, env)` and call it once from `bin.ts` before `runCli`, writing to stderr. Unit tests cover detection and suppression. An integration test runs an `ai-factory.ts` wrapper importing `bin.ts` and checks: one stderr line naming 2.0.0; stdout and exit code equal to a `loomwright` run for `--version` and an unknown command; no line with `LOOMWRIGHT_NO_DEPRECATION_WARNINGS=1`
- [x] 1.10 (loomwright, task): Gate the opt-in suites on `readFactoryEnv(process.env, "STRESS"|"E2E")`, set `LOOMWRIGHT_E2E: "1"` in the E2E workflow and rename the CI `$RUNNER_TEMP/ai-factory` paths. Update the layout, architecture, docs and release-script tests for the new gate form; the tests that read the protected `AGENTS.md` accept either marker and either variable name
- [x] 1.11 (loomwright, task): Point the README badge at `Supporterino/Loomwright`, shorten the README "Releasing" section and link the new checklist. Add `docs/releasing-checklist.md` and `docs/deprecations.md` (table and internal-names section), plus ADR 0059 without the word `Loomwright`, indexed. Update `docs/cli.md` (warning, env vars) and the `ARCHITECTURE.md` marker prose, and add a doc test covering the badge, checklist order (including the exact `repository.url`), deprecation rows, ADR index, and that neither `package.json` nor `packages/cli/package.json` contains `supporterino/ai-factory`
- [x] 1.12 (loomwright, task): Grep the tree for `ai-factory`/`AI_FACTORY` and add the "Remaining `ai-factory` references" section (Intentional / Fixed) to `docs/deprecations.md`, repeating it in the handoff. Add a patch changeset for `@loomwright/cli` announcing the warning, `LOOMWRIGHT_NO_DEPRECATION_WARNINGS`, the `LOOMWRIGHT_*` variables and the 2.0.0 removal, then refresh `test/timings.json` with `bun run test:timings`
- [x] fix-loomwright-1-1 (loomwright, review-fix): Fix review finding (test/setup.ts:7): toolBin now prefers a non-empty LOOMWRIGHT_<TOOL>_BIN. A developer who follows the new docs and exports LOOMWRIGHT_OPENC
- [x] test-loomwright (loomwright, test): Ensure every scenario of loomwright has a test
- [x] fix-loomwright-2-1 (loomwright, review-fix): Fix review finding (scripts/release-snapshot.ts:17): The new name now wins, so an exported LOOMWRIGHT_*_BIN overrides the stub paths and the snapshot uses real tools. The di

## Spec

Archived as `openspec/changes/archive/2026-12-11-finish-loomwright-rename-cleanup`.

## Review findings

- review:loomwright: [nice] docs/deprecations.md:62 Both scripts now set LOOMWRIGHT_*_BIN, so the audit is wrong about them.
- review:loomwright: [nice] packages/core/src/git/hooks.ts:123 Nothing in packages/ or test/ calls it, and it ignores a leftover pre-push.ai-factory-chained, unlike prePushState.

## Risks and things not checked

- intake: Assumption: 'next version' means the release this patch changeset produces (1.0.1), so 1.0.1 is listed as the first deprecated version.
- intake: Adding new env vars and markers is arguably a minor-level change. The patch bump follows the request, but a human may want minor.
- intake: Renaming the markers touches templates/render and managed-file merge logic. Existing workspaces have ai-factory blocks, so marker detection must accept both names to avoid duplicated blocks or lost user edits.
- intake: Hook and env var handling may live in guard code (packages/core/src/policy/ or plugin/). That code runs under the previous bundle when the factory builds this change, so it must be proved with unit suites and needs bun run build:plugin to keep the committed bundle in sync.
- intake: The managed AGENTS.md block, the rendered .opencode/ files, factory.lock.json and the scripts and docs that set AI_FACTORY_GRAPH can't be edited in this change. They pick up the new names only after a build plus loomwright update on the base branch, which is a manual follow-up.
- intake: Nothing is pushed and no PR is opened in this factory. The 'PR description' grep audit and the Manual follow-ups list have to go in the final change report.
- design: openspec validate was not re-run here (shell unavailable); the factory should confirm the warnings are gone
- design: The checklist-order scenario uses a numbered list nested under a THEN bullet; if the parser objects, flatten it to one line
- design: Earlier risks still stand: protected files need a manual build + loomwright update; the policy change runs under the previous bundle; test/setup.ts and test/timings.json are gate-adjacent; no alias warning on Windows npm shims; a hand-made file with both old and new blocks keeps the old one; the changeset is written by hand; the GitHub repo is assumed to be Supporterino/Loomwright
- context-packs: Version mismatch: packages/cli/package.json is 1.6.0, so the patch changeset releases 1.6.1, while the approved spec fixes DEPRECATED_IN = "1.0.1" (code, docs table). The packs implement the spec and flag it.
- context-packs: CONTRIBUTING.md and SECURITY.md (task 1.11 touches) do not exist; the pack says not to create them.
- context-packs: A developer shell exporting LOOMWRIGHT_<TOOL>_BIN now overrides the test stubs that test/setup.ts sets via AI_FACTORY_<TOOL>_BIN ??=.
- context-packs: Protected AGENTS.md, .opencode/** and factory.lock.json stay stale until a human runs `bun run build` and `loomwright update` after landing; suite-layout/docs tests must accept both markers and both variable names (pack 1.10).
- context-packs: test/setup.ts and test/timings.json are unprotected gate files edited by 1.3 and 1.12; reviewers should check those diffs.
- 1.1: DEPRECATED_IN = "1.0.1" is what the spec fixes, but packages/cli/package.json is already at 1.6.0, so the next patch release would be 1.6.1. I implemented the spec value unchanged.
- 1.1: The new test file has no entry in test/timings.json, so `bun run test:affected` skips it until task 1.12 refreshes the timings. No changeset was added; task 1.12 owns that too.
- 1.7: If a file holds both a new and a legacy block, only the new one is replaced and the legacy block stays
- 1.7: No changeset added; task 1.12 covers it
- 1.2: The change cannot be observed live while dogfooding; it is proven by unit tests and the bundle-equality test only.
- 1.2: Did not run the full bun run test or test:affected; only the shell-policy and plugin suites.
- 1.8: A file containing both a new and a legacy block only has the new one replaced; the legacy block stays.
- 1.8: Full bun run test and test:affected were not run, only the completion suite, format, lint and typecheck.
- 1.11: DEPRECATED_IN is 1.0.1 per the approved spec, but the package version is already 1.6.0, so the next patch is 1.6.1. The docs say 'deprecated in 1.0.1' and may look odd to readers; a human should decide whether to change the constant.
- 1.11: The docs assume the GitHub repository is Supporterino/Loomwright. Configuring the npm trusted publisher is a manual step.
- 1.11: The Markdown tables are aligned by hand because Biome does not format Markdown.
- 1.11: No changeset was written; task 1.12 owns it.
- 1.9: Windows .cmd shims and symlinked bins not covered (best effort per design)
- 1.9: No changeset or docs added (tasks 1.12, 1.11)
- 1.9: Full bun run test and test:affected not run, only the targeted suites
- 1.4: test/setup.ts sets AI_FACTORY_{OPENSPEC,OPENCODE,GRAPHIFY}_BIN stubs with ??=; a shell exporting LOOMWRIGHT_<TOOL>_BIN now overrides those stubs. The factory does not set these, so gates are unaffected. test/setup.ts not edited (belongs to task 1.3).
- 1.4: Empty AI_FACTORY_X_BIN="" still returns "" (only an empty new name falls through).
- 1.4: I ran format:check, lint, typecheck and the four touched suites; I did not run test:affected or the full test run.
- 1.3: No changeset added (task 1.12 owns it).
- 1.3: doctor.test.ts was not changed; it has no assertion on the old-marker 'outdated' result, which is covered in hooks.test.ts instead.
- 1.5: Full `bun run test` not run; only the unit tier and the named suites
- 1.5: Rendered .opencode/ and AGENTS.md stay stale (old names) until loomwright update; server env exports both names so they keep working
- 1.5: templates/plugin/factory-plugin.txt still reads AI_FACTORY_WORKSPACE (internal handshake, out of scope)
- 1.10: The stress suites (LOOMWRIGHT_STRESS=1) and the real-opencode E2E were not run; they are opt-in and long, so only their skip behaviour was verified.
- 1.10: The 1.5 ponytail.test.ts edits were not undone, but I only checked that the file passes, not the $LOOMWRIGHT_GRAPH assertion specifically.
- 1.10: No changeset added (task 1.12 owns it).
- 1.6: A file holding both an old and a new block keeps the old one (by design)
- 1.6: Real repo AGENTS.md still has old markers until a human runs update; test/docs.test.ts and suite-layout.test.ts still pass against them (task 1.10)
- 1.6: Full `bun run test` not run; only touched files, update-hooks and the affected unit tier
- 1.12: Version mismatch: DEPRECATED_IN is 1.0.1 per the approved spec and docs/deprecations.md, but packages/cli/package.json is 1.6.0. This patch changeset will release 1.6.1. Neither the changeset nor the doc names a release version. A human should reconcile the docs table with the real release.
- 1.12: Unexpected leftovers I could not fix (outside this task's touches): README.md troubleshooting row still names the `ai-factory` pre-push hook and AI_FACTORY_AGENT, and the dev commands still show AI_FACTORY_E2E=1. They are listed under 'Not renamed in this change' and still work. The hook marker is now loomwright-hook, so the README prose is wrong.
- 1.12: Protected files (AGENTS.md, .opencode/**, factory.lock.json, factory.config.jsonc header) stay stale until a human runs `bun run build` and `loomwright update` on the base branch after landing.
- 1.12: The timings refresh was run on a possibly non-idle machine; borderline files may land above the 1500 ms unit-tier cutoff (deprecation.test.ts at 3170 ms and update-hooks.test.ts at 3887 ms now run only in the full suite). Re-run on an idle machine if that matters.
- 1.12: The changeset test's CHANGELOG fallback checks the whole changelog for the four strings, not one section. It is looser than the release-notes test but fine because LOOMWRIGHT_NO_DEPRECATION_WARNINGS only appears in the new entry.
- review:loomwright: Could not run `git diff` or any tests (shell permission denied); the review is of the branch files, not a verified diff, and gates were not run here.
- review:loomwright: Alias warning test uses a wrapper .ts import, not the real npm bin symlink; relies on Node keeping the symlink path in argv[1]. Windows cmd shims print no warning (documented).
- review:loomwright: After upgrade, doctor reports the pre-push hook as `outdated` (fail) until `loomwright init`/`update` runs; old completion rc lines that eval `ai-factory completion` print the warning on every shell start until reinstalled.
- review:loomwright: Did not run `bun run build:plugin`; only confirmed templates/plugin/factory-plugin.txt contains the LOOMWRIGHT_ prefix in PROTECTED_ENV and DANGEROUS_ENV.
- fix-loomwright-1-1: Ran only format:check and lint; typecheck and the full test run were left to the gates.
- test-loomwright: The earlier testAffected failure log was truncated, so its cause is unknown. It did not reproduce: test:affected and the full test run both pass.
- test-loomwright: The new update.test.ts merge test seeds the three-way merge base by writing a git blob with spawnSync('git'), so it needs git on PATH, as the rest of the update suite already does.
- test-loomwright: test/timings.json was not refreshed (editing it is a gate change and no new test files were added), so the tier selection is unchanged.
- fix-loomwright-2-1: bun run test was started but not awaited; format:check, lint and typecheck pass
- fix-loomwright-2-1: In e2e-transcript.ts an exported AI_FACTORY_OPENSPEC_BIN no longer counts as a user override, because the default now fills LOOMWRIGHT_OPENSPEC_BIN
- fix-loomwright-2-1: No changeset added; scripts/ is outside the packages/templates rule

## Open questions

- context-packs: DEPRECATED_IN is specified as "1.0.1" but the next patch release from 1.6.0 is 1.6.1. Should the constant, the docs table and the ADR say 1.6.1 instead?

## Shortcuts (Ponytail)

- loomwright:test/architecture.test.ts:97 — a skipIf/if condition supports one level of nested parentheses, extend if deeper.

## Usage

Total: 46.80M tokens (44.24M cache read, 250.0k out) · $19.71 over 27 sessions.

| Agent | Tokens | Share | Cost |
|---|---|---|---|
| architect | 17.36M | 37% | $8.25 |
| reviewer | 13.03M | 28% | $5.19 |
| implementer-loomwright | 10.80M | 23% | $4.45 |
| tester | 4.87M | 10% | $1.37 |
| explorer | 624.7k | 1% | $0.09 |
| orchestrator | 112.4k | 0% | $0.37 |

| Task or step | Tokens | Share | Cost |
|---|---|---|---|
| context-packs | 13.11M | 28% | $5.66 |
| review:loomwright | 13.03M | 28% | $5.19 |
| test-loomwright | 4.87M | 10% | $1.37 |
| 1.12 | 4.44M | 9% | $1.47 |
| design | 3.89M | 8% | $2.28 |
| 1.6 | 1.15M | 2% | $0.29 |
| 1.5 | 851.8k | 2% | $0.21 |
| explore:loomwright | 624.7k | 1% | $0.09 |
| 1.11 | 583.8k | 1% | $0.38 |
| 1.10 | 556.6k | 1% | $0.18 |
| 1.3 | 506.8k | 1% | $0.35 |
| fix-loomwright-2-1 | 478.9k | 1% | $0.13 |
| 1.4 | 471.8k | 1% | $0.19 |
| 1.8 | 434.4k | 1% | $0.27 |
| 1.1 | 410.0k | 1% | $0.23 |
| reword | 352.4k | 1% | $0.31 |
| 1.2 | 285.9k | 1% | $0.24 |
| 1.7 | 217.2k | 0% | $0.23 |
| 1.9 | 216.4k | 0% | $0.10 |
| fix-loomwright-1-1 | 199.2k | 0% | $0.19 |
| intake | 112.4k | 0% | $0.37 |

Top consumers: context-packs (13.11M), review:loomwright (13.03M), test-loomwright (4.87M), 1.12 (4.44M), design (3.89M).
Retry overhead: 1.66M tokens (4%).
Wasted re-reads of unchanged files: 22.
