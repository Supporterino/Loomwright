# Tasks — slim-readme-into-docs

Docs, site config and tests only. Read `README.md`, `docs/writing-style.md`,
`docs/guide/configuration.md`, `docs/releasing-checklist.md`, `zensical.toml`, `docs/index.md`,
`docs/guide/index.md`, `test/docs.test.ts` and `test/rename-cleanup-docs.test.ts` first. Treat
every fact, command, default and link target from the moved README text as frozen.

## 1. loomwright
- [x] 1.1 Create `docs/guide/troubleshooting.md` from the README Troubleshooting section. Rewrite prose in ASD-STE100 style per `docs/writing-style.md`; keep every table row symptom, fix, command, path and default; keep the logs `.factory/logs/<id>/` and run state `.factory/runs/<id>.json` line; add a numbered step (`1. ...`) and a link to `../cli.md`; do not start a line with an `ai-factory` command.
  - repo: loomwright
  - deps: none
  - touches: docs/guide/troubleshooting.md
- [x] 1.2 Create `docs/development.md` from the README Development section in ASD-STE100 style. Keep the commands block (`bun install`, `bun run check`, `bun run build`, `bun run changeset`, `AI_FACTORY_E2E=1 bun test packages/cli/test/opencode-runtime.e2e.test.ts`, `bun scripts/e2e-transcript.ts single` and submodules), the package layout (`packages/protocol`, `packages/core`, `packages/cli`), the test-suite description, the `docs/e2e/` note, ADR-0023 and the CI sentence (Ubuntu and macOS, Node 20.3, 22 and 24, opencode 2.1.2 and 2.2.0).
  - repo: loomwright
  - deps: none
  - touches: docs/development.md
- [x] 1.3 Create `docs/adding-a-language-profile.md` from the README "Adding a language profile" section in ASD-STE100 style. Keep steps 1–7 and every path, file name, command and fact: `LANGUAGES`, `packages/core/src/config/schema.ts`, `packages/core/src/detect/languages.ts`, `templates/standards/<id>.md`, the `<!-- Sources: [key] Title — URL -->` block, `## Summary`, `<!-- [key] ... -->` and `<!-- factory -->` comments, `PROFILES`, `packages/core/src/profiles/index.ts`, `testGlobs`, `markers`, `targets`, `extensions`, `binDirs`, `gates`, `install`, `supersedes`, `cacheEnv`, `packages/core/src/gates/install.ts`, `packages/core/test/detect-units.test.ts`, `packages/core/test/gates-resolve.test.ts`, `bun run changeset`, `loomwright update` and `loomwright detect --apply`.
  - repo: loomwright
  - deps: none
  - touches: docs/adding-a-language-profile.md
- [x] 1.4 Create `docs/releasing.md` with heading `# Releasing` from the README Releasing section in ASD-STE100 style. Keep the Changesets/Node 24/Node >=20.3 intro, steps 1–5, `bun run release:version`, `packages/cli/CHANGELOG.md`, the root `CHANGELOG.md` symlink, `packages/core/src/version.ts`, `bun run check`, `RELEASE_ENABLED` and ADR-0029; link `releasing-checklist.md`.
  - repo: loomwright
  - deps: none
  - touches: docs/releasing.md
- [x] 1.5 Update `docs/releasing-checklist.md` so the link to the regular release steps targets `releasing.md#releasing` instead of `../README.md#releasing`; keep every checklist step unchanged.
  - repo: loomwright
  - deps: 1.4
  - touches: docs/releasing-checklist.md
- [x] 1.6 Update `docs/guide/configuration.md`: keep `workflow.rewords`, `commits.sign`, `crossRepoArtifacts[]`, `openspec.nonBlockingWarnings`, `gates.extra[].cwd` and `gates.extra[].repos` in the main keys table with their defaults, and remove the note and bullet list that say the README table omits them; leave the rest of the page unchanged.
  - repo: loomwright
  - deps: none
  - touches: docs/guide/configuration.md
- [x] 1.7 Update `zensical.toml`, `docs/index.md` and `docs/guide/index.md`: add `guide/troubleshooting.md` last in the Guide nav, add `development.md`, `adding-a-language-profile.md` and `releasing.md` to the Development nav in that order after `writing-style.md`, add links to the new pages in `docs/index.md`, and add a `troubleshooting.md` link to `docs/guide/index.md`.
  - repo: loomwright
  - deps: 1.1, 1.2, 1.3, 1.4
  - touches: zensical.toml, docs/index.md, docs/guide/index.md
- [x] 1.8 Rewrite `README.md` as a short landing page: keep the mark, `# Loomwright`, tagline, `Renamed from ai-factory` note, `brand/BRAND.md` link, CI badge, summary, docs-site link (`https://supporterino.github.io/Loomwright/`), quickstart (`bunx @loomwright/cli init`, `npx @loomwright/cli init`, `loomwright doctor`, `bunx @loomwright/cli@<new> update`, `bunx @loomwright/cli@<new> rollback`, deprecated-alias note) and a links table to `docs/guide/index.md`, `docs/cli.md`, `docs/architecture.md`, `docs/decisions/` and `CHANGELOG.md`; remove Install, Shell completion, Adopting, Layouts, The flow, Refinement, TUI, Configuration reference, Updating, Ponytail, Troubleshooting, Adding a language profile, Development and Releasing sections; keep the header within the first 15 lines.
  - repo: loomwright
  - deps: none
  - touches: README.md
- [x] 1.9 Update `test/docs.test.ts`: keep the README brand, header, badge, commands and docs-site assertions; repoint config rows (`commits`, `workflow`, `runtime`), override precedence, waiting-state terms and omitted-keys assertions to `docs/guide/configuration.md`, the doctor override row to `docs/guide/troubleshooting.md`, waiting-state terms to `docs/guide/refinement-and-quick-tasks.md`, the event mention to `docs/guide/change-flow.md`, package paths to `docs/development.md`, `docs/adding-a-language-profile.md` and `docs/releasing.md`, TUI assertions to `docs/tui.md` with a check that the README has no TUI section, and the opencode 2.x range and `mcp.roles` floor to `docs/guide/install.md` and `docs/cli.md`; update the nav, landing-link, guide-index and guide-page checks for the new pages and expect 8 files under `docs/guide/`; keep every unaffected assertion.
  - repo: loomwright
  - deps: 1.1, 1.2, 1.3, 1.4, 1.5, 1.6, 1.7, 1.8
  - touches: test/docs.test.ts
- [x] 1.10 Update `test/rename-cleanup-docs.test.ts`: read `docs/releasing.md` for the release-step assertions with heading `# Releasing` (`releasing-checklist.md`, `RELEASE_ENABLED`, ADR-0029, steps 1 and 5, no `after publishing 0.2.0`); assert `docs/releasing-checklist.md` links `releasing.md#releasing`; keep the badge and old-URL assertions on `README.md`.
  - repo: loomwright
  - deps: 1.4, 1.5
  - touches: test/rename-cleanup-docs.test.ts
- [x] 1.11 Run `bun run test`, `bun run lint`, `bun run format:check`, `bun run typecheck` and `zensical build --clean`; fix only formatting or path mistakes in the files this change touches; record in the handoff any gate that needs a tool not present locally.
  - repo: loomwright
  - deps: 1.1, 1.2, 1.3, 1.4, 1.5, 1.6, 1.7, 1.8, 1.9, 1.10
  - touches: README.md, zensical.toml, docs/**, test/docs.test.ts, test/rename-cleanup-docs.test.ts
