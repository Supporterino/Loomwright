# 0056 — opt-in stress tests

## Context

`bun test --parallel` gives one worker per file, so the slowest file sets the wall clock of
`bun run test`. Three tests repeated work that other tests already cover and cost minutes: the
watch suite run three times in `watch-parallel.test.ts`, a second golden capture in
`events-golden.test.ts`, and seven scripted pipelines in the `bench ponytail` test of
`ponytail.test.ts`. The real-opencode E2E already shows the pattern for slow checks: it only runs
when `AI_FACTORY_E2E=1` is set.

## Decision

1. Gate the three tests with `test.skipIf(process.env.AI_FACTORY_STRESS !== "1")(…)`, modelled on
   `AI_FACTORY_E2E`. The gated tests are `repeated parallel runs stay green (${REPETITIONS}
   repetitions)`, `the goldens are committed and normalised: re-running the capture produces the
   same bytes` and `bench ponytail runs both variants and writes the comparison`. Rejected:
   `describe.skipIf`, because it changes the full test names and breaks name preservation.
2. Keep `REPETITIONS = 3` and the `beforeAll` golden capture, which still runs by default and feeds
   every other golden test. Rejected: lowering `REPETITIONS` (the request keeps 3).
3. Run them with `AI_FACTORY_STRESS=1 bun test <file>`, and list the command next to the E2E one in
   the `AGENTS.md` Commands table. Rejected: deleting the tests, because the coverage would be
   lost.

## Consequences

- The default run no longer catches watch-suite flakiness, non-determinism in the golden capture
  or a broken bench. Run the stress tests before releases and when touching `status --watch`, the
  event stream or the bench.
- Names of the gated tests are unchanged, so a stress run reports them under the same names.
- `test/architecture.test.ts` counts `skipIf(...)(` declarations, so gating does not lower a
  file's declared test count. A condition with nested parentheses is not counted.
- The variable is a second opt-in switch next to `AI_FACTORY_E2E`; neither runs in CI by default.
