# move-architecture-page: done

Move the root ARCHITECTURE.md content to docs/architecture.md, rewrite its prose in ASD-STE100 following docs/writing-style.md, preserve all technical facts, tables, paths, commands, the Mermaid diagram and state machine, add the page to the Zensical Reference navigation and docs/index.md, replace the root file with a redirect, update links and docs tests, and leave ADRs, research, audit, E2E docs, AGENTS.md, .opencode/ and source/package files untouched.

## Branches (local only; nothing was pushed)

- loomwright: `change/move-architecture-page` at c1319caf7076 (12 commits)
- AI repo: `change/move-architecture-page` (archive commit c1319caf7076)

## Tasks

- [x] 1.1 (loomwright, task): Create `docs/architecture.md` from the content of root `ARCHITECTURE.md` and rewrite its prose in ASD-STE100 style following `docs/writing-style.md`: split long paragraphs, use active voice, present tense and short sentences, write procedures as imperative steps with one action each, put conditions before actions and keep one term per concept; keep every table row, command, path, Mermaid diagram, state machine and stale claim unchanged; rewrite only the three links to `decisions/`, `cli.md` and `../CHANGELOG.md`; preserve `Loomwright is a CLI` in the first 5 lines, `subgraph cli[Loomwright CLI]`, `packages/cli/src/`, `packages/cli/dist/cli.js`, `packages/core/src/pipeline/`, `packages/core/src/plugin/entry.ts`, `packages/core/src/migrations/NNN-*.ts`, `cli → core → protocol`, `.factory/events/`, `.factory/events/<id>.jsonl`, `.factory/commands/`, `live-driver`, `packages/core/src/events/`, `.opencode/plugins/factory.js` and no backticked `src/` path; add no new technical fact
- [x] 1.2 (loomwright, task): Replace root `ARCHITECTURE.md` with a short redirect that links to `docs/architecture.md` and carries no architecture content; leave the `README.md` link unchanged because the README is not slim — 1 failed attempt
- [x] 1.3 (loomwright, task): Add `architecture.md` first in the Reference section of the `zensical.toml` nav and add an `[Architecture](architecture.md)` link first in the Documentation list of `docs/index.md`
- [x] 1.4 (loomwright, task): Update `test/docs.test.ts`: repoint the four architecture reads from `ARCHITECTURE.md` to `docs/architecture.md` without weakening their assertions, add a test that root `ARCHITECTURE.md` links to `docs/architecture.md`, add `architecture.md` to the Reference nav token sequence and the landing page link list, add `docs/architecture.md` with targets `../CHANGELOG.md`, `cli.md` and `decisions/` to the relative-link expectations table, and add a scope test that the change diff touches only `ARCHITECTURE.md`, `docs/architecture.md`, `zensical.toml`, `docs/index.md` and `test/docs.test.ts` (excluding `openspec/` and `factory-records/`); run `bun test test/docs.test.ts`
- [x] fix-loomwright-1-1 (loomwright, review-fix): Fix review finding (docs/architecture.md:3): Passive voice remains at line 3 ('Nothing is pushed.'), line 178 ('however it was written'), line 182 ('what was found a
- [x] fix-loomwright-1-2 (loomwright, review-fix): Fix review finding (docs/architecture.md:266): Routing paths belong to routing[] rules (RoutingRule.paths); a custom implementer has edits, not a routing path. The rew
- [x] fix-loomwright-1-3 (loomwright, review-fix): Fix review finding (test/docs.test.ts:351): The new architecture-page scenarios 'the architecture page holds the moved content', 'the architecture page follows the 
- [x] test-loomwright (loomwright, test): Ensure every scenario of loomwright has a test
- [x] fix-loomwright-2-1 (loomwright, review-fix): Fix review finding (docs/architecture.md:140): Line 140 is one ~39-word sentence with two actions (queues and applies); line 163 is ~29 words with three actions (build

## Spec

Archived as `openspec/changes/archive/2026-12-22-move-architecture-page`.

## Review findings

- review:loomwright: [nice] test/docs.test.ts:1787 That expression never existed in the base test file; the redirect test is new. The fallback branch is dead and its comment says an existing assertion was changed when none was.
- review:loomwright: [nice] test/docs.test.ts:492 If a later change renames that heading while the README stays full, the test treats the README as slim and fails on an unchanged link with a confusing message.

## Risks and things not checked

- context-packs: Files were not size-checked with a shell because shell calls are permission-denied in this session; each pack is well under the 128000-character cap.
- context-packs: The pack 1.4 scope test follows the existing changeBase/changeTip pattern, which relies on the change's task commits carrying the Change-Id trailer at test time.
- 1.2: Task 1.4 will repoint the same reads and add a redirect assertion; it should remove the temporary architecturePage() guard and may duplicate the redirect test added here.
- 1.2: Full `bun run test` did not finish within 120s and was stopped; `bun run test:affected ARCHITECTURE.md` (95 files, 1789 pass, 8 skip) and `bun test test/docs.test.ts` (99 pass) pass.
- 1.1: Per task scope I did not edit test/docs.test.ts, zensical.toml, docs/index.md or ARCHITECTURE.md; those move to later tasks.
- 1.1: No automated STE prose check was run beyond the existing docs tests, since the new architecture assertions arrive in task 1.4.
- 1.3: test/docs.test.ts was not edited per task constraints; its token sequence does not yet assert architecture.md ordering (task 1.4 adds that).
- 1.3: Did not run `zensical build --clean`; not verified locally.
- 1.4: Did not run the full repo suite (bun run test); ran bun test test/docs.test.ts plus format:check, lint, and typecheck, all passing.
- review:loomwright: Could not run `bun test test/docs.test.ts` or `zensical build --clean`: shell execution was blocked by the environment permission policy. All test expectations were checked by reading the test file against the page text.
- review:loomwright: Zensical link validation for the directory target `[docs/decisions/](decisions/)` was not checked with a real site build; CI runs the build without `--strict`.
- fix-loomwright-1-1: Did not run the full `bun run test` suite; ran `bun test test/docs.test.ts` (100 pass), plus format:check, lint and typecheck.
- fix-loomwright-1-2: Docs-only change; no tests added since no spec scenario or code changed. Did not run typecheck or test suite as no code or tests were touched.
- fix-loomwright-1-3: Did not run the full `bun run test` suite; only test/docs.test.ts and the cheap gates were run.
- fix-loomwright-1-3: The technical-facts comparison reads the pre-move file from git history via changeBase, so it depends on the move-architecture-page proposal commit remaining in history.
- fix-loomwright-2-1: No changeset added: only docs/ and test/ changed, so the changeset rule for packages/, templates/ and package.json does not apply.

## Usage

Total: 17.64M tokens (16.03M cache read, 86.0k out) · cost n/a over 18 sessions.

| Agent | Tokens | Share | Cost |
|---|---|---|---|
| implementer-loomwright | 9.21M | 52% | cost n/a |
| reviewer | 5.72M | 32% | cost n/a |
| architect | 1.73M | 10% | cost n/a |
| tester | 487.7k | 3% | cost n/a |
| explorer | 480.9k | 3% | cost n/a |
| orchestrator | 8.1k | 0% | cost n/a |

| Task or step | Tokens | Share | Cost |
|---|---|---|---|
| review:loomwright | 5.72M | 32% | cost n/a |
| 1.1 | 4.80M | 27% | cost n/a |
| fix-loomwright-1-3 | 2.19M | 12% | cost n/a |
| 1.2 | 1.20M | 7% | cost n/a |
| design | 994.5k | 6% | cost n/a |
| test-loomwright | 487.7k | 3% | cost n/a |
| explore:loomwright | 480.9k | 3% | cost n/a |
| 1.4 | 473.7k | 3% | cost n/a |
| context-packs | 463.6k | 3% | cost n/a |
| reword | 273.5k | 2% | cost n/a |
| fix-loomwright-2-1 | 254.7k | 1% | cost n/a |
| fix-loomwright-1-1 | 135.0k | 1% | cost n/a |
| 1.3 | 84.4k | 0% | cost n/a |
| fix-loomwright-1-2 | 74.6k | 0% | cost n/a |
| intake | 8.1k | 0% | cost n/a |

Top consumers: review:loomwright (5.72M), 1.1 (4.80M), fix-loomwright-1-3 (2.19M), 1.2 (1.20M), design (994.5k).
Retry overhead: 757.1k tokens (4%).
Wasted re-reads of unchanged files: 35.
