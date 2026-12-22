# docs-site Specification

## Purpose

TBD - created by archiving change add-zensical-docs-site. Update Purpose after archive.

## Requirements

### Requirement: Zensical site configuration

`zensical.toml` at the repository root SHALL set `site_name = "Loomwright"`,
`site_url = "https://supporterino.github.io/Loomwright/"`, `docs_dir = "docs"` and
`site_dir = "site"`. It SHALL enable the `navigation.sections`, `navigation.path` and
`navigation.top` theme features.

#### Scenario: site identity and directories are configured

- **WHEN** `zensical.toml` is read
- **THEN** it contains `site_name = "Loomwright"`, `site_url = "https://supporterino.github.io/Loomwright/"`, `docs_dir = "docs"` and `site_dir = "site"`

#### Scenario: navigation theme features are enabled

- **WHEN** `zensical.toml` is read
- **THEN** the `[project.theme]` features include `navigation.sections`, `navigation.path` and `navigation.top`

### Requirement: Explicit navigation structure

`zensical.toml` SHALL define an explicit `nav` that lists `index.md` first, then a `Guide` section with the eight guide pages, the Reference section with `architecture.md`, `cli.md`, `tui.md`, `events.md`, `deprecations.md` and `runtime-adapters.md`, the Development section with `writing-style.md`, `development.md`, `adding-a-language-profile.md`, `releasing.md`, `releasing-checklist.md` and `bench/README.md`, and the Decisions section with `decisions/README.md`.

#### Scenario: navigation sections list the docs pages

- **WHEN** `zensical.toml` is read
- **THEN** `nav` starts with `index.md` and then lists the `Guide`, `Reference`, `Development` and `Decisions` sections
- **AND** Guide contains `guide/index.md`, `guide/install.md`, `guide/workspaces.md`, `guide/change-flow.md`, `guide/refinement-and-quick-tasks.md`, `guide/configuration.md`, `guide/update.md` and `guide/troubleshooting.md`
- **AND** Reference contains `architecture.md`, `cli.md`, `tui.md`, `events.md`, `deprecations.md` and `runtime-adapters.md`
- **AND** Development contains `writing-style.md`, `development.md`, `adding-a-language-profile.md`, `releasing.md`, `releasing-checklist.md` and `bench/README.md`
- **AND** Decisions contains `decisions/README.md`

### Requirement: Navigation entries are valid public pages

Every Markdown path in the `nav` SHALL resolve to an existing file under `docs/`. The `nav`
MUST NOT include `plan.md`, `research/`, `audit/` or `e2e/` paths. `zensical.toml` SHALL set
`exclude_docs` with `/plan.md`, `/research/`, `/audit/` and `/e2e/` so those internal notes
are excluded from the built site.

#### Scenario: every nav path exists

- **WHEN** each path in the `nav` is resolved under `docs/`
- **THEN** the file exists

#### Scenario: internal notes are left out of the nav

- **WHEN** the `nav` is read
- **THEN** it contains no `plan.md`, `research/`, `audit/` or `e2e/` path

#### Scenario: internal notes are excluded from the built site

- **WHEN** `zensical.toml` is read
- **THEN** `exclude_docs` lists `/plan.md`, `/research/`, `/audit/` and `/e2e/`

### Requirement: Landing page

`docs/index.md` SHALL exist and SHALL be a short landing page in ASD-STE100 style. It SHALL link to the user guide, architecture page, CLI reference, TUI, event stream, deprecations, runtime adapters, writing style, development, adding a language profile, releasing, releasing checklist, bench, decision records and the repository at `https://github.com/Supporterino/Loomwright`.

#### Scenario: landing page links the documentation sections and repository

- **WHEN** `docs/index.md` is read
- **THEN** it links to `guide/index.md`, `architecture.md`, `cli.md`, `tui.md`, `events.md`, `deprecations.md`, `runtime-adapters.md`, `writing-style.md`, `development.md`, `adding-a-language-profile.md`, `releasing.md`, `releasing-checklist.md`, `bench/README.md` and `decisions/README.md`
- **AND** it links to `https://github.com/Supporterino/Loomwright`

