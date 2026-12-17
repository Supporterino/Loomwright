# fix-go-format-gate-scope: done

A Go repo on the Go profile (empty gates.scripts) fails its full-mode format gate because gofmt -l . walks .factory/cache/go/mod, where GOMODCACHE places downloaded modules, reporting third-party files as unformatted although none of the repo's own files need it. Fix the Go profile's full-mode format gate to check only the repo's own Go files, deriving them from `go list ./...` (GoFiles and TestGoFiles, matching ./... rules that skip dot dirs, testdata and unused vendor), and add a test that plants an unformatted .go file under .factory/cache/go/mod to prove it is ignored. Scoped mode is unchanged; GOMODCACHE stays inside the workspace.

## Branches (local only; nothing was pushed)

- loomwright: `change/fix-go-format-gate-scope` at 650c6e19e371 (8 commits)
- AI repo: `change/fix-go-format-gate-scope` (archive commit 650c6e19e371)

## Tasks

- [x] 1.1 (loomwright, task): Replace the Go profile full-mode format command with a `go list ./...` package file scan piped to `gofmt -l`, keeping the scoped form unchanged
- [x] 1.2 (loomwright, task): Cover Go full-mode format gate resolution and the unchanged task-mode scoped command in unit tests
- [x] 1.3 (loomwright, task): Add the real-Go full-mode format test with an unformatted file planted under `.factory/cache/go/mod`, an unformatted repository file, `testdata`/dot directories, and a malformed `go.mod`
- [x] 1.4 (loomwright, task): Add a patch changeset for the Go format gate fix
- [x] fix-loomwright-1-1 (loomwright, review-fix): Fix review finding (packages/core/src/profiles/index.ts:231): xargs splits arguments on whitespace, so if the workspace path contains a space (for example `/Users/alice/My Projects/a
- [x] test-loomwright (loomwright, test): Ensure every scenario of loomwright has a test

## Spec

Archived as `openspec/changes/archive/2026-12-17-fix-go-format-gate-scope`.

## Review findings

- review:loomwright: [nice] openspec/changes/fix-go-format-gate-scope/design.md:25 The shipped command in packages/core/src/profiles/index.ts:231 emits newline-separated paths and loops with `while IFS= read -r f` + `gofmt -l "$f"`. The `xargs` form in the design would break paths containing spaces, which the new test at packages/cli/test/gates-run.test.ts:580 explicitly covers, and the doctor-scan risk names `xargs` instead of `gofmt`.

## Risks and things not checked

- intake: Did not read source; the request text was treated as data describing the bug only.
- intake: Assumed only the Go profile's full-mode format gate command and its test change; the cacheEnv/GOMODCACHE location and scoped-mode format gate are left as they are.
- design: Go list GoFiles/TestGoFiles excludes XTestGoFiles (external test packages), CgoFiles and build-tag-ignored files, following the selected option and ./... rules.
- design: The format gate now requires module metadata resolution via go list, so a malformed go.mod/go.sum or unavailable dependency metadata fails the gate.
- design: Failure output lists absolute paths from go list .Dir instead of relative gofmt -l . paths.
- design: Existing approved change snapshots keep the old command until loomwright gates refresh <id>; docs/e2e/submodules.md still shows the old command until re-recorded.
- context-packs: Did not run any tests or verify the command string under a real Go toolchain; packs are documentation only.
- context-packs: Task 1.3 pack suggests single-layout fixture usage but leaves the exact fixture/test structure to the implementer since createSingleRepoFixture is TS-oriented and CLI gate branch setup for single layout may need care.
- 1.4: Ran `bun run format:check` and `bun run changeset status` (which confirmed @loomwright/cli patch); did not run lint, typecheck or tests since only a markdown changeset was added.
- 1.4: The suggested `bun run changeset --status` flag is invalid in changesets v3; `bun run changeset status` works.
- 1.1: Did not add a changeset because the task's edit scope allows only profiles/index.ts and test files; CI may require a changeset for changes under packages/
- 1.1: Did not run the full bun run test suite (only format:check, lint, typecheck and gates-resolve.test.ts)
- 1.2: Did not run the full bun run test suite or bun run test:affected (unit tier); only the touched test file plus format/lint/typecheck gates were run.
- 1.3: Did not run the full repository test suite (`bun run test`) or `bun run test:affected`; the targeted suite plus typecheck, lint and format checks passed with Go installed.
- 1.3: Tests are skipped when `go`/`gofmt` are unavailable, matching the existing real-Go tests.
- review:loomwright: Shell access was denied, so I could not run git diff or the test suites; I reviewed the checked-out working tree assuming it matches change/fix-go-format-gate-scope head.
- fix-loomwright-1-1: Did not run the full `bun run test` suite; ran the affected unit and Go integration suites instead.
- fix-loomwright-1-1: The new integration test is skipped when `go` is not installed on PATH.
- fix-loomwright-1-1: The gate now invokes gofmt once per file rather than via a single xargs batch, trading a small overhead for whitespace-safe path handling.
- test-loomwright: The real-Go integration tests use test.skipIf(!hasGo); they ran here with go1.27.4 installed but will skip on machines without the Go toolchain.
- test-loomwright: No implementation files were changed; implementation coverage was validated against existing branch code and passed.

## Usage

Total: 7.04M tokens (6.35M cache read, 43.3k out) · cost n/a over 12 sessions.

| Agent | Tokens | Share | Cost |
|---|---|---|---|
| implementer-loomwright | 3.74M | 53% | cost n/a |
| reviewer | 1.29M | 18% | cost n/a |
| architect | 1.23M | 18% | cost n/a |
| explorer | 453.4k | 6% | cost n/a |
| tester | 292.7k | 4% | cost n/a |
| orchestrator | 25.7k | 0% | cost n/a |

| Task or step | Tokens | Share | Cost |
|---|---|---|---|
| 1.3 | 1.83M | 26% | cost n/a |
| fix-loomwright-1-1 | 1.46M | 21% | cost n/a |
| review:loomwright | 1.29M | 18% | cost n/a |
| design | 902.4k | 13% | cost n/a |
| explore:loomwright | 453.4k | 6% | cost n/a |
| context-packs | 331.2k | 5% | cost n/a |
| test-loomwright | 292.7k | 4% | cost n/a |
| 1.1 | 180.9k | 3% | cost n/a |
| 1.2 | 158.6k | 2% | cost n/a |
| 1.4 | 110.6k | 2% | cost n/a |
| intake | 25.7k | 0% | cost n/a |

Top consumers: 1.3 (1.83M), fix-loomwright-1-1 (1.46M), review:loomwright (1.29M), design (902.4k), explore:loomwright (453.4k).
Retry overhead: 0 tokens (0%).
Wasted re-reads of unchanged files: 22.
