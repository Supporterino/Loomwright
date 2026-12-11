# 0058 — Unit-tier task gate

## Context

When the factory develops this repository, every task attempt and every rebase runs the
`testAffected` gate. `factory.config.jsonc` maps it to a `test:affected` script, which
`package.json` did not have. Resolution therefore fell back to the TypeScript profile's
`bun test {testFiles}`: the changed tests, tests with the same stem as a changed source and
tests the graph links to the change. They ran serially, with no `--parallel`. The selection was
mostly integration suites, which run scripted pipelines over real git, worktrees and OpenSpec
and take 10–100 s each. In the event logs, `testAffected` averaged 60 s over 119 runs in
`fix-multi-repo-operator-quirks` (max 508 s) and 124 s over 34 runs in `speed-up-test-suite`
(max 715 s). Format, lint and types took under 1 s each.

About half the test files are in-process unit tests. On a 14-core machine, the 75 files under
2 s each run together in 2.1 s with `--parallel`. 42 of the 53 task commits in
`fix-multi-repo-operator-quirks` edited an integration suite, so a gate that also ran the
integration files a task touched would stay slow for most tasks.

## Decision

1. The per-task gate runs the **unit tier** only: `test:affected` is `bun scripts/test-unit.ts`.
   The factory already names `test:affected` in `gates.scripts`, so no config change is needed,
   and `packages/core/src/gates/definitions.ts` protects the script definition from agents.
   `test:fast` runs the same script for humans and replaces the stale ignore list.
2. The tier is measured, not declared: test files whose duration in `test/timings.json` is at
   most `UNIT_BUDGET_MS` (1500 ms). The file is Bun's own timings format, written by
   `bun run test:timings` (`--update-timings`). The runner passes it back with `--timings`, so
   Bun starts the slowest files first. Rejected: a directory or file-name convention, which
   means renaming most suites and the files that reference them. Rejected: a static
   heuristic (importing the git workspace fixtures), which misclassified 19 files.
3. The runner ignores its arguments. The factory passes the changed files, and the whole tier
   runs anyway: it costs about as much as a small affected selection and covers more.
4. Files without a recorded timing are left out until the next refresh, so a new integration
   suite cannot slow every later task down. They still run in the full suite.
5. `bun run test` and `bun run check` stay the full gate, unchanged, and run once per change in
   the `finish` step's full suite.

## Consequences

- A task can break an integration suite and still pass its gate. The failure shows up in the
  full suite and comes back as a fix task, later and with less context. Implementers can still
  run an integration file themselves with `bun test <file>`.
- The tier is only as fresh as `test/timings.json`. Refresh it on an idle machine after adding
  test files; a refresh under load records longer durations and drops borderline files, which
  errs on the fast side.
- `scripts/test-unit.ts` and `test/timings.json` decide what the per-task gate runs, but the
  factory does not protect them from agents. `AGENTS.md` lists them with the other unprotected
  gate files.
- The new gate applies to factory changes started after it lands on `main`: task worktrees
  branch from the change's base, which keeps the old `package.json`.
