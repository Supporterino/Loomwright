## 1. loomwright

- [x] 1.1 Add the reword repair prompt with scenario-omission guidance
  - repo: loomwright
  - deps: none
  - touches: packages/core/src/pipeline/prompts.ts, packages/core/test/reword-repair.test.ts
- [x] 1.2 Run reword repair rounds in the architect session and cover them end to end
  - repo: loomwright
  - deps: 1.1
  - touches: packages/core/src/pipeline/reword.ts, packages/cli/test/reword.test.ts, test/fixtures/factory-script.ts
- [x] 1.3 Record ADR-0055 and update the reword documentation
  - repo: loomwright
  - deps: 1.2
  - touches: docs/decisions/0055-reword-validator-feedback.md, docs/decisions/README.md, docs/cli.md, ARCHITECTURE.md
- [x] 1.4 Add the changeset
  - repo: loomwright
  - deps: 1.1, 1.2
  - touches: .changeset/reword-validator-feedback.md
