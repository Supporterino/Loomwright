# Add Zensical docs site on GitHub Pages

## Why

The documentation is split between a long README, flat files in `docs/` and internal notes, and
GitHub Pages serves nothing. Readers have no browsable, searchable site. This change adds a
Zensical site built from `docs/`, deploys it to GitHub Pages, and records the ASD-STE100-based
writing rules that later rewrites follow.

## What Changes

- Add `zensical.toml` at the repository root with the site identity, `docs/` and `site/`
  directories, `exclude_docs` for the internal notes, an explicit `nav`, and the
  `navigation.sections`, `navigation.path` and `navigation.top` theme features.
- Add `docs/index.md`, a short ASD-STE100-style landing page with links to the documentation
  sections and the repository.
- Add `docs/writing-style.md` with the adapted ASD-STE100 rules, the rule that a user-visible
  change updates the matching docs page, and the ADR exemption.
- Add `.github/workflows/docs.yml` from the Zensical GitHub Pages recipe: deploy on push to
  `main` and on `workflow_dispatch`, with the Pages permissions, `github-pages` environment and
  build/upload/deploy steps, without caching. The spec allows a pinned Zensical install.
- Ignore the generated `site/` directory in `.gitignore` outside the `loomwright:start (managed)`
  block, and add one line in `README.md` linking the docs site.
- Extend `test/docs.test.ts` with assertions for the config keys, every `nav` path, both new
  pages, the workflow's `site` output, the `site/` ignore entry and the README link.

## Capabilities

### New Capabilities

- `docs-site`: Zensical configuration, explicit navigation, landing and writing-style pages,
  GitHub Pages deployment workflow, ignore and README link, and docs test coverage.

### Modified Capabilities

- None.

## Impact

- Repo: `loomwright`.
- Files: `zensical.toml`, `docs/index.md`, `docs/writing-style.md`,
  `.github/workflows/docs.yml`, `.gitignore`, `README.md`, `test/docs.test.ts`.
- APIs, contracts and data: none. No package manifest, source package, config or contract
  changes; Zensical is Python and runs only in the docs workflow.
- Existing docs paths (`README.md`, `ARCHITECTURE.md`, `docs/cli.md`, `docs/tui.md`,
  `docs/events.md`, `docs/decisions/`) stay unchanged. A human must set the repository's GitHub
  Pages source to GitHub Actions in the repository settings.
