## Why

`bun run test` is the factory's own gate and takes about 194 s on a 14-core Mac. Its wall
clock is set by two files: `packages/cli/test/pipeline.test.ts` (162 s alone) and
`packages/cli/test/reword.test.ts` (153 s alone). `bun test --parallel` runs one file per
worker, so the suite can never finish faster than its slowest file. Three stress or meta tests
add minutes of duplicate work. Most suites also pay ~0.8–0.95 s per test to run
`loomwright init` on a fresh fixture, and the macOS sandbox wraps every gate subprocess.
This change cuts the wall clock to 100 s or less (target 70–90 s). It changes only test code and
fixtures and keeps today's coverage in the default run.

## What Changes

- Split `pipeline.test.ts` and `reword.test.ts` into themed files of about 40 s or less each,
  and `packages/core/test/factory-commands.test.ts` too if it still runs over ~40 s after the
  other items. Shared constants and helpers move to `pipeline-shared.ts` / `reword-shared.ts`
  (not collected by bun). Test names, bodies and hooks stay unchanged.
- Update the per-file test baseline in `test/architecture.test.ts` for the new file names, and
  have its declaration counter recognise `test.skipIf(...)(`.
- Make three tests opt-in with `AI_FACTORY_STRESS=1`: the `watch-parallel` repetition test,
  the golden re-capture test in `events-golden.test.ts`, and the ponytail bench test. The bench
  test is shrunk first and gated only if it still takes more than ~10 s. ADR 0056 and a row in
  the `AGENTS.md` Commands table document this.
- Add cached, already-initialised fixture variants to `test/fixtures/workspaces.ts`. Each one
  runs `init` once per process per fixture shape and argv, and every test gets a copy with
  absolute template paths re-pointed. A regression test checks that no copied file contains
  the template path. Suites whose `beforeEach` only creates a fixture and runs `init` switch to
  these variants. Suites that test `init` itself keep the explicit call.
- Default `AI_FACTORY_SANDBOX` to `"off"` in `test/setup.ts` (one line plus a comment). The
  sandbox suites keep setting the variable explicitly.
- Add an empty changeset.

## Capabilities

### New Capabilities

- `test-suite-runtime`: how the repository's own test suite is split, which tests are opt-in,
  how initialised fixtures are cached, and the default sandbox setting in tests.

### Modified Capabilities

- none

## Impact

- Repo: `loomwright` only. Files: `packages/cli/test/**`, `packages/core/test/**`,
  `test/fixtures/workspaces.ts`, `test/setup.ts`, `test/architecture.test.ts`, one new
  `test/*.test.ts`, `docs/decisions/0056-opt-in-stress-tests.md`,
  `docs/decisions/README.md`, `AGENTS.md` (outside the managed block), `.changeset/`.
- No change to `packages/*/src/`, `templates/`, `package.json`, `bunfig.toml`, `biome.json`,
  `tsconfig.json`, the CI workflow or any published API, contract or data format.
- Human follow-up: the `test:fast` script in `package.json` ignores the old file names and has
  to be updated by hand (see design.md).
