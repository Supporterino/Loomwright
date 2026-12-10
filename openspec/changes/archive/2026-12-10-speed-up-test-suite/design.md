# Design: speed-up-test-suite

## Context

`bun test --parallel` gives each file one worker. Today two files, `pipeline.test.ts`
(162 s) and `reword.test.ts` (153 s), keep the suite at ~194 s, while the CPU floor is about
64 s (894 s CPU / 14 cores). Every pipeline test is a serial chain of about 1,000 subprocesses.
`init` in `beforeEach` costs 0.8–0.95 s per test. `sandbox-exec` adds about 1 s per pipeline
test. Production-code process reduction (git caching and similar) is out of scope and comes in
a later change.

## Decisions

1. **Split by theme into `pipeline-*.test.ts` / `reword-*.test.ts`, shared code in
   `*-shared.ts`.** Bun spreads work across files, not tests, so splitting is the only lever on
   the critical path that needs no change to `bun test` flags. The implementer balances groups
   by measured runtime (≤ 40 s each). The new basenames must not collide with any existing
   test file (for example `packages/core/test/pipeline-events.test.ts`), because
   `test/architecture.test.ts` keys declared counts by basename. Rejected: `test.concurrent` inside a file. It shares
   `process.env`/cwd state between tests and would change test bodies. Rejected: raising the
   worker count, because flags are out of scope.
2. **Update `BASELINE_TEST_CASES` in `test/architecture.test.ts`.** The table is keyed by
   basename and fails on any missing name. Each split task replaces its own row with one row per
   new file, and the counts must add up to at least the original. That file is outside the
   listed scope, but the request names it as a reference to update, and the gate fails without
   this edit.
3. **Teach `TEST_DECLARATION` the `skipIf(...)(` form.** Today's regex does not match
   `test.skipIf(cond)(`, so gating the ponytail bench (counted, 14) would trip the shortfall
   check, and gated tests in other files would quietly lower the total. The new alternative is
   `\.(?:skipIf|if)\([^)]*\)`. A condition with nested parentheses is not supported, and the
   gated tests use `process.env.AI_FACTORY_STRESS !== "1"`. Rejected: wrapping gated tests in
   `describe.skipIf`. It changes their full names, which breaks the name-preservation check.
4. **Opt-in variable `AI_FACTORY_STRESS=1`**, modelled on `AI_FACTORY_E2E`. In
   events-golden only the re-capture test is gated. The `beforeAll` capture feeds every other
   test and stays. Ponytail: the bench already scripts a single task, and its two cases
   (`slugify`, `paginate-fix`) and the `--levels` run come from production bench code that the
   assertions check. Shrinking may therefore save little (for example a smaller fixture or
   dropping repeated setup). The implementer tries it, measures, and gates if the test still
   takes > ~10 s.
5. **Initialised fixture templates.** New exports in `test/fixtures/workspaces.ts` (suggested
   names `createInitialisedSingleRepoFixture(argv)` and
   `createInitialisedSubmoduleFixture(argv)`) reuse `template()` with key
   `<kind>:init:<argv.join(" ")>`. The template is built lazily on first call, so per-file
   environment set before then still applies. After `cpSync`, the copy is re-pointed by
   `rewireTemplatePaths()`, extended to rewrite the template path and its `realpath` in any
   text file under the copy (the set of affected files is found by grep and pinned by the
   regression test). Binary files are skipped. A binary file that contains the path fails the
   regression test, and then that output is regenerated in the copy instead. Rejected: running
   `init` in a `beforeAll` per file. It shares one directory across tests that mutate it.
6. **`AI_FACTORY_SANDBOX ??= "off"` in `test/setup.ts`.** `sandboxEnabled()` already treats
   `"off"`/`"wrapped"` as disabled. `??=` keeps the factory's `"wrapped"` marker. The sandbox
   suites already save, force and restore the variable. The implementer checks each one and
   adds explicit set/restore where a test relied on the old default.
7. **Historical references stay.** ADR 0042 and its pin in `test/docs.test.ts` (L366) quote
   `test/pipeline.test.ts` as history. ADRs are records, so that text is not rewritten. Only
   live references (docs, scripts, other tests) to the old paths are updated.
8. **`factory-commands.test.ts` is split conditionally**, in a late task that first measures
   the file alone after the other changes. It has no row in `BASELINE_TEST_CASES`, so splitting
   it needs no table edit.

## Contract changes

None. No API, event schema, config schema or Helm value changes.

## Human follow-up: `test:fast`

`package.json` `test:fast` ignores `**/pipeline.test.ts` and `**/reword.test.ts`, which will
match nothing after the split. A human should replace those two globs with
`**/cli/test/pipeline-*.test.ts` and `**/cli/test/reword-*.test.ts`. The `cli/test/` prefix
matters: a bare `**/pipeline-*.test.ts` would also drop the unrelated
`packages/core/test/pipeline-events.test.ts` from `test:fast`. The final report names the
actual new files, so the human can list them explicitly instead. `**/workspace-install.test.ts`
is already stale. The final task states this in its report. The factory does not edit `package.json`.

## Risks

- `test/setup.ts` and `test/architecture.test.ts` are gate files the factory does not protect.
  Reviewers must check that `setup.ts` gains only the one line plus its comment, and that the
  architecture edits only rename rows and extend the regex.
- A missed absolute path in an initialised copy could let a test write into the shared
  template. The regression test scans every file, and the template directory could also be made
  read-only after it is built (optional, implementer's call).
- The timing targets depend on the reference machine. The 194 s baseline is the requester's
  figure. The implementer measures before and after on the same machine.
- Name preservation is checked by comparing the `bun test` name listings before and after, as
  part of the final task. No automated test is added for it.
