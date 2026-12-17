---
"@loomwright/cli": patch
---

Scope the Go profile's full-mode format gate to repository package files from
`go list ./...` before running `gofmt -l`, ignoring unformatted third-party
modules under `.factory/cache/go/mod`, `testdata` and dot directories, while
keeping the task-mode scoped `gofmt -l {files}` command unchanged; `go list`
failures fail the gate.