### Requirement: Writing style guide

`docs/writing-style.md` SHALL document the adapted ASD-STE100 rules: active voice, imperative
steps, one action per step, short sentences, present tense, condition before action and stable
terms. It SHALL require a user-visible change to update the matching docs page. It SHALL state
that ADRs keep Context, Decision and Consequences and are not rewritten.

#### Scenario: STE rules are documented

- **WHEN** `docs/writing-style.md` is read
- **THEN** it names active voice, imperative steps, one action per step, short sentences, present tense, condition before the action and stable terms

#### Scenario: user-visible changes update the docs

- **WHEN** `docs/writing-style.md` is read
- **THEN** it states that a user-visible change updates the matching docs page

#### Scenario: decision records are exempt

- **WHEN** `docs/writing-style.md` is read
- **THEN** it names `Context`, `Decision` and `Consequences`
- **AND** it states that decision records are not rewritten

### Requirement: Docs workflow triggers and permissions

`.github/workflows/docs.yml` SHALL trigger on a push to `main` and on `workflow_dispatch`.
It SHALL grant `contents: read`, `pages: write` and `id-token: write` permissions.

#### Scenario: docs workflow triggers on main pushes and manual runs

- **WHEN** `.github/workflows/docs.yml` is read
- **THEN** it has a `push` trigger for the `main` branch
- **AND** it has a `workflow_dispatch` trigger

#### Scenario: docs workflow has Pages permissions

- **WHEN** `.github/workflows/docs.yml` is read
- **THEN** its permissions include `contents: read`, `pages: write` and `id-token: write`

### Requirement: Docs workflow builds and deploys the site

`.github/workflows/docs.yml` SHALL define a `deploy` job with the `github-pages` environment.
The job MUST run `actions/configure-pages`, `actions/checkout`, `actions/setup-python`, a
Zensical install (`pip install zensical` or a pinned `pip install zensical==<version>`),
`zensical build --clean`, `actions/upload-pages-artifact` with `path: site` and
`actions/deploy-pages` in that order, without caching.

#### Scenario: deploy job builds and publishes the site

- **WHEN** `.github/workflows/docs.yml` is read
- **THEN** it defines job `deploy` with environment `github-pages`
- **AND** its steps run `actions/configure-pages`, `actions/checkout`, `actions/setup-python`, a Zensical install (`pip install zensical` or a pinned `pip install zensical==<version>`), `zensical build --clean`, `actions/upload-pages-artifact` with `path: site` and `actions/deploy-pages` in that order

#### Scenario: the docs workflow does not cache

- **WHEN** `.github/workflows/docs.yml` is read
- **THEN** it uses no `actions/cache` step and no `cache` input

### Requirement: Generated site directory is ignored

`.gitignore` SHALL ignore the generated `site/` directory with an entry outside the
`loomwright:start (managed)` block.

#### Scenario: site is ignored outside the managed block

- **WHEN** `.gitignore` is read
- **THEN** `site/` appears on a line before `# loomwright:start (managed)`

### Requirement: README links the docs site

`README.md` SHALL include one line that links the documentation site at
`https://supporterino.github.io/Loomwright/` without changing the existing asserted header,
commands or reference rows.

#### Scenario: README links the documentation site

- **WHEN** `README.md` is read
- **THEN** a line links to `https://supporterino.github.io/Loomwright/`

### Requirement: Docs tests cover the site assets

`test/docs.test.ts` SHALL assert the `zensical.toml` keys, that every `nav` path exists under
`docs/`, that `exclude_docs` lists the internal notes, that `docs/index.md` and
`docs/writing-style.md` exist, that `.github/workflows/docs.yml` builds `site`, that
`.gitignore` ignores `site/` and that `README.md` links the docs site.

#### Scenario: docs test assertions cover the site files

- **WHEN** `test/docs.test.ts` is read
- **THEN** it contains assertions for `zensical.toml`, `exclude_docs`, `docs/index.md`, `docs/writing-style.md`, `.github/workflows/docs.yml`, `site/` and the docs-site URL
