# Proposal: Fix Go format gate scope

## Why

In Loomwright 1.5.x through 1.7.0, a Go repo using the Go profile (`gates.scripts: {}`) fails its
full-mode format gate with `needs gofmt:` for files under `.factory/cache/go/mod`, even when none
of the repo's own Go files need formatting. `cacheEnv` puts `GOMODCACHE` at
`<root>/.factory/cache/go/mod`, inside the workspace, and the Go profile's full-mode format gate
runs `gofmt -l .`, which walks dot-directories and reports downloaded third-party module sources.
`go vet ./...`, `go test ./...` and `golangci-lint run` follow `./...` rules and ignore dot
directories, so only the format gate is hit; every Go repo with a non-gofmt-clean dependency hits
this on its first full-suite run.

## What Changes

- The Go profile's full-mode `format` gate derives its file list from `go list ./...` (each
  package's `GoFiles` and `TestGoFiles`) and runs `gofmt -l` on those files only. It keeps the
  `needs gofmt:` failure output and fails when `go list ./...` fails.
- The task-mode `scoped` format command (`gofmt -l {files}`) is unchanged.
- `GOMODCACHE` stays at `<root>/.factory/cache/go/mod`; the Go caches are not moved out of the
  workspace.
- Tests cover gate resolution and a real-Go full-mode run with an unformatted `.go` file planted
  under `.factory/cache/go/mod` (ignored) and an unformatted repository file (reported).
- A patch changeset for `@loomwright/cli`.

## Capabilities

### New Capabilities

- `go-profile-gates`: Go profile full-mode format gate checks only repository package files from
  `go list ./...`, ignores workspace cache directories and `testdata` or dot directories, keeps
  `needs gofmt:` failure output, and leaves the file-scoped task-mode command unchanged; the Go
  module cache stays under the workspace.

### Modified Capabilities

- none

## Impact

- **Repos:** `loomwright` only.
- **APIs:** none; only the Go profile gate table in `packages/core/src/profiles/index.ts` changes
  (`PROFILES.go.gates.format[0].command`).
- **Config:** none.
- **Contracts:** none configured.
- **Data:** none. Gate snapshots are per-change copies; changes approved before this fix keep the
  old command until `loomwright gates refresh <id>`.
- **Tests:** `packages/core/test/gates-resolve.test.ts` and
  `packages/cli/test/gates-run.test.ts`.
- **Release:** a patch changeset for `@loomwright/cli`.
