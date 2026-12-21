# Tasks — write-ste-user-guide

Each task updates docs only and leaves `bun run test`, `bun run lint`, `bun run format:check`
and `bun run typecheck` green; run `zensical build --clean` after the last task.

## 1. loomwright

- [x] 1.1 Add `docs/guide/index.md` and `docs/guide/install.md` in STE style: overview, audience, links to all guide pages; requirements, `bunx @loomwright/cli init`, `npx @loomwright/cli init`, `loomwright doctor`, `loomwright completion`, and `loomwright adopt` with `--all`, `--dry-run`, `--normalize` and `--preserve-progress`
  - repo: loomwright
  - deps: none
  - touches: docs/guide/index.md, docs/guide/install.md
- [x] 1.2 Add `docs/guide/workspaces.md` in STE style: single and submodules layouts, factory-owned paths, `change/<id>` branches, `repoint` and cross-repo contracts
  - repo: loomwright
  - deps: none
  - touches: docs/guide/workspaces.md
- [x] 1.3 Add `docs/guide/change-flow.md` in STE style: numbered flow from run to close, approval gate, local-only commits, status and recovery commands, and the exit codes list
  - repo: loomwright
  - deps: none
  - touches: docs/guide/change-flow.md
- [x] 1.4 Add `docs/guide/refinement-and-quick-tasks.md` in STE style: refine, run --request, quick, agent-raised questions, clarify timeout, --no-interactive and the TUI answer flow
  - repo: loomwright
  - deps: none
  - touches: docs/guide/refinement-and-quick-tasks.md
- [x] 1.5 Add `docs/guide/configuration.md` in STE style: full key and default table from the README reference plus the schema-only keys with the mismatch note, editor schema path, update and unmanaged rules
  - repo: loomwright
  - deps: none
  - touches: docs/guide/configuration.md
- [x] 1.6 Add `docs/guide/update.md` in STE style: update --dry-run, update, rollback, moving to another machine, and the Ponytail overview with a link to docs/bench/README.md
  - repo: loomwright
  - deps: none
  - touches: docs/guide/update.md
- [x] 1.7 Update `zensical.toml` with the Guide section before Reference listing all seven guide pages, and update `docs/index.md` to link the guide while keeping existing links
  - repo: loomwright
  - deps: 1.1, 1.2, 1.3, 1.4, 1.5, 1.6
  - touches: zensical.toml, docs/index.md
