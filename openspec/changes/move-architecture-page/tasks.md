# Tasks — move-architecture-page

Docs, site config and tests only. Read `ARCHITECTURE.md`, `docs/writing-style.md`,
`zensical.toml`, `docs/index.md` and `test/docs.test.ts` first. Treat every technical fact,
table row, command, path, Mermaid diagram and anchored string as frozen text.

## 1. loomwright
- [ ] 1.1 Create `docs/architecture.md` from the content of root `ARCHITECTURE.md` and rewrite its prose in ASD-STE100 style following `docs/writing-style.md`: split long paragraphs, use active voice, present tense and short sentences, write procedures as imperative steps with one action each, put conditions before actions and keep one term per concept; keep every table row, command, path, Mermaid diagram, state machine and stale claim unchanged; rewrite only the three links to `decisions/`, `cli.md` and `../CHANGELOG.md`; preserve `Loomwright is a CLI` in the first 5 lines, `subgraph cli[Loomwright CLI]`, `packages/cli/src/`, `packages/cli/dist/cli.js`, `packages/core/src/pipeline/`, `packages/core/src/plugin/entry.ts`, `packages/core/src/migrations/NNN-*.ts`, `cli → core → protocol`, `.factory/events/`, `.factory/events/<id>.jsonl`, `.factory/commands/`, `live-driver`, `packages/core/src/events/`, `.opencode/plugins/factory.js` and no backticked `src/` path; add no new technical fact
  - repo: loomwright
  - deps: none
  - touches: docs/architecture.md
- [ ] 1.2 Replace root `ARCHITECTURE.md` with a short redirect that links to `docs/architecture.md` and carries no architecture content; leave the `README.md` link unchanged because the README is not slim
  - repo: loomwright
  - deps: none
  - touches: ARCHITECTURE.md
- [ ] 1.3 Add `architecture.md` first in the Reference section of the `zensical.toml` nav and add an `[Architecture](architecture.md)` link first in the Documentation list of `docs/index.md`
  - repo: loomwright
  - deps: 1.1
  - touches: zensical.toml, docs/index.md
- [ ] 1.4 Update `test/docs.test.ts`: repoint the four architecture reads from `ARCHITECTURE.md` to `docs/architecture.md` without weakening their assertions, add a test that root `ARCHITECTURE.md` links to `docs/architecture.md`, add `architecture.md` to the Reference nav token sequence and the landing page link list, add `docs/architecture.md` with targets `../CHANGELOG.md`, `cli.md` and `decisions/` to the relative-link expectations table, and add a scope test that the change diff touches only `ARCHITECTURE.md`, `docs/architecture.md`, `zensical.toml`, `docs/index.md` and `test/docs.test.ts` (excluding `openspec/` and `factory-records/`); run `bun test test/docs.test.ts`
  - repo: loomwright
  - deps: 1.1, 1.2, 1.3
  - touches: test/docs.test.ts
