# Design — move-architecture-page

## Context

Root `ARCHITECTURE.md` holds the architecture reference but sits outside `docs/`, so
`zensical.toml` cannot publish it. The docs test reads it directly and pins many phrases, paths
and anchors. Existing links to the root path come from `README.md` and the protected
`AGENTS.md` workspace instructions. The docs site already has a Reference section and landing
page that list the reference pages.

## Decisions

1. **Add an `architecture-page` capability; modify `docs-site`, `documentation`,
   `typed-event-stream`, `monorepo-layout`, `factory-tui` and `reference-pages`.** The new
   capability covers the moved page, its style, preserved facts and anchors, the root redirect,
   the README link rule and the scope limit. `docs-site` changes its Reference nav and landing
   page requirements; `documentation` changes its current-facing docs requirement to name
   `docs/architecture.md`; the four other specs change their root `ARCHITECTURE.md` references
   to `docs/architecture.md` so they do not expect content at the redirect. Rejected: leaving
   the existing specs to drift, which would make the spec suite contradict itself.
2. **Move the content and rewrite prose only.** `docs/architecture.md` keeps every table,
   command block, Mermaid diagram source, state machine and path byte-identical except for the
   three link targets. The rewrite follows `docs/writing-style.md` and leaves every technical
   claim as it is, stale or not; mismatches go in the change report instead of a silent fix.
   Rejected: correcting stale claims, because the request keeps the content factual and bars
   changes to component boundaries and diagram structure.
3. **Rewrite only the three links that cross the file move.** The decision log link becomes
   `decisions/`, the CLI link becomes `cli.md`, and the changelog link becomes
   `../CHANGELOG.md`. All inline code paths and commands stay unchanged. Rejected: rewriting
   every path-like string, because most are code references, not links, and tests pin them.
4. **Replace root `ARCHITECTURE.md` with a Markdown redirect.** The root file becomes a short
   link to `docs/architecture.md`. This keeps existing paths resolving, including the protected
   `AGENTS.md` table reference, without publishing a second page. Rejected: deleting the root
   file, and an HTML meta redirect, because GitHub renders the Markdown link and the docs test
   can assert it.
5. **Put `architecture.md` first in the Reference nav and first in the landing page docs list.**
   The overview reads before the command reference. Rejected: appending it after runtime
   adapters, where readers meet it last.
6. **Keep the README link when the README is not slim.** `README.md` is about 280 lines with the
   full configuration reference, so it is not slim; the existing `[ARCHITECTURE.md](ARCHITECTURE.md)`
   link stays and resolves through the redirect. The spec keeps the conditional rule so a later
   slim README updates the link to `docs/architecture.md`. Rejected: editing the README link
   now against the request's condition.
7. **Extend `test/docs.test.ts` in place.** Repoint the architecture reads to
   `docs/architecture.md`, keep every existing assertion, add the redirect check, add
   `architecture.md` to the nav and landing lists, add the moved page to the relative-link
   target table, and add a diff-scope check. Rejected: a new test file, because the docs test
   already owns these assertions.
8. **No changeset and no ADR.** The change touches docs, site config and one test file only; no
   package manifest changes, and ADRs are not rewritten.

## Contract changes

None. No API schema, event, Helm values or config key changes.

## Risks

- **Pinned anchors.** The docs test pins exact strings; the rewrite must keep them and not
  introduce a backticked `src/` path. Run `bun test test/docs.test.ts` after the move.
- **STE compliance is review-checked.** No linter enforces active voice or sentence length;
  the reviewer compares `docs/architecture.md` with `docs/writing-style.md`.
- **Other root-path references stay.** Historical docs under `docs/decisions/`,
  `docs/research/`, `docs/audit/` and `docs/e2e/` keep their `ARCHITECTURE.md` references;
  the four affected capability specs now point at `docs/architecture.md` instead.
- **Stale architecture claims stay.** The rewrite does not fix factual drift; record any
  mismatch found in the change report.
- **README slim rule is an assumption.** The README is not slim today, so no README edit is
  planned. If review decides the README is slim, its link changes to `docs/architecture.md`.
- **Site build check.** Run `zensical build --clean`; if Zensical is unavailable locally, CI
  provides the build check.
- **Historical docs untouched.** ADRs, research, audit and E2E pages keep their
  `ARCHITECTURE.md` references as historical text.
