# Tasks — fix-go-format-gate-scope

Every task runs `bun run format` and leaves `bun run check` green. The real-Go test in
`packages/cli/test/gates-run.test.ts` skips when `go` is missing; run it explicitly with
`bun test packages/cli/test/gates-run.test.ts` when Go is installed. No protocol, event,
config, snapshot or run-state schema changes, and no template or plugin rebuild is needed.

## 1. loomwright

- [ ] 1.1 Replace the Go profile full-mode format command with a `go list ./...` package file scan piped to `gofmt -l`, keeping the scoped form unchanged
  - repo: loomwright
  - deps: none
  - touches: packages/core/src/profiles/index.ts
- [ ] 1.2 Cover Go full-mode format gate resolution and the unchanged task-mode scoped command in unit tests
  - repo: loomwright
  - deps: 1.1
  - touches: packages/core/test/gates-resolve.test.ts
- [ ] 1.3 Add the real-Go full-mode format test with an unformatted file planted under `.factory/cache/go/mod`, an unformatted repository file, `testdata`/dot directories, and a malformed `go.mod`
  - repo: loomwright
  - deps: 1.1
  - touches: packages/cli/test/gates-run.test.ts
- [ ] 1.4 Add a patch changeset for the Go format gate fix
  - repo: loomwright
  - deps: none
  - touches: .changeset/fix-go-format-gate-scope.md
