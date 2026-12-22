## Why

`ARCHITECTURE.md` sits at the repository root, so Zensical cannot publish it and site readers cannot reach it. Its prose also uses the old dense style. Readers of the documentation site need the architecture page beside the other reference pages, and existing links to the root file must keep working.

## What Changes

- Move the content of `ARCHITECTURE.md` to `docs/architecture.md` and rewrite its prose to follow `docs/writing-style.md` (ASD-STE100).
- Keep every technical fact, table row, command, path, Mermaid diagram and state machine unchanged. Preserve the strings `test/docs.test.ts` asserts, including the package paths, the diagram label, the event-stream anchors and the plugin anchors.
- Rewrite the moved page's three links as docs-relative targets: `decisions/`, `cli.md` and `../CHANGELOG.md`.
- Replace root `ARCHITECTURE.md` with a short redirect to `docs/architecture.md`, so links to the root path, including the protected workspace instructions, resolve.
- Add `architecture.md` to the Reference section in the `zensical.toml` nav and add an architecture link to `docs/index.md`.
- Keep the root `ARCHITECTURE.md` link in `README.md` when the README is not slim; update it to `docs/architecture.md` only when the README is already slim.
- Update `test/docs.test.ts` so the architecture assertions read `docs/architecture.md`, add a redirect assertion, and update the nav and landing-page token lists.
- Update the `typed-event-stream`, `monorepo-layout`, `factory-tui` and `reference-pages` specs to point at `docs/architecture.md` in place of root `ARCHITECTURE.md`.
- Leave ADRs, research, audit, E2E docs, `AGENTS.md`, `.opencode/`, source files, package manifests and changesets untouched.

## Capabilities

### New Capabilities

- `architecture-page`: the moved architecture page, its STE style, preserved facts and test anchors, docs-relative links, the root redirect, the README link rule and the change scope.

### Modified Capabilities

- `docs-site`: the Reference navigation section and the landing page also list the architecture page.
- `documentation`: the current-facing docs requirement names `docs/architecture.md` in place of root `ARCHITECTURE.md`.
- `typed-event-stream`, `monorepo-layout`, `factory-tui` and `reference-pages`: their requirements that name root `ARCHITECTURE.md` point at `docs/architecture.md`.

## Impact

- Repo: `loomwright` only.
- Docs: new `docs/architecture.md`; root `ARCHITECTURE.md` becomes a redirect; `docs/index.md` gains a link; `README.md` only if its slim-README rule requires it.
- Site config: `zensical.toml` lists `architecture.md` under Reference.
- Specs: `docs-site`, `documentation`, `typed-event-stream`, `monorepo-layout`, `factory-tui` and `reference-pages` deltas point architecture references at `docs/architecture.md`.
- Tests: `test/docs.test.ts` reads the moved page, checks the redirect and the updated nav and landing lists, and keeps every existing assertion.
- APIs/contracts: none; no config schema, CLI, event or Helm change.
- Data: none. Docs, site config and tests only; no package manifest, lockfile or changeset.
