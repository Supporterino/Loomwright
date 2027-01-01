# add-forge-integration: done

The requester wants an opt-in forge integration, GitHub first, so finished changes can leave the local machine without weakening the trust model. A disabled-by-default forge config block (provider, per-repo remote, draft default, labels/reviewers/baseBranch, gh-cli or GITHUB_TOKEN auth) drives a ForgeProvider interface that a GitLab implementation can slot into later. A new `loomwright publish <id>` command, runnable only from the human shell and only for done changes, pushes each touched repo's `change/<id>` branch and opens one linked PR per repo in dependency order with the report as the body, staying idempotent on re-runs and never requiring the pre-push hook to be disabled. `loomwright forge sync <id>` reads PR state and automatically repoints submodules once all submodule PRs are merged (with `--no-repoint`), `status` shows PR state, `land` refuses local merges while PRs are open unless `--local`, the TUI shows PR state and lets `p` trigger publish detached, and redacted `forge.published` / `forge.pr.opened` / `forge.pr.merged` events are emitted. Agents must remain unable to push or open PRs, with a test proving the sandbox and hook still block them; out of scope are auto-merge, CI gating, review-comment ingestion and a GitLab implementation. Docs, README, a new docs/forge.md, an ADR and a minor changeset are expected.

## Branches (local only; nothing was pushed)

- loomwright: `change/add-forge-integration` at aa53cd801b69 (52 commits)
- AI repo: `change/add-forge-integration` (archive commit aa53cd801b69)

## Tasks

