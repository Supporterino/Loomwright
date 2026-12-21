# Design — add-zensical-docs-site

## Context

Documentation lives in a long `README.md`, flat files under `docs/` and internal notes
(`docs/plan.md`, `docs/research/`, `docs/audit/`, `docs/e2e/`). No static site config, ignore
entry or Pages workflow exists. The existing docs tests assert exact README strings and scan
`docs/decisions/` for historical content, so existing paths and files must stay untouched.

Zensical is a Python static site generator configured by `zensical.toml` at the repository root.
Its GitHub Pages recipe uses `actions/configure-pages`, `actions/upload-pages-artifact` and
`actions/deploy-pages` and recommends against CI caches for now
(https://zensical.org/docs/publish-your-site/).

## Decisions

### Root config with an explicit nav

Put `zensical.toml` at the root with `site_name`, `site_url`, `docs_dir = "docs"`,
`site_dir = "site"`, `exclude_docs` for `/plan.md`, `/research/`, `/audit/` and `/e2e/`, an
explicit `nav`, and `[project.theme]` features `navigation.sections`, `navigation.path` and
`navigation.top`. The site URL follows from the repository URL in `package.json`
(`Supporterino/Loomwright`).

- Rejected: auto-generated navigation. It would expose internal notes and give no stable section
  order or titles.
- Rejected: leaving internal notes out of the `nav` only. `exclude_docs` keeps them out of the
  built site as well, so they are not published under `site/`.
- Rejected: `not_in_nav` patterns with automatic navigation. The required sections and page order
  are explicit in the request.
- Rejected: moving files or adding `docs/index.md` as part of a restructure. Existing docs paths
  are read by tests.

### New pages and writing rules

Add `docs/index.md` as a short landing page and `docs/writing-style.md` with the adapted
ASD-STE100 rules, the docs-update rule for user-visible changes, and the ADR exemption. ADRs keep
their existing `Context`/`Decision`/`Consequences` form; editing existing ADRs or the decisions
index is out of scope.

- Rejected: rewriting existing docs pages now. The request keeps existing paths and content
  unchanged; later rewrites follow the new style page.
- Rejected: adding an ADR for this change. The request scope lists the exact files to add or
  edit and does not include `docs/decisions/`.

### GitHub Pages workflow

Add `.github/workflows/docs.yml` from the Zensical recipe: trigger on push to `main` and
`workflow_dispatch`; top-level permissions `contents: read`, `pages: write`, `id-token: write`;
one `deploy` job with the `github-pages` environment; steps in recipe order; no cache. Follow
repo workflow conventions where they do not conflict (`runs-on: ubuntu-24.04`, `timeout-minutes`,
`persist-credentials: false`, pinned action majors from the recipe). The spec allows the install
step to pin Zensical as `pip install zensical==<version>`, so the workflow can pin the package
and the Python version.

- Rejected: adding Zensical to `package.json` scripts or Bun devDependencies. Zensical is Python
  and runs only in the docs workflow.
- Rejected: a CI cache step. The Zensical recipe advises against caching for now and the request
  forbids it.
- Rejected: job-level-only least-privilege permissions pattern. The recipe's documented
  permission set is kept at the workflow level; only this deploy job exists.

### Ignore, README link and tests

Add `site/` to `.gitignore` before `# loomwright:start (managed)` so the managed block stays
untouched. Add one sentence line to `README.md` after the intro links so the first-15-line brand
assertions and command assertions stay intact. Extend `test/docs.test.ts` instead of adding a
new test file: it already owns docs assertions and has a recorded timing entry, and the suite
layout test rejects basename collisions.

- Rejected: a separate `test/docs-site.test.ts`. Keeps docs checks together and avoids a new
  timing entry unless needed.
- Rejected: adding a TOML parser dependency. Tests can use targeted string/regex assertions on
  `zensical.toml`, matching the existing docs tests.

## Contract Changes

None. No API schema, event or Helm contract changes. No package manifest changes.

## Risks

- Internal notes stay out of the navigation and out of the built site through the `nav` and
  `exclude_docs` entries, and the docs tests assert both. A new internal notes path must be
  added to `exclude_docs` and to the nav check.
- The current workflow installs Zensical unpinned (`pip install zensical`) and uses
  `python-version: 3.x`. The spec allows a pinned `pip install zensical==<version>`; pinning the
  package and the Python version in `.github/workflows/docs.yml` remains a follow-up outside
  this change.
- A human must set the repository's GitHub Pages source to GitHub Actions in repository settings
  before the first deploy succeeds.
- `zensical build --clean` could not be run in this workspace because Zensical is not installed
  locally; the docs workflow and a manual run provide that verification.
- The explicit nav is manual: new public docs pages must be added to `zensical.toml`.
- No ADR was added for these decisions even though repo convention asks for one; the request
  scope excluded it. A human can request one separately.
- Action versions follow the current Zensical recipe; they may need a bump when the recipe
  changes.
