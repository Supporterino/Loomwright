# Design — fix-go-format-gate-scope

## Context

`cacheEnv` (`packages/core/src/gates/install.ts`) sets
`GOMODCACHE=<root>/.factory/cache/go/mod` and `GOCACHE=<root>/.factory/cache/go/build`. In the
single layout the repo is the workspace root, so downloaded module sources sit inside the gated
worktree. The Go profile's full-mode `format` entry
(`packages/core/src/profiles/index.ts`, `PROFILES.go.gates.format[0].command`) is
`out="$(gofmt -l .)"; …`. `gofmt` walks dot-directories and only skips dot-files, so it reports
unformatted third-party modules under `.factory/cache/go/mod`. The other Go gates (`go vet ./...`,
`go test ./...`, `golangci-lint run`) ignore directories starting with `.` or `_`, plus
`testdata`, so only format fails.

Gate resolution runs the profile command in full mode and `scoped` in task mode
(`resolve.ts::profileGate`). The Go profile targets `"nested"`: every `go.mod` directory is a
target and gate commands run with that directory as cwd.

## Decisions

1. **Derive files from `go list ./...` (option 1, confirmed by the user), not `find` or a moved
   cache.** The full-mode command becomes:

   ```sh
   files="$(go list -f '{{$d := .Dir}}{{range .GoFiles}}{{$d}}/{{.}} {{end}}{{range .TestGoFiles}}{{$d}}/{{.}} {{end}}' ./...)"; [ $? -eq 0 ] || exit 1; out=""; if [ -n "$files" ]; then out="$(printf '%s\n' "$files" | xargs gofmt -l)" || exit 1; fi; [ -z "$out" ] || { echo "needs gofmt:"; echo "$out"; exit 1; }
   ```

   `./...` applies Go's package rules (skipping dot-directories, `_` directories, `testdata` and
   unused `vendor`), and each module target runs its own `go list ./...` from its directory.
   Rejected: `find . -name '*.go' -not -path '*/.*'` (option 2) still checks `testdata`, `vendor`
   and build-tag-excluded files, so it would fail repos that `go list` and the other gates
   ignore. Rejected: moving `GOMODCACHE` (option 3), because the shared cache under
   `.factory/cache` is intentional and the request keeps it in the workspace.

   The `|| exit 1` after the `go list` assignment and after `gofmt` makes a module-load or gofmt
   error fail the gate instead of looking like an empty clean list. An empty file list skips
   `gofmt` so `xargs` cannot run it with no arguments. The reported paths are absolute (from
   `.Dir`); failure output still contains the repo-relative suffix.

2. **Keep the task-mode scoped command unchanged.** `gofmt -l {files}` only sees files the task
   changed, so it never walks the cache or whole module. The scoped entry stays as is.

3. **No changes to `cacheEnv`, profile resolution, targets or snapshot format.** Only the
   `command` string of the Go profile format candidate changes. Existing approved changes keep
   the old command from their gate snapshot by design; the operator picks up the fix with
   `loomwright gates refresh <id>`.

4. **Tests.** Unit coverage in `packages/core/test/gates-resolve.test.ts` asserts the full-mode
   Go format command uses `go list` (not `gofmt -l .`) and that the task-mode command is still
   the scoped form. Real-Go coverage in `packages/cli/test/gates-run.test.ts` (guarded by
   `hasGo`) runs full-mode gates in a single-layout Go repo with an unformatted file planted
   under `.factory/cache/go/mod`, proving it passes, then checks an unformatted repository file
   fails with `needs gofmt:` and that malformed `go.mod` fails the gate. `installDeps` already
   asserts `.factory/cache/go/mod` exists.

5. **Release bookkeeping.** Add `.changeset/fix-go-format-gate-scope.md` as a patch for
   `@loomwright/cli`. No template, plugin bundle or lockfile change is needed.

## Contract changes

None configured. Internal surface: the default Go profile full-mode `format` command string in
`packages/core/src/profiles/index.ts`. No config key, event, API schema or run-state change.

## Risks

- **Only package files visible to `go list` are checked.** `GoFiles` and `TestGoFiles` exclude
  external test packages (`XTestGoFiles`), `cgo` files (`CgoFiles`) and files excluded by build
  constraints (`IgnoredGoFiles`). This follows the selected option and matches `./...` rules;
  those files will not be format-checked by the full-mode gate.
- **Module resolution is now required by the format gate.** `go list ./...` fails on a broken
  `go.mod`/`go.sum` or missing dependency metadata, so the format gate can fail before formatting
  is evaluated. The full suite installs dependencies before gates; `loomwright gate --full` on a
  broken checkout now fails format too.
- **Absolute paths in failure output.** `go list` reports absolute package directories, so
  `needs gofmt:` lists absolute paths rather than the previous relative ones.
- **Doctor executable scan.** `gateExecutables` sees `go` and `xargs` in the piped command, not
  `gofmt` as a top-level command; `gofmt` ships with the Go toolchain, and the parser fixture in
  `packages/cli/test/doctor.test.ts` is left unchanged.
- **Recorded E2E transcript** `docs/e2e/submodules.md` still shows the old full-mode format
  command. It is opt-in and not asserted by default tests; re-record it with
  `bun scripts/e2e-transcript.ts submodules` when E2E transcripts are next refreshed.
