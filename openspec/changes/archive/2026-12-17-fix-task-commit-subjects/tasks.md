# Tasks — fix-task-commit-subjects

Every task runs `bun run format` and leaves `bun run check` green. Touched integration suites
(`packages/cli/test/git.test.ts`, `quick.test.ts`, `review-loop.test.ts`, `contract-gate.test.ts`,
`packages/core/test/commit-signing.test.ts`, `test/docs.test.ts`) are outside the unit tier, so run
the listed test file with `bun test <path>` explicitly. No protocol, event or run-state schema
changes, and no template/plugin rebuild is needed.

## 1. loomwright

- [x] 1.1 Add `commits.subjectMaxLength` to the config schema and rendered initial config
  - repo: loomwright
  - deps: none
  - touches: packages/core/src/config/schema.ts, packages/core/src/config/render.ts, packages/core/test/context-v3.test.ts, packages/core/test/operator-config-schema.test.ts, packages/cli/test/commit-signing-pause.test.ts
- [x] 1.2 Implement prefix-aware, area-scoped, capped commit subjects and review-fix subjects in `git/commit.ts`
  - repo: loomwright
  - deps: none
  - touches: packages/core/src/git/commit.ts, packages/cli/test/git.test.ts
- [x] 1.3 Add optional commit body plumbing to `commitAll`, `commitPaths`, `commitTask`, `message` and the pending-commit marker
  - repo: loomwright
  - deps: 1.2
  - touches: packages/core/src/git/commit.ts, packages/cli/test/git.test.ts, packages/core/test/commit-signing.test.ts
- [x] 1.4 Wire capped subjects and bodies into task, quick and review-fix commits, and store findings on contract-review fix tasks
  - repo: loomwright
  - deps: 1.1, 1.2, 1.3
  - touches: packages/core/src/pipeline/implement.ts, packages/core/src/pipeline/quick.ts, packages/core/src/pipeline/contracts.ts, packages/cli/test/quick.test.ts, packages/cli/test/review-loop.test.ts, packages/cli/test/test-gap-findings.test.ts, packages/cli/test/contract-gate.test.ts
- [x] 1.5 Document the subject settings and rules, record ADR-0061 and add the changeset
  - repo: loomwright
  - deps: 1.1, 1.2, 1.3, 1.4
  - touches: README.md, docs/cli.md, docs/decisions/0061-task-commit-subjects.md, docs/decisions/README.md, test/docs.test.ts, .changeset/fix-task-commit-subjects.md
