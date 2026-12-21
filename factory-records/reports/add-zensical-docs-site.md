# add-zensical-docs-site: done

The documentation is spread across a long README, flat files in docs/ and internal notes, and GitHub Pages currently serves nothing. The requester wants a browsable, searchable Zensical site built from docs/, with an explicit nav that lists only real pages and excludes internal notes, a short ASD-STE100-style landing page and writing-style page, a GitHub Actions workflow that builds the site and deploys it to GitHub Pages, site/ ignored by git, a README link to the site, and tests asserting the config, nav paths, new pages and workflow. Existing docs paths and Bun tooling stay unchanged, Zensical is used only in the docs workflow, and a human switches the repository's Pages source to GitHub Actions.

## Branches (local only; nothing was pushed)

- loomwright: `change/add-zensical-docs-site` at e1ab4f4cc5eb (10 commits)
- AI repo: `change/add-zensical-docs-site` (archive commit e1ab4f4cc5eb)

## Tasks

- [x] 1.1 (loomwright, task): Add Zensical config and docs pages — 1 failed attempt
- [x] 1.2 (loomwright, task): Add GitHub Pages docs workflow
- [x] 1.3 (loomwright, task): Ignore site output and link the docs site from the README
- [x] 1.4 (loomwright, task): Add docs-site assertions to docs tests
- [x] fix-loomwright-1-1 (loomwright, review-fix): Fix review finding (.github/workflows/docs.yml:13): Two pushes to main, or a manual dispatch during a push, run deploy jobs in parallel for the github-pages environment. On
- [x] fix-loomwright-1-2 (loomwright, review-fix): Fix review finding (zensical.toml:1): Zensical builds every Markdown file under docs/, so docs/plan.md, docs/research/, docs/audit/ and docs/e2e/ become publi
- [x] fix-loomwright-1-3 (loomwright, review-fix): Fix 2 test findings in loomwright
- [x] test-loomwright (loomwright, test): Ensure every scenario of loomwright has a test

## Spec

Archived as `openspec/changes/archive/2026-12-21-add-zensical-docs-site`.

## Review findings

- review:loomwright: [should] openspec/changes/add-zensical-docs-site/specs/docs-site/spec.md:35 Spec and code disagree: design.md:77-79 says internal notes 'may still be emitted into site/' unless a future change adds exclude_docs, which is now false.
- review:loomwright: [should] openspec/changes/add-zensical-docs-site/specs/docs-site/spec.md:106 Any new Zensical release can change behaviour or break the build, and unreviewed pip code runs with the Pages OIDC token on every push to main; other workflows pin tool versions (ci.yml node 24, bench.yml opencode 2.2.0). exclude_docs also needs Zensical >= 0.0.70.
- review:loomwright: [nice] docs/index.md:3 Passive voice, while the spec asks for ASD-STE100 style and docs/writing-style.md:4 requires active voice.
- review:loomwright: [nice] openspec/changes/add-zensical-docs-site/design.md:85 This change adds a docs site, workflow and publish exclusions with no decision record, against repo convention.

## Risks and things not checked