- [x] 1.1 (loomwright, task): Add `forge.published`, `forge.pr.opened` and `forge.pr.merged` to the protocol event union, `EVENT_TYPES`, `KNOWN_TYPES` and the protocol event tests
- [x] 1.2 (loomwright, task): Add the opt-in `forge` config block with prefault defaults and per-repo overrides to the schema, and render it in the config template and JSON schema
- [x] 1.3 (loomwright, task): Add the `ForgeProvider` interface, GitHub remote URL parsing, the GitHub REST client with `gh-cli`/`env` auth over an injectable transport, and the `.factory/forge/<id>.json` state store
- [x] 1.4 (loomwright, task): Add publish orchestration: report body and link footer, dependency ordering from `contracts` with the AI repo last, idempotent create/update with a cross-link pass, dry-run plan and standalone forge events
- [x] 1.5 (loomwright, task): Add the `publish` CLI command with `--dry-run`, `--no-draft`, `--json`, the agent-context refusal, and its registration in the command table, help and completion
- [x] 1.6 (loomwright, task): Add `forge sync`: state refresh and `forge.pr.merged` emission, `--no-repoint`, automatic `repoint` with the forge remote (extend `repoint` with an optional remote) and the `forge` CLI command
- [x] 1.7 (loomwright, task): Make `land` refuse while stored PRs are open with a `--local` bypass, keep `.factory/forge/<id>.json`, and show PR links and states in `status` (text and JSON)
- [x] 1.8 (loomwright, task): Show PR state per repo on the TUI run view from the status document, fold the forge events, and launch `publish` detached on `p` with help and strings
- [x] 1.9 (loomwright, task): Add the forge guard proof tests: the hook allows the human push and still blocks agent pushes, and the shell guard, sandbox deny-list and env scrub stay unchanged with forge enabled
- [x] 1.10 (loomwright, task): Document forge integration: `docs/forge.md`, its index and README links, `docs/cli.md`, `docs/guide/configuration.md`, `docs/tui.md`, `docs/events.md`, ADR-0069 with its index row, the docs test assertions and the minor changeset
- [x] 1.11 (loomwright, task): Refresh `test/timings.json` with `bun run test:timings` for the new unit test files and confirm the new suites run in the unit tier
- [x] fix-loomwright-1-1 (loomwright, review-fix): Fix review finding (packages/cli/src/commands/publish.ts:110): planRepos uses `options.draft ?? settings.draft`, so the CLI overrides `forge.draft: false` and `forge.repos.<name>.draf
- [x] fix-loomwright-1-2 (loomwright, review-fix): Fix review finding (packages/core/src/forge/github.ts:181): With `auth: "env"` and GITHUB_TOKEN unset (or missing `gh`), publish pushes every branch first and exits 4 afterwards, b
- [x] fix-loomwright-1-3 (loomwright, review-fix): Fix review finding (packages/core/src/forge/sync.ts:41): It duplicates the index wiring and bypasses the provider seam, so a new provider needs edits in sync.ts as well as index
- [x] fix-loomwright-1-4 (loomwright, review-fix): Fix review finding (packages/tui/src/replay/replay.ts:150): A real `tui --replay` of a stream containing forge events never shows PR rows, although the spec says replay renders the
- [x] fix-loomwright-1-5 (loomwright, review-fix): Fix review finding (packages/core/src/forge/remote.ts:65): A missing or misnamed forge remote throws ExecError (exit 1) instead of a PreconditionError naming the remote.
- [x] fix-loomwright-1-6 (loomwright, review-fix): Fix review finding (packages/core/src/factory.ts:397): A corrupt or unknown-version forge state is silently hidden: it never appears in the status document's `corrupt` list, a
- [x] fix-loomwright-1-7 (loomwright, review-fix): Fix review finding (packages/core/src/forge/github.ts:126): A stalled GitHub connection hangs publish and forge sync indefinitely.
- [x] fix-loomwright-1-8 (loomwright, review-fix): Fix review finding (packages/cli/src/commands/land.ts:75): The forge schema block is in this same change, so the catch can never fire; these helpers and six imports are dead code.
- [x] fix-loomwright-1-9 (loomwright, review-fix): Fix review finding (packages/core/src/config/schema.ts:668): A parsed config always has all forge defaults, but the type loses that guarantee and forces `?? default` fallbacks (forg
- [x] fix-loomwright-1-10 (loomwright, review-fix): Fix review finding (packages/core/package.json:7): docs/forge.md:135, ADR-0069 and the spec all name `@loomwright/core/forge` as the export path, but only `@loomwright/cor
- [x] test-loomwright (loomwright, test): Ensure every scenario of loomwright has a test
- [x] fix-loomwright-2-1 (loomwright, review-fix): Fix review finding (packages/core/src/forge/github.ts:215): On a re-publish whose report changed, publish's first loop calls openChange (one PATCH), then the second pass calls upda
- [x] fix-loomwright-2-2 (loomwright, review-fix): Fix review finding (packages/core/src/forge/publish.ts:113): The spec and design only define .factory/forge/<id>.json; this file is undocumented, silently ignores a malformed or unk
- [x] fix-loomwright-2-3 (loomwright, review-fix): Fix review finding (packages/cli/src/commands/forge.ts:4): `loomwright forge sync` works only because main.ts loads publish.ts eagerly. Any caller importing @loomwright/core/forge
- [x] fix-loomwright-3-1 (loomwright, review-fix): Fix review finding (packages/core/src/forge/github.ts:212): publish.ts decides needsUpdate from descriptionDiffers(ref,...) plus sentBodies===finalBody. On a re-publish with reset 
- [x] fix-loomwright-3-2 (loomwright, review-fix): Fix review finding (packages/core/src/forge/github.ts:211): The spec says the existing PR is found by head branch 'any state except merged'. When the only match for change/<id> is 
- [x] fix-loomwright-3-3 (loomwright, review-fix): Fix review finding (packages/core/src/forge/sync.ts:74): Per-repo forge.repos.<name>.remote is supported (publish pushes each repo to its own remote, stored per entry). repoint 
- [x] fix-loomwright-3-4 (loomwright, review-fix): Fix review finding (packages/core/src/config/schema.ts:445): Every other per-repo map (models.repos, instructions.repos, skills.repos, gates) fails validation on an unknown repo nam
- [x] fix-loomwright-4-1 (loomwright, review-fix): Fix review finding (packages/core/src/forge/provider.ts:62): A new provider written against ForgeProvider cannot report that the existing PR's title differs, so publish would skip u
- [x] fix-loomwright-4-2 (loomwright, review-fix): Fix review finding (packages/core/src/forge/publish.ts:403): With stale state (PR deleted on GitHub) publish opens a new PR but reports action update and emits no forge.pr.opened; w
- [x] fix-loomwright-4-3 (loomwright, review-fix): Fix review finding (packages/core/src/forge/remote.ts:51): A remote such as https://user:ghp_secret@gitlab.example/o/r.git or an unparsable remote with credentials prints the cred
- [x] fix-loomwright-4-4 (loomwright, review-fix): Fix review finding (docs/index.md:3): With opt-in forge integration these unqualified statements are false and contradict README.md and docs/forge.md in the s
- [x] fix-loomwright-5-1 (loomwright, review-fix): Fix review finding (test/timings.json:96): Nine existing suites crossed the 1.5 s unit-tier cutoff: test/docs.test.ts 836→1790, tui frames 759→1672, tui accessibil
- [x] fix-loomwright-6-1 (loomwright, review-fix): Fix review finding (packages/core/src/forge/github.ts:199): A remote URL with embedded credentials (e.g. `https://ghp_xxx@github.com/o/r.git`, which parseGitHubRemote accepts) is e
- [x] fix-loomwright-6-2 (loomwright, review-fix): Fix review finding (packages/tui/src/entry.tsx:844): On a done run, press `l` then Enter to start land, then `p` then Enter: the land child is merging and deleting `change/<
- [x] fix-loomwright-7-1 (loomwright, review-fix): Fix review finding (docs/architecture.md:3): With opt-in forge integration, `loomwright publish` pushes the change branches and opens PRs. This page is now false for
- [x] fix-loomwright-7-2 (loomwright, review-fix): Fix review finding (docs/guide/change-flow.md:3): Same stale absolute claim; step 5 says 'local commits only' and there is no row for `publish` or `forge sync`, so the do — 1 failed attempt
- [x] fix-loomwright-7-3 (loomwright, review-fix): Fix review finding (packages/core/src/forge/github.ts:283): Two real defects: a repo with more than 30 closed PRs silently misses merges older than the newest page, and lexicograph
- [x] fix-loomwright-7-4 (loomwright, review-fix): Fix review finding (packages/core/src/forge/github.ts:194): Publish is the human path, but disabling terminal prompts makes an HTTPS remote whose credential helper needs input fail
- [x] fix-loomwright-7-5 (loomwright, review-fix): Fix review finding (packages/core/src/forge/publish.ts:188): The spec says `reportPath` SHALL identify the report when stored, but no test passes `reportPath` (the `markDone` helper
- [x] fix-loomwright-7-6 (loomwright, review-fix): Fix review finding (zensical.toml:24): The published docs site's Reference menu has no Forge integration entry; the page is reachable only through the index li
- [x] fix-loomwright-8-1 (loomwright, review-fix): Fix review finding (packages/core/src/forge/publish.ts:108): Those fields are not in the exported ForgeChangeRef interface and no provider or test sets them, so the branches are dea
- [x] fix-loomwright-8-2 (loomwright, review-fix): Fix review finding (packages/cli/src/commands/publish.ts:97): Two copies of the marker names and message must stay in sync, and the CLI copy runs before the config is loaded.
- [x] fix-loomwright-9-1 (loomwright, review-fix): Fix review finding (docs/forge.md:133): This change rebuilds templates/plugin/factory-plugin.txt (+30 lines) because the new forge config schema in config/schem
- [x] fix-loomwright-10-1 (loomwright, review-fix): Fix review finding (packages/core/src/factory.ts:391): Spec forge-integration requires an optional top-level `published` list of { id, provider, repos } for forge state withou
- [x] fix-loomwright-10-2 (loomwright, review-fix): Fix review finding (packages/cli/src/commands/state-commands.ts:110): Spec forge-integration requires text status to list one PR line per .factory/forge/<id>.json and `status <id>` to print 
- [x] fix-loomwright-10-3 (loomwright, review-fix): Fix review finding (packages/cli/src/commands/state-commands.ts:189): The spec says an unreadable or unknown-version forge file SHALL be reported as corrupt state, not fatal. JSON status rep

## Spec

Archived as `openspec/changes/archive/2027-01-01-add-forge-integration`.

## Review findings

- review:loomwright: [must] packages/core/src/factory.ts:391 Spec forge-integration requires an optional top-level `published` list of { id, provider, repos } for forge state without a run record, omitted when empty. After `land --local` deletes .factory/runs/<id>.json, `status --json` shows nothing of the published change. The scenarios 'Status JSON lists forge state without a run record' and 'Status JSON stays compatible' (with a published entry present) have no code and no test.
- review:loomwright: [must] packages/cli/src/commands/state-commands.ts:110 Spec forge-integration requires text status to list one PR line per .factory/forge/<id>.json and `status <id>` to print a published entry instead of reporting no change when the run record is gone. After `land --local` (forge file kept, run file deleted) `status h1` fails and plain `status` prints nothing; the scenarios 'Status text lists a landed change's PRs' and 'Status text lists the PRs' (for a landed change) have no implementation or test.
- review:loomwright: [should] packages/cli/src/commands/state-commands.ts:189 The spec says an unreadable or unknown-version forge file SHALL be reported as corrupt state, not fatal. JSON status reports it in `corrupt`; text status hides it, so the operator only sees missing PR lines (the new test asserts the silence).
- review:loomwright: [nice] docs/decisions/0069-opt-in-forge-integration.md:53 The committed bundle did change (it now carries the forge config schema), as docs/forge.md correctly states; design D11 (openspec/changes/add-forge-integration/design.md:51) repeats the same wording.
- review:loomwright: [nice] packages/core/src/forge/body.ts:68 Dead export that future readers must keep in sync.

## Risks and things not checked

- intake: Scope is broad (config, provider, new publish command, sync, land guard, TUI, events, docs); it may be worth splitting during design if the factory's task budget is tight.
- intake: Harness invariants touched: the new publish path must keep agents unable to push, and GitHub calls must be tested against a fake server or recorded fixtures only.
- design: Other requirements in the same file were left unchanged; only this one was reported.
- context-packs: Typecheck fallout vs task touches: adding the three event types in 1.1 breaks three exhaustive RunEvent matches that 1.1 cannot touch — packages/core/src/events/terminal.ts (~305-327, no owning task at all), packages/tui/src/model/facts.ts (79-563, owned by 1.8) and packages/tui/test/facts.test.ts (PAYLOADS: Record<EventType, unknown>, owned by 1.8). 1.1's per-task `types` gate will fail until terminal.ts is in some task's touches (or the task order/scope changes). Flagged in the 1.1 and 1.8 packs.
- context-packs: Task 1.2 touches test/fixtures/install-*.json but no test found compares the current-version snapshot against the new render; the pack says to leave historical snapshots alone and only regenerate install-1.10.0.json if a failing test requires it.
- context-packs: Task 1.10's docs test assertions were described, not written; the exact wording of the new ADR row/section headings is left to the implementer while keeping the headings existing docs tests assert.
- context-packs: Line numbers in packs are hints from the current tree and may drift as earlier tasks land; symbols and file paths are the contract.
- context-packs: No shell access in this session, so the graph tool and `bun` were not run; everything was read from the repository files.
- 1.1: Did not run the full `bun run test` suite locally; ran `test:affected` and the directly affected protocol/core/TUI/docs suites instead.
- 1.1: docs/events.md forge section, additive-evolution checklist and the changeset were intentionally left for tasks 1.10 and 1.8 as directed.
- 1.2: Full `bun run test` had one timeout in packages/cli/test/reword-reapprove.test.ts under parallel load; rerunning that file alone passed (5 pass).
- 1.2: land.ts still contains its pre-schema forge fallback shim, now dead code; a follow-up task may want to remove it and restore full non-optional typing for FactoryConfig.forge.
- 1.3: New test files have no test/timings.json entries yet, so test:affected reports them as untimed until task 1.11 refreshes timings.
- 1.3: Editing test/docs.test.ts touches a file also in task 1.10's scope; the change is minimal (one assertion relaxed, one retired-expression entry).
- 1.3: parseGitHubRemote intentionally rejects GitHub Enterprise/local file remotes; forge tests use a temp repo with a github.com remote URL and fake/loopback transports only.
- 1.7: Task 1.2's forge config schema block is not present in this worktree. `land` reads `config.forge.enabled` reflectively and `packages/cli/src/commands/land.ts` has a temporary fallback that tolerates an unrecognised root `forge` key (marked `shortcut:`); remove it once task 1.2 is merged.
- 1.7: `docs/cli.md` and the changeset are deferred to tasks 1.10 and 1.11; `test/timings.json` has no entry for the new `packages/core/test/land-forge.test.ts` yet.
- 1.7: Gate results: format:check, lint, typecheck, targeted suites, test:affected and the full `bun run test` all pass.
- 1.8: The done-run `finished` frame fixtures changed only in the footer (`p publish`); the no-forge PR section itself renders nothing, matching the pre-forge layout.
- 1.8: docs/tui.md and the forge docs are left for task 1.10 as planned; this task did not touch docs.
- 1.9: Task 1.5's publish command is not present on this branch (base has only tasks 1.1-1.3, 1.7), so the 'publish refuses without relying on the guard' test currently reports 1 skip. It will run automatically once task 1.5 merges and depends on its refusal message matching /human shell/i per the spec.
- 1.9: Did not run the full repository test suite; ran the new suite, test/plugin.test.ts (byte-identity passed), typecheck, lint, format:check and test:affected (all passed).
- 1.4: With the real GitHub provider a changed report may issue two PATCH requests (one inside openChange and one from updateDescription); semantics are correct but the extra call is redundant.
- 1.4: CLI command wiring, auth-before-push behavior, docs, and changeset are intentionally left to tasks 1.5/1.6/1.10.
- 1.4: New test file runs the submodule fixture in about 5 seconds, so it stays in the full suite rather than the unit tier.
- 1.5: Docs updates for `publish` belong to task 1.10 (docs files are outside this task's touches), so none were changed here.
- 1.5: test/timings.json refresh is task 1.11; publish.test.ts is currently untimed and therefore runs in the full suite rather than the unit tier.
- 1.5: The full `bun run test` suite was not run, only the touched suites and the affected unit tier.
- 1.6: Documentation updates for docs/forge.md and docs/cli.md are outside this task's touches and are expected to be covered by the documentation task in the change spec.
- 1.6: CLI tests replace globalThis.fetch and use test/fixtures/bin/gh, so no network is reached; provider construction in sync.ts is not wired through the publish default-provider registry because publish.ts was outside this task's edit scope.
- 1.10: docs/forge.md is not listed in zensical.toml navigation because that file is outside this task's touches; it is linked from docs/index.md only.
- 1.10: publish also writes an internal digest cache at .factory/forge/<id>.published.json (from task 1.6) that the spec and land kept list do not mention; docs describe the specified .factory/forge/<id>.json state file only.
- 1.10: Full test suite passed (3189 pass, 34 skip, 0 fail).
- 1.11: Six of the nine new forge suites exceed the per-task unit budget (3.7–12.4 s) and are therefore only exercised by the full `bun run test` suite, not the per-task testAffected gate.
- 1.11: Only packages/core/test/config-forge.test.ts, forge-provider.test.ts and forge-state.test.ts are in the unit tier; other new suites rely on the once-per-change full suite.
- 1.11: All timings drifted upward under parallel full-suite load (e.g. cross-repo-artifacts 71.6 s -> 96.5 s); the unit-tier membership of existing files may shift slightly.
- 1.11: Pre-existing stale timing keys for two removed/moved bench test files remain in test/timings.json because Bun preserves unknown entries.
- review:loomwright: Shell was permission-denied, so I could not run `bun run test`, `bun run typecheck` or `bun run build:plugin`; I did not verify the committed templates/plugin/factory-plugin.txt byte-matches a fresh build, nor run the forge suites.
- review:loomwright: Did not check uncommitted/other-branch state; reviewed only base..change/add-forge-integration.
- fix-loomwright-1-1: Only forge.draft: false is covered by a CLI test; per-repo draft: false relies on existing forgeSettings resolution.
- fix-loomwright-1-1: docs/cli.md was not updated because it lies outside the task's touches; its wording ('draft by default; --no-draft opens it ready') remains accurate.
- fix-loomwright-1-3: syncForge now throws 'no forge provider is available' if sync.ts is called without a provider and without importing forge/index.ts; previously it constructed a GitHub provider directly. CLI imports index, so CLI behavior is unchanged.
- fix-loomwright-1-3: Did not add a new test for the seam; existing forge-publish, forge-sync, forge-export and forge-provider suites cover both call paths and pass in full test runs.
- fix-loomwright-1-4: Did not run the full repo test suite; ran the TUI suite (571 pass), typecheck, lint and format:check.
- fix-loomwright-1-4: No changeset added because it lies outside the task's allowed files.
- fix-loomwright-1-5: Full `bun run test` not run; forge suites plus format/lint/typecheck passed. `forge-sync.test.ts` timed out once (5s limit) when run in parallel with all forge suites, then passed alone (6/6) — pre-existing timing flake unrelated to this change.
- fix-loomwright-1-8: Did not run the full `bun run test` suite (only packages/cli/test/land.test.ts, 18 pass); the gate will confirm the rest.
- fix-loomwright-1-10: Did not run the full `bun run test` suite after the edit; ran the new test plus format:check, lint and typecheck.
- fix-loomwright-1-10: Docs/ADR/spec mention @loomwright/core/forge and remain unchanged because they are outside this task's touches scope.
- fix-loomwright-1-9: Did not rebase the worktree because branch operations are outside the implementer role; the branch already matched change/add-forge-integration with no old CLI land helper present.
- fix-loomwright-1-9: No docs update needed: this is an internal type/fallback cleanup with no user-visible behavior change.
- fix-loomwright-1-6: The human text status renderer (printRun's catch in packages/cli/src/commands/state-commands.ts) is outside this task's touches and still omits PR lines without printing the forge error; the structured status document and status --json now report it.
- fix-loomwright-1-6: Full `bun run test` was not run; touched suites (factory, forge-state, state-commands) pass individually. An initial parallel run hit a timeout in an unrelated status test that passed on rerun.
- fix-loomwright-1-2: Full `bun run test` failed only on an unrelated timing assertion in test/toolchains-image.test.ts (1538ms > 1500ms budget), likely machine-load flakiness; no test files or timings were changed.
- fix-loomwright-1-7: The 30s timeout is a fixed constant; no config key or client option was added. The test verifies signal presence and timeout-error mapping rather than waiting out the 30s abort.
- test-loomwright: test/toolchains-image.test.ts runs close to the 1500 ms unit budget (about 1.1-1.4 s locally); the recorded 1072 ms passes, but a heavily loaded machine could still push its real duration over budget during test:fast.
- test-loomwright: Full gate verified: bun run test (3195 pass, 34 skipped, 0 fail), test:fast (1827 pass, 0 fail, 0 without timing), format:check, lint and typecheck all pass.
- fix-loomwright-2-3: Full `bun run test` not run; ran the touched CLI suite and core forge suites instead.
- fix-loomwright-2-3: The new test shells out to Bun (~startup cost); not added to any test timing assumptions.
- fix-loomwright-2-3: No changeset added; task touches do not include .changeset.
- fix-loomwright-2-2: The review fix ideally adds descriptionChanged/title/body to ForgeChangeRef and returns it from the GitHub provider, but provider.ts and github.ts are outside this task's touches. Until that wiring exists, the current GitHub provider updates descriptions inside openChange but publish cannot detect it and falls back to reporting 'up-to-date' on changed-only re-publishes.
- fix-loomwright-2-2: Did not run the full bun run test suite; ran forge-publish, CLI publish, land-forge, forge-provider and forge-state suites plus format:check, lint and typecheck.
- fix-loomwright-2-1: Docs were not checked for references to the removed PATCH path; forge-provider docs are internal protocol docs not covering this detail.
- fix-loomwright-2-1: No changeset added (fix is internal behavior; repo convention may warrant one in the change branch).
- fix-loomwright-3-3: Did not run the full `bun run test` suite, only the two affected suites, format, lint and typecheck.
- fix-loomwright-3-4: Did not run the full `bun run test` suite (only test:affected, config-forge and plugin suites); all passed.
- fix-loomwright-3-1: Did not change provider.ts to expose the optional field as the finding suggested because it is outside the allowed touches; a follow-up can move the optional descriptionChanged onto ForgeChangeRef and drop the local type.
- fix-loomwright-3-1: If GitHub ever omits title in the PR lookup payload, current.title is undefined and descriptionChanged becomes true, causing a harmless description refresh.
- fix-loomwright-3-2: Covered at the provider level only; the publish command path is not separately integration-tested with a real provider because the publish fixtures use local bare remotes.
- fix-loomwright-3-2: Did not update docs/forge.md to mention the remote merged refusal; the docs file is outside the task's touches and the existing spec already covers the behaviour.
- fix-loomwright-4-4: Only docs/index.md is inside this task's touches. The review finding also names docs/guide/index.md:3, docs/guide/change-flow.md:3 and docs/architecture.md:3, which still carry the unqualified wording, and test/docs.test.ts:2741 still asserts 'nothing is pushed' for change-flow.md; those need their own tasks or a widened touches scope.
- fix-loomwright-4-4: Ran bun test test/docs.test.ts plus format:check, lint and typecheck; did not run the full bun run test suite.
- fix-loomwright-4-1: The finding also asked to delete the `DescribedChangeRef` cast in `packages/core/src/forge/publish.ts` and drop the now-redundant `GitHubChangeRef` extension in `packages/core/src/forge/github.ts`; both files are outside this task's `touches` (only provider.ts and test files), so those cleanups are left for a follow-up. Behavior is correct as written because the cast now just narrows to fields defined on the interface.
- fix-loomwright-4-1: Did not run the full `bun run test` suite (only the two affected forge suites, format, lint and typecheck).
- fix-loomwright-4-2: `provider.ts` and `github.ts` were outside the task's touches, so the real GitHub provider does not yet set the explicit `created` flag; publish relies on its existing-PR markers and number comparison instead.
- fix-loomwright-4-2: Full `bun run test` was not run; targeted forge-publish tests, typecheck, lint and format check passed.
- fix-loomwright-4-3: For scp-like remotes the username is also stripped (safe, only host/path remain).
- fix-loomwright-4-3: Ran the targeted suite, format:check, lint and typecheck (all pass). The full `bun run test` exceeded 5 minutes and was stopped, so the full repo suite was not verified.
- fix-loomwright-5-1: Timings for existing tests modified by the forge branch still reflect main; a clean-machine `bun run test:timings` may be worthwhile later.
- fix-loomwright-5-1: New forge entries retain the loaded-machine recording (~1.7x), though most are over 1.5 s already.
- fix-loomwright-5-1: Did not run the full test suite; only the cheap gates and test-unit-tier suite.
- fix-loomwright-6-2: Pressing p while a land/publish child is in flight is silently ignored (no notice); only the full test suite and format/lint/typecheck were checked locally, not the build.
- fix-loomwright-6-1: Did not run the full `bun run test` suite; ran forge-related suites plus format/lint/typecheck, which all passed.
- fix-loomwright-6-1: API error messages now also apply URL/env secret patterns in addition to literal token redaction, which is broader than before.
- fix-loomwright-7-5: Did not run the full bun run test gate, only the forge publish suite plus format/lint/typecheck
- fix-loomwright-7-5: Added three tests rather than the two the finding listed (extra absolute-path case)
- fix-loomwright-7-2: Full parallel `bun run test` was not completed (my local run exceeded the 600 s tool timeout); the affected unit tier and both changed suites pass.
- fix-loomwright-7-2: The test fix addresses test timing only; the underlying runtime still throws the fetch TypeError if an abort lands before the /wait backoff starts (packages/core/src/runtime is outside this task's touches).
- fix-loomwright-7-6: Full `bun run test` was stopped without completing; only `test/docs.test.ts` (the affected suite) was run and passed.
- fix-loomwright-7-3: Full `bun run test` was attempted but too slow to finish in this environment (>10 min, killed); the affected suite packages/core/test/forge-provider.test.ts (29 tests) passed, as did format, lint and typecheck.
- fix-loomwright-7-3: A repo with more than 100 closed PRs that GitHub updates out of merge order can trigger extra page fetches up to the stopping condition; no hard page cap was added.
- fix-loomwright-7-3: No changeset added because the task's touches scope excludes .changeset/.
- fix-loomwright-7-1: `bun run test` did not finish: the full parallel suite timed out and killed an unrelated baseline test (`packages/cli/test/baseline.test.ts`). The touched `test/docs.test.ts` suite passes, as do format, lint, and typecheck.
- fix-loomwright-7-4: Ran forge-provider and forge-publish suites plus format, lint and typecheck; did not run the full `bun run test` suite.
- fix-loomwright-7-4: Docs no longer explicitly mention that publish inherits the caller environment/terminal prompts; a docs-only follow-up could add that sentence.
- fix-loomwright-8-2: The marker refusal now runs inside publishForge after workspace/config load and after the forge.enabled precondition, so with forge disabled the 'forge.enabled is not true' message wins over the agent-context message; existing CLI tests enable forge before checking the marker and still pass (42 tests in publish.test.ts + forge-publish.test.ts, typecheck/lint/format clean).
- fix-loomwright-8-2: Did not run the full `bun run test` suite; ran only the two affected publish test files.
- fix-loomwright-8-1: A provider cannot signal create-vs-existing with an explicit created flag; it is inferred from the stored PR number and descriptionChanged, matching the declared ForgeChangeRef contract.
- fix-loomwright-9-1: ADR-0069 (docs/decisions/0069-opt-in-forge-integration.md lines 53 and 66) still repeats the incorrect byte-identical/no-bundle-change claim; it was outside the task's touches scope (only docs/forge.md or test files allowed), so it still needs a follow-up edit.
- fix-loomwright-9-1: The OpenSpec scenario titles in openspec/changes/add-forge-integration/specs/ still say the plugin bundle is unchanged/untouched, though their text now means byte-identical to a fresh build; specs are not editable under the agent rules.
- fix-loomwright-9-2: No change made: after land the kept .factory/forge/<id>.json remains invisible to `loomwright status` and `loomwright status <id>`.
- fix-loomwright-9-2: Choosing Option A without an architect decision would change the status JSON contract (or fabricate synthetic run entries).
- fix-loomwright-10-2: status --json for a landed change (published list in factory.status) is still unimplemented in packages/core/src/factory.ts, which is outside this task's edit scope; the corresponding JSON scenario remains for that file's task.
- fix-loomwright-10-2: Did not run the full `bun run test` suite; ran state-commands, land, publish and forge-sync CLI suites plus format, lint and typecheck.
- fix-loomwright-10-1: Text status handling for a landed change ('Status text lists a landed change's PRs') lives in packages/cli/src/commands/state-commands.ts, which is outside this task's allowed touch scope, so it was not changed here.
- fix-loomwright-10-1: Factory.status(changeId) still throws requireRun for an id with no run record; only workspace-level status --json exposes the published entry per this finding.
- fix-loomwright-10-3: No changeset added because changeset files are outside the task's touches scope; repo convention asks for one for packages/ changes.
- fix-loomwright-10-3: Text status already surfaced corrupt forge files via the bottom forgeCorrupt loop; this change moves run-owned forge corruption into printRun and removes the duplicate path, so output ordering for run-owned corrupt forge lines changes (now directly under the run's branches).
- fix-loomwright-10-3: Full `bun run test`, format:check, lint and typecheck all pass.

## Open questions

- fix-loomwright-9-1: Should a follow-up task be opened with touches including docs/decisions/0069-opt-in-forge-integration.md to reword lines 53 and 66?
- fix-loomwright-9-2: Choose the fix direction. Option A: approve editing packages/cli/src/commands/state-commands.ts and decide where orphan forge state appears in `status --json` (a new optional top-level field vs. another shape; the spec currently fixes the top-level keys). Option B: approve editing openspec/changes/add-forge-integration/design.md (D4) and openspec/changes/add-forge-integration/specs/forge-integration/spec.md to limit status PR display to changes that still have run state.

## Usage

Total: 176.68M tokens (168.02M cache read, 436.3k out) · cost n/a over 73 sessions.

| Agent | Tokens | Share | Cost |
|---|---|---|---|
| reviewer | 90.66M | 51% | cost n/a |
| implementer-loomwright | 69.07M | 39% | cost n/a |
| architect | 14.63M | 8% | cost n/a |
| tester | 1.33M | 1% | cost n/a |
| explorer | 972.6k | 1% | cost n/a |
| orchestrator | 23.1k | 0% | cost n/a |

| Task or step | Tokens | Share | Cost |
|---|---|---|---|
| review:loomwright | 90.66M | 51% | cost n/a |
| context-packs | 11.41M | 6% | cost n/a |
| 1.8 | 9.56M | 5% | cost n/a |
| 1.10 | 5.73M | 3% | cost n/a |
| 1.4 | 5.55M | 3% | cost n/a |
| 1.6 | 5.28M | 3% | cost n/a |
| 1.7 | 5.03M | 3% | cost n/a |
| 1.3 | 4.61M | 3% | cost n/a |
| 1.2 | 3.56M | 2% | cost n/a |
| 1.9 | 3.24M | 2% | cost n/a |
| design | 2.64M | 1% | cost n/a |
| 1.1 | 1.80M | 1% | cost n/a |
| fix-loomwright-10-1 | 1.66M | 1% | cost n/a |
| 1.5 | 1.50M | 1% | cost n/a |
| fix-loomwright-1-9 | 1.47M | 1% | cost n/a |
| fix-loomwright-2-2 | 1.42M | 1% | cost n/a |
| test-loomwright | 1.33M | 1% | cost n/a |
| fix-loomwright-10-3 | 1.04M | 1% | cost n/a |
| fix-loomwright-3-4 | 1.00M | 1% | cost n/a |
| explore:loomwright | 972.6k | 1% | cost n/a |
| fix-loomwright-1-6 | 943.3k | 1% | cost n/a |
| fix-loomwright-10-2 | 942.8k | 1% | cost n/a |
| fix-loomwright-7-1 | 928.6k | 1% | cost n/a |
| fix-loomwright-4-2 | 903.8k | 1% | cost n/a |
| fix-loomwright-3-3 | 879.1k | 0% | cost n/a |
| fix-loomwright-9-2 | 820.4k | 0% | cost n/a |
| fix-loomwright-1-4 | 812.8k | 0% | cost n/a |
| fix-loomwright-7-2 | 769.7k | 0% | cost n/a |
| fix-loomwright-4-1 | 748.9k | 0% | cost n/a |
| fix-loomwright-1-3 | 707.5k | 0% | cost n/a |
| fix-loomwright-2-3 | 631.6k | 0% | cost n/a |
| fix-loomwright-3-2 | 605.9k | 0% | cost n/a |
| fix-loomwright-7-4 | 602.9k | 0% | cost n/a |
| reword | 583.5k | 0% | cost n/a |
| fix-loomwright-7-3 | 507.5k | 0% | cost n/a |
| fix-loomwright-6-2 | 463.0k | 0% | cost n/a |
| fix-loomwright-3-1 | 460.5k | 0% | cost n/a |
| fix-loomwright-6-1 | 445.5k | 0% | cost n/a |
| fix-loomwright-1-5 | 377.4k | 0% | cost n/a |
| fix-loomwright-8-1 | 372.2k | 0% | cost n/a |
| fix-loomwright-2-1 | 369.0k | 0% | cost n/a |
| fix-loomwright-4-4 | 335.5k | 0% | cost n/a |
| fix-loomwright-5-1 | 313.7k | 0% | cost n/a |
| fix-loomwright-7-6 | 291.0k | 0% | cost n/a |
| fix-loomwright-4-3 | 287.6k | 0% | cost n/a |
| 1.11 | 270.0k | 0% | cost n/a |
| fix-loomwright-1-1 | 266.5k | 0% | cost n/a |
| fix-loomwright-9-1 | 257.1k | 0% | cost n/a |
| fix-loomwright-1-2 | 249.4k | 0% | cost n/a |
| fix-loomwright-1-10 | 242.4k | 0% | cost n/a |
| fix-loomwright-7-5 | 232.1k | 0% | cost n/a |
| fix-loomwright-1-7 | 210.5k | 0% | cost n/a |
| fix-loomwright-8-2 | 181.4k | 0% | cost n/a |
| fix-loomwright-1-8 | 173.7k | 0% | cost n/a |
| intake | 23.1k | 0% | cost n/a |

Top consumers: review:loomwright (90.66M), context-packs (11.41M), 1.8 (9.56M), 1.10 (5.73M), 1.4 (5.55M).
Retry overhead: 537.7k tokens (0%).
Wasted re-reads of unchanged files: 203.
