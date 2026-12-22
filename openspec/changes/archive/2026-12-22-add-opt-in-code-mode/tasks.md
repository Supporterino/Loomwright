## 1. loomwright

- [x] 1.1 Add the `codeMode` config key, default, initial config output and tests
  - repo: loomwright
  - deps: none
  - touches: packages/core/src/config/schema.ts, packages/core/src/config/render.ts, test/config.test.ts
- [x] 1.2 Add code mode permission rules and pass the flag through agent access
  - repo: loomwright
  - deps: 1.1
  - touches: packages/core/src/policy/permissions.ts, packages/core/src/render/workspace.ts, packages/core/src/pipeline/context.ts, packages/core/test/render.test.ts
- [x] 1.3 Test rendered and runtime session permissions for enabled and disabled code mode
  - repo: loomwright
  - deps: 1.2
  - touches: packages/core/test/runtime-port.test.ts, packages/core/test/context-v3.test.ts
- [x] 1.4 Document code mode, add ADR 0064 and the minor changeset, and extend docs tests
  - repo: loomwright
  - deps: 1.1, 1.2
  - touches: README.md, packages/cli/README.md, docs/guide/configuration.md, docs/decisions/0064-code-mode.md, docs/decisions/README.md, .changeset/add-opt-in-code-mode.md, test/docs.test.ts