- design: Zensical builds all files under docs/ even when not listed in the explicit nav, so internal notes may still appear in the generated site/ output unless a future change adds exclude_docs; this change only requires them to be out of the nav.
- design: A human must set the repository's GitHub Pages source to GitHub Actions in repository settings before deployment succeeds.
- design: No ADR was added even though repo convention generally records new decisions; the request scope did not include docs/decisions/ changes.
- design: Zensical is not installed locally, so zensical build --clean cannot be verified here; the docs workflow or a manual run must prove the build.
- design: An accidental .factory/context/add-zensical-docs-site/handoff.json remains because shell removal was blocked; .factory/ is ignored and no change files depend on it.
- context-packs: Shell access was denied in this session, so graphify could not be queried; context was gathered by reading the change files, test/docs.test.ts, README.md, .gitignore, package.json, biome.json, scripts/test-unit.ts, .github/workflows/ci.yml and the Zensical docs.
- context-packs: 1.2 leaves the exact workflow YAML wording to the implementer as long as it matches the recipe, repo conventions and the spec scenario assertions; the recipe lists master+main while the spec requires main only, and the pack flags that.
- context-packs: Zensical is not installed locally, so no pack can verify zensical build --clean; the 1.1 pack states this.
- 1.2: Did not add tests: task 1.4 owns test/docs.test.ts and this task explicitly forbids editing it.
- 1.2: Repository Pages source must still be set to GitHub Actions by a human before the first deploy succeeds.
- 1.2: Did not run typecheck or full test suite; only lint and format checks were run.
- 1.3: New test file has no recorded timing in test/timings.json, so it runs only in the full suite until timings are refreshed; test/timings.json is outside this task's allowed files.
- 1.3: Did not run the full test suite; ran the new test, test/docs.test.ts, test/publish.test.ts, lint, format:check and typecheck.
- 1.1: Zensical is not installed here, so `zensical build --clean` was not run; nav paths and structure were verified by tests instead.
- 1.1: Per the design, internal docs (plan.md, research/, audit/, e2e/) are only excluded from nav and may still be built into site/.
- 1.4: No full `bun test` run was executed; test:affected passed and this change only touches test/docs.test.ts.
- 1.4: The meta test checks literal substrings in test/docs.test.ts (e.g. docs.yml, site/); future refactors of this file must keep those tokens present.
- review:loomwright: Could not run `bun test test/docs.test.ts` or `zensical build --clean` in this session (shell only allowed git diff; Zensical not installed); test logic was verified by reading only.
- review:loomwright: The docs workflow runs only on push to main and workflow_dispatch, so a build break appears after merge; docs/cli.md links ../CHANGELOG.md and docs/releasing-checklist.md links ../README.md#releasing, which Zensical will warn about (not fail, strict mode is off).
- review:loomwright: A human must set the repository's GitHub Pages source to GitHub Actions before the first deploy.
- review:loomwright: Top-level workflow permissions give id-token:write and pages:write to every job; safe today because only the deploy job exists.
- fix-loomwright-1-1: No changeset added; the change only touches .github/workflows and test/ which per AGENTS.md conventions don't require one.
- fix-loomwright-1-2: Zensical is not installed locally, so `zensical build --clean` was not run; patterns follow the documented `exclude_docs` format (relative to `docs_dir`).
- fix-loomwright-1-2: Left `openspec/changes/add-zensical-docs-site/design.md` and the spec untouched even though the design risk note mentioned adding `exclude_docs` in a future change.
- fix-loomwright-1-3: Did not fold in docs-site.test.ts's Bun.TOML.parse check; existing string-based assertions cover the same zensical.toml fields.
- fix-loomwright-1-3: Did not run the full `bun run test` suite, only test/docs.test.ts plus format/lint/typecheck.

## Usage

Total: 7.41M tokens (6.51M cache read, 48.7k out) · cost n/a over 16 sessions.

| Agent | Tokens | Share | Cost |
|---|---|---|---|
| implementer-loomwright | 2.62M | 35% | cost n/a |
| reviewer | 2.59M | 35% | cost n/a |
| architect | 1.41M | 19% | cost n/a |
| explorer | 609.0k | 8% | cost n/a |
| tester | 164.1k | 2% | cost n/a |
| orchestrator | 8.0k | 0% | cost n/a |

| Task or step | Tokens | Share | Cost |
|---|---|---|---|
| review:loomwright | 2.59M | 35% | cost n/a |
| design | 827.2k | 11% | cost n/a |
| 1.3 | 803.5k | 11% | cost n/a |
| explore:loomwright | 609.0k | 8% | cost n/a |
| fix-loomwright-1-2 | 573.3k | 8% | cost n/a |
| 1.1 | 502.3k | 7% | cost n/a |
| context-packs | 434.1k | 6% | cost n/a |
| 1.4 | 207.6k | 3% | cost n/a |
| fix-loomwright-1-3 | 207.6k | 3% | cost n/a |
| 1.2 | 184.6k | 2% | cost n/a |
| test-loomwright | 164.1k | 2% | cost n/a |
| reword | 151.4k | 2% | cost n/a |
| fix-loomwright-1-1 | 141.9k | 2% | cost n/a |
| intake | 8.0k | 0% | cost n/a |

Top consumers: review:loomwright (2.59M), design (827.2k), 1.3 (803.5k), explore:loomwright (609.0k), fix-loomwright-1-2 (573.3k).
Retry overhead: 103.8k tokens (1%).
Wasted re-reads of unchanged files: 11.
