## Why

`README.md` still repeats install, layouts, change flow, configuration, update, troubleshooting, development and release content that the guide and reference pages already cover. Readers see two versions of the same facts, and the README is too long to serve as a landing page. The docs site already publishes the guide and reference, so the README can become a short entry point while the remaining unique sections move into `docs/`.

## What Changes

- Rewrite `README.md` as a short landing page. Keep the mark, `# Loomwright`, the tagline, the `Renamed from ai-factory` note, the `brand/BRAND.md` link, the CI badge, the summary, the docs-site link, the quickstart (`bunx @loomwright/cli init`, `npx @loomwright/cli init`, `loomwright doctor`, `bunx @loomwright/cli@<new> update`, `bunx @loomwright/cli@<new> rollback` and the deprecated-alias note) and a links table (Guide, CLI reference, Architecture, Decisions, Changelog). Remove the sections duplicated in the guide and reference.
- Add `docs/guide/troubleshooting.md` with the README Troubleshooting table, logs and run-state line, STE-style procedure and a link to `../cli.md`.
- Add `docs/development.md` with the README Development section: commands, package layout, test suite, E2E and CI.
- Add `docs/adding-a-language-profile.md` with the README "Adding a language profile" steps 1–7.
- Add `docs/releasing.md` with the README Releasing introduction and steps 1–5, linked to `releasing-checklist.md`.
- Update `docs/releasing-checklist.md` to link `releasing.md#releasing` instead of `../README.md#releasing`.
- Add the new paths to `zensical.toml` (Guide and Development sections), `docs/index.md` and `docs/guide/index.md`.
- In `docs/guide/configuration.md`, keep the six previously omitted keys in the main table and remove the stale note that says the README table omits them.
- Update `test/docs.test.ts` and `test/rename-cleanup-docs.test.ts` to read the new pages for the moved assertions, expect eight guide pages, and check the new nav and cross-links.
- Update the affected capability specs so their documentation requirements point at the pages that now own the content.
- Leave `docs/cli.md`, `docs/tui.md`, `docs/events.md`, `docs/deprecations.md`, `docs/runtime-adapters.md`, `docs/decisions/` and `ARCHITECTURE.md` untouched.

## Capabilities

### New Capabilities

- `readme-slimming`: the slim README landing page, the four moved pages with their preserved facts, the navigation and cross-link updates, the repointed docs tests and the docs-only scope limit.

### Modified Capabilities

- `docs-site`: the Guide nav gains troubleshooting, Development gains the development, language-profile and releasing pages, and the landing page links the new pages.
- `user-guide`: the guide entry page links troubleshooting and the configuration page carries every key in its main table without the README omission note.
- `documentation`: `commits.subjectMaxLength` is documented in `docs/guide/configuration.md` instead of the README.
- `release-readiness`: the release steps live in `docs/releasing.md` and the checklist links them there.
- `gate-diagnostics`: the override-precedence rows live in `docs/guide/configuration.md` and `docs/guide/troubleshooting.md`.
- `clarify-waiting-state`: the waiting state is documented in `docs/guide/refinement-and-quick-tasks.md` and the config key in `docs/guide/configuration.md`.
- `factory-tui`: the README no longer carries the TUI section; `docs/tui.md` and the other pages keep the UI documentation.
- `typed-event-stream`: the README event mention moves to `docs/guide/change-flow.md`.
- `monorepo-layout`: the package-path documentation lives in `docs/development.md`, `docs/adding-a-language-profile.md` and `docs/releasing.md`.
- `agent-runtime-port`: `runtime.kind` is documented in `docs/guide/configuration.md` instead of the README.
- `architecture-page`: the docs-test guard allows README assertions that moved to the new docs pages to be repointed and named in its retired list while every other assertion stays.

## Impact

- Repo: `loomwright` only.
- Docs: `README.md` becomes a landing page; new `docs/guide/troubleshooting.md`, `docs/development.md`, `docs/adding-a-language-profile.md` and `docs/releasing.md`; `docs/guide/configuration.md`, `docs/guide/index.md`, `docs/index.md` and `docs/releasing-checklist.md` change.
- Site config: `zensical.toml` nav gains the new pages.
- Specs: new `readme-slimming`; modified `docs-site`, `user-guide`, `documentation`, `release-readiness`, `gate-diagnostics`, `clarify-waiting-state`, `factory-tui`, `typed-event-stream`, `monorepo-layout`, `agent-runtime-port` and `architecture-page`.
- Tests: `test/docs.test.ts` and `test/rename-cleanup-docs.test.ts` repoint moved assertions to the new pages.
- APIs/contracts: none; no config schema, CLI, event or Helm change.
- Data: none. Docs and tests only; no product source, package manifest, lockfile or changeset.
