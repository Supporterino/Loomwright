# Tasks — rewrite-reference-pages-ste100

Each task edits docs or the docs test only. Read `docs/writing-style.md`, `test/docs.test.ts`
and `test/rename-cleanup-docs.test.ts` first; treat every asserted heading, phrase, line start,
table row prefix, code block and link target as frozen text. After each task run
`bun test test/docs.test.ts test/rename-cleanup-docs.test.ts`; after the last task run
`bun run test`, `bun run lint`, `bun run format:check`, `bun run typecheck` and
`zensical build --clean`.

## 1. loomwright
- [ ] 1.1 Rewrite the prose of `docs/cli.md` from the title through `## tui` in ASD-STE100 style: split paragraphs, use short active present-tense sentences, numbered imperative steps with one action each and condition-before-action; keep every command synopsis, flag, config key, default, exit code, path, table meaning, fenced example and link target unchanged; preserve the first paragraph (`loomwright [-C <dir>] <command> [options]` and `@loomwright/cli`), `- **Gates:**`, `- Gates resolve as`, the exit-code, init, doctor, completion, adopt, repoint, update and land anchors, and `## tui`
  - repo: loomwright
  - deps: none
  - touches: docs/cli.md
- [ ] 1.2 Rewrite the prose of `docs/cli.md` from `## usage` through the end in ASD-STE100 style; keep every command synopsis, flag, config key, default, exit code, path, table meaning, fenced example and link target unchanged; preserve the headings and exact phrases asserted by `test/docs.test.ts`, including `### Which file holds the task plan` (`tasks.md`, `retry <id> --task <n> --add-touch`), `### Operator commits on a change branch` (`repos/<repo>`, `change/<id>`), `### Requests with backticks or quotes` (`--request-file`, `backticks`), `phases: ["full"], repos: ["client"]`, `commits.subjectMaxLength`, the default `72`, `full title is placed in the commit body`, `fix(<path>):`, `loomwright discard`, `gates refresh`, `--add-touch`, `--answer-file`, `--allow-plan-change`, `--request-file`, `crossRepoArtifacts`, `pin`, `direction`, `commits.sign` and `nonBlockingWarnings`
  - repo: loomwright
  - deps: 1.1
  - touches: docs/cli.md
- [ ] 1.3 Rewrite `docs/tui.md` in ASD-STE100 style; keep every key-table row, flag, exit code, command, path, code fence and link target unchanged; preserve all headings and the exact phrases asserted by `test/docs.test.ts`, including `Toggle the rewords mode for the selected run`, `recorded — applies at the next step`, `l`, `L`, `w`, `every run event`, `full-height`, `detached CLI children`, `in-process`, `never claims the answer was applied`, `A task's scope is its own step lines only`, `Tab` moves to the repo scope, `d diff`, before `l land`, `Diff — <id>`, the exact two-line string `answer, diff` / `and land are disabled`, the waiting terms, the key hints, the `q` row and the lowercase follow-up words
  - repo: loomwright
  - deps: none
  - touches: docs/tui.md
- [ ] 1.4 Rewrite `docs/events.md` in ASD-STE100 style; keep every topic, event name, payload field, table, JSON/JSONL code fence, path, command and link target unchanged; preserve `loomwright events`, `--json`, `status --watch`, `8 KiB`, `additive`, `live driver`, `persisted immediately`, `drops the late duplicate`, the waiting terms, `_(awaiting answer)_`, `upserts`, `question.raised`, the exact phrases asserted by `test/docs.test.ts` for the inbox and sequence rules, and the cross-link to `docs/cli.md`
  - repo: loomwright
  - deps: none
  - touches: docs/events.md
- [ ] 1.5 Rewrite `docs/deprecations.md` in ASD-STE100 style; keep the first table header (`Surface`, `Replacement`, `Deprecated in`, `Removed in`), every surface row with its replacement and `1.6.1`/`2.0.0`, the warning code block verbatim, `LOOMWRIGHT_NO_DEPRECATION_WARNINGS=1`, `## Internal names kept for now` with `AI_FACTORY_SANDBOX`, `AI_FACTORY_SCRUB` and plugin id `ai-factory` lines naming a reason, and ``## Remaining `ai-factory` references`` with `### Intentional` before `### Fixed` containing alias, changelog, ADR, audit, research and fixture
  - repo: loomwright
  - deps: none
  - touches: docs/deprecations.md
- [ ] 1.6 Rewrite `docs/runtime-adapters.md` in ASD-STE100 style; keep the lifecycle, turns, cancellation, events, permission, MCP, skills, model-id parsing, listModels, listCredentials, capabilities, availability, doctor, ask, registry registration, stub testing and second-adapter checklist terms; preserve `StubRuntime`, `.opencode/agents`, `.opencode/opencode.jsonc`, `plugin`, `standards`, `opencode-specific`, the lowercase `generalis` word, the `#capabilities`, `#ask` and `#model-id-parsing` anchors and the ADR 0063 link
  - repo: loomwright
  - deps: none
  - touches: docs/runtime-adapters.md
- [ ] 1.7 Rewrite `docs/bench/README.md` in ASD-STE100 style; keep every command block, table, field name, default, exit-code sentence, link and path unchanged, including `.txt`, `--repeat 3`, `docs/bench/<utc-date>-<suite>[-n].json` and `.md`, `.github/workflows/bench.yml`, ADR 0060, `packages/core/test/bench/tasks/<id>/` and `packages/core/test/bench/bench.config.jsonc`
  - repo: loomwright
  - deps: none
  - touches: docs/bench/README.md
- [ ] 1.8 Add relative-link assertions for the six reference pages to `test/docs.test.ts` without weakening existing assertions
  - repo: loomwright
  - deps: 1.1, 1.2, 1.3, 1.4, 1.5, 1.6, 1.7
  - touches: test/docs.test.ts
