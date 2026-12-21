## Why

The README holds the only end-to-end explanation of install, layouts, the change flow,
configuration and updates, and the documentation site has no task-oriented guide. Readers
of the site must piece together reference pages, and the prose is dense rather than
simplified technical English. A guide under `docs/guide/` lets a new user go from install
to a landed change in ASD-STE100 style while the reference pages keep their flag tables.

## What Changes

- Add `docs/guide/index.md` and six task pages (`install.md`, `workspaces.md`,
  `change-flow.md`, `refinement-and-quick-tasks.md`, `configuration.md`, `update.md`)
  written in ASD-STE100 style per `docs/writing-style.md`.
- Cover requirements, `bunx`/`npx` install, `doctor`, completion and OpenSpec adoption;
  both layouts, factory-owned files and cross-repo contracts; the full change flow, status
  and recovery commands, and exit codes; refinement, `run --request`, `quick`,
  agent-raised questions, timeout and `--no-interactive`; every `factory.config.jsonc` key
  and default plus editing/update rules; `update`, `rollback`, moving machines and Ponytail.
- Add a `Guide` section before `Reference` in `zensical.toml` and link the guide from
  `docs/index.md`, keeping existing reference links.
- Use `loomwright` and `@loomwright/cli` in command examples and link existing reference
  pages instead of copying their flag tables.

## Capabilities

### New Capabilities

- `user-guide`: the seven `docs/guide/` pages, their content coverage, STE style rules,
  relative links and use of `loomwright`/`@loomwright/cli`.

### Modified Capabilities

- `docs-site`: the explicit `nav` gains a `Guide` section before `Reference`, and the
  landing page links the guide while keeping its existing documentation and repository links.

## Impact

- Repo: `loomwright` only.
- Docs: `docs/guide/index.md`, `docs/guide/install.md`, `docs/guide/workspaces.md`,
  `docs/guide/change-flow.md`, `docs/guide/refinement-and-quick-tasks.md`,
  `docs/guide/configuration.md`, `docs/guide/update.md`, `docs/index.md` and
  `zensical.toml`.
- APIs/contracts: none (no workspace contracts configured; no config schema or CLI changes).
- Data: none. Approved scope changes no source, package or lockfile files and needs no
  changeset; the task `touches` list names only docs and `zensical.toml`, while
  `test/docs.test.ts` gains the scenario tests for the new specs.
- Reference sources read, not edited: `README.md`, `docs/cli.md`, `docs/writing-style.md`,
  `packages/core/src/config/schema.ts` and `docs/bench/README.md`.
