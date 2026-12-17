# go-profile-gates Specification

## Purpose

TBD - created by archiving change fix-go-format-gate-scope. Update Purpose after archive.

## Requirements

### Requirement: Go full-mode format gate checks only repository package files
The Go profile's full-mode `format` gate SHALL derive its file list from `go list ./...`, taking
each package's `GoFiles` and `TestGoFiles` under that package's directory, and run `gofmt -l` on
those files only. It MUST NOT invoke `gofmt` on `.` or walk directories outside the `./...`
package pattern, so dot-directories such as `.factory/cache/go/mod` and `testdata` directories
are not checked.

#### Scenario: Unformatted downloaded module is ignored
- **WHEN** a single-layout Go repo has a formatted `main.go` and an unformatted
  `.factory/cache/go/mod/github.com/example/dep/dep.go`, and its Go profile gates run in full
  mode
- **THEN** the `format` gate passes with no `needs gofmt:` output

#### Scenario: testdata and dot directories are ignored
- **WHEN** a Go repo has formatted `main.go` beside unformatted `testdata/legacy.go` and
  `.hidden/dep.go`
- **THEN** the full-mode `format` gate passes

#### Scenario: Each Go module target checks its own packages
- **WHEN** a Go repo has a root `go.mod` with formatted `main.go` and `tools/go.mod` with
  unformatted `tools/gen.go`
- **THEN** the full-mode `format` gate at `.` passes and the gate at `tools` fails naming
  `tools/gen.go`

### Requirement: Go full-mode format gate reports repository files only
When the derived file list contains files `gofmt -l` reports, the Go profile's full-mode `format`
gate SHALL exit non-zero and print `needs gofmt:` followed by those files. When none are reported
it SHALL exit zero with no `needs gofmt:` output. When `go list ./...` exits non-zero, the gate
SHALL exit non-zero.

#### Scenario: Unformatted repository file fails with needs gofmt
- **WHEN** `main.go` in a Go repo contains `package main\nfunc   main( ) {}\n` and full-mode
  gates run
- **THEN** the `format` gate fails, its output contains `needs gofmt:` and `main.go`, and it
  names no file under `.factory/cache/go/mod`

#### Scenario: go list failure fails the gate
- **WHEN** `go.mod` is malformed so `go list ./...` exits non-zero
- **THEN** the full-mode `format` gate fails

### Requirement: Go task-mode format gate stays file-scoped
The Go profile's task-mode (`scoped`) `format` gate SHALL remain
`out="$(gofmt -l {files})"; [ -z "$out" ] || { echo "needs gofmt:"; echo "$out"; exit 1; }`. It
MUST check only the changed Go files passed in `{files}` and MUST NOT run `go list ./...` or scan
the whole module.

#### Scenario: Task mode keeps file-scoped gofmt
- **WHEN** a task changes `internal/http/health.go` in a Go repo and task-mode gates resolve
- **THEN** the `format` command is
  `out="$(gofmt -l internal/http/health.go)"; [ -z "$out" ] || { echo "needs gofmt:"; echo "$out"; exit 1; }`
  and contains no `go list`

### Requirement: Go module cache stays inside the workspace
`cacheEnv` SHALL keep `GOMODCACHE` at `<root>/.factory/cache/go/mod` and `GOCACHE` at
`<root>/.factory/cache/go/build`. This change MUST NOT move the Go caches out of the workspace. A
Go repo with downloaded modules under `.factory/cache/go/mod` SHALL still pass the full-mode
`format` gate when its own Go files are formatted.

#### Scenario: Downloaded modules remain under the workspace cache
- **WHEN** `installDeps` runs for a Go repo with a `go.sum` and an unformatted `dep.go` is planted
  under `<root>/.factory/cache/go/mod`
- **THEN** `<root>/.factory/cache/go/mod` exists, `GOMODCACHE` is
  `<root>/.factory/cache/go/mod`, and the full-mode `format` gate passes
