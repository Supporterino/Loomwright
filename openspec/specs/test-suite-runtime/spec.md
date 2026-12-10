# test-suite-runtime Specification

## Purpose

TBD - created by archiving change speed-up-test-suite. Update Purpose after archive.

## Requirements

### Requirement: Long test files are split into themed files

`packages/cli/test/pipeline.test.ts` and `packages/cli/test/reword.test.ts` SHALL be replaced
by themed files named `pipeline-<theme>.test.ts` and `reword-<theme>.test.ts`. A new
basename MUST NOT repeat the basename of any other test file in the repository. Run alone with
`bun test <file>`, each new file SHALL take about 45 s or less on the reference machine.

#### Scenario: the old file names are gone and the new files are collected

- **WHEN** the change is applied
- **THEN** `packages/cli/test/pipeline.test.ts` and `packages/cli/test/reword.test.ts` do not exist
- **AND** at least two `packages/cli/test/pipeline-*.test.ts` files and at least two `packages/cli/test/reword-*.test.ts` files exist

#### Scenario: no basename collides

- **WHEN** the basenames of all `*.test.ts` files under `test/` and `packages/` are listed
- **THEN** the basename of each new `pipeline-*.test.ts` and `reword-*.test.ts` file appears once, so a new file is never named `pipeline-events.test.ts`
- **AND** basenames that already appeared twice before this change (such as `diff.test.ts`) are out of scope

#### Scenario: no split file is a new bottleneck

- **WHEN** each `pipeline-*.test.ts` and `reword-*.test.ts` file in `packages/cli/test/` runs alone with `bun test <file>` on the reference machine
- **THEN** each one finishes in about 45 s or less

### Requirement: Moved tests keep their names, bodies and hooks

Each test moved by a split SHALL keep its name, its body and the `beforeEach`/`afterEach`
hooks it ran under, inside a describe block of the same name. The only exception is the switch
to initialised fixtures in its setup (see "Plain init setups use the initialised fixtures").

#### Scenario: test names are preserved

- **WHEN** the full test names (describe path plus test name) of the default run are listed before and after the change
- **THEN** the two lists are equal, except for the tests gated by "Stress and meta tests are opt-in"

### Requirement: Shared test code lives in one non-test module per family

Constants, scripted task lists (for example `SUB_TASKS`) and helpers (for example
`configure()`) that the split files share SHALL live in exactly one module per family:
`packages/cli/test/pipeline-shared.ts` or `packages/cli/test/reword-shared.ts`. These
modules MUST NOT end in `.test.ts`, and their contents MUST NOT be duplicated in the test
files.

#### Scenario: shared modules exist and are not collected

- **WHEN** `bun test packages/cli/test` runs
- **THEN** `pipeline-shared.ts` and `reword-shared.ts` exist and are not reported as test files

#### Scenario: helpers are not duplicated

- **WHEN** the split files are searched for the definition of `configure` and `SUB_TASKS`
- **THEN** each one is defined only in its shared module and imported elsewhere

### Requirement: The architecture baseline follows the split

`BASELINE_TEST_CASES` in `test/architecture.test.ts` SHALL replace the `pipeline.test.ts`
and `reword.test.ts` rows with one row per new file. The counts of the new rows SHALL add up to
at least the old counts.

#### Scenario: the architecture baseline still holds

- **WHEN** `bun test test/architecture.test.ts` runs
- **THEN** `shared fixtures and setup stay at the root` passes
- **AND** `BASELINE_TEST_CASES` has no `pipeline.test.ts` or `reword.test.ts` key
- **AND** the rows for the new pipeline files add up to at least 28, and those for the new reword files to at least 11

### Requirement: factory-commands is split only when it is still slow

When `packages/core/test/factory-commands.test.ts` still takes more than ~40 s alone after
the other requirements are in place, it SHALL be split by theme under the same rules as the
pipeline and reword files. Otherwise it SHALL stay as it is.

#### Scenario: a slow factory-commands file is split

- **WHEN** `bun test packages/core/test/factory-commands.test.ts` takes more than ~40 s after the other tasks
- **THEN** it is replaced by `factory-commands-*.test.ts` files that each take about 45 s or less alone, with shared code in `factory-commands-shared.ts`

#### Scenario: a fast factory-commands file stays

- **WHEN** it takes ~40 s or less
- **THEN** the file is unchanged apart from fixture setup, and the task report gives its time

### Requirement: Stress and meta tests are opt-in

The gated tests SHALL be wrapped in `test.skipIf(process.env.AI_FACTORY_STRESS !== "1")`, the
same style as the existing `AI_FACTORY_E2E` gate. They SHALL be skipped by default, and SHALL run
and pass with `AI_FACTORY_STRESS=1`. The gated tests are the repetition test in
`watch-parallel.test.ts` (keeping `REPETITIONS = 3`) and the golden re-capture test in
`events-golden.test.ts`.

#### Scenario: stress tests are skipped by default

- **WHEN** `bun test packages/cli/test/watch-parallel.test.ts packages/cli/test/events-golden.test.ts` runs without `AI_FACTORY_STRESS`
- **THEN** the watch-parallel repetition test and `the goldens are committed and normalised: re-running the capture produces the same bytes` are reported as skipped

#### Scenario: the golden capture still feeds the other tests

- **WHEN** `events-golden.test.ts` runs without `AI_FACTORY_STRESS`
- **THEN** its `beforeAll` capture runs and every other test in the file runs and passes

#### Scenario: stress tests run when opted in

- **WHEN** `AI_FACTORY_STRESS=1 bun test <file>` runs for each file that contains a gated test
- **THEN** every gated test runs and passes

### Requirement: The ponytail bench is shrunk before it is gated

`bench ponytail runs both variants and writes the comparison` in
`packages/cli/test/ponytail.test.ts` SHALL first be made faster in a way that keeps every
assertion. It SHALL be gated behind `AI_FACTORY_STRESS=1`, like the other stress tests, only if
it still takes more than ~10 s alone after that.

#### Scenario: the ponytail bench keeps its assertions

- **WHEN** the bench test is shrunk or gated
- **THEN** every `expect` it had before still runs when the test runs
- **AND** the task report says whether it was shrunk, gated, or both, with its time alone

### Requirement: The opt-in gate is documented

ADR `docs/decisions/0056-opt-in-stress-tests.md`, or the next free number, SHALL record the
opt-in gate in Context / Decision / Consequences sections, with a row in
`docs/decisions/README.md`. The `AGENTS.md` Commands table SHALL document
`AI_FACTORY_STRESS=1` next to `AI_FACTORY_E2E=1`, outside the managed block.

#### Scenario: the ADR is indexed

- **WHEN** `bun test test/docs.test.ts` runs
- **THEN** it passes with the new ADR file and its README row in place

#### Scenario: the variable is documented outside the managed block

- **WHEN** `AGENTS.md` is read
- **THEN** its Commands table names `AI_FACTORY_STRESS=1` and the managed `ai-factory` block is unchanged

### Requirement: The declaration counter recognises conditional tests

`TEST_DECLARATION` in `test/architecture.test.ts` SHALL count `test.skipIf(<condition>)(` and
`it.skipIf(<condition>)(` as one declaration each, alongside the forms it already accepts, so
that gating a test does not lower a file's declared count.

#### Scenario: a skipIf test is counted

- **WHEN** a file contains `test("a", …)` and `test.skipIf(process.env.AI_FACTORY_STRESS !== "1")("b", …)`
- **THEN** `declaredTests` returns 2 for that file

#### Scenario: existing forms still count

- **WHEN** a file contains `test(`, `test.each([...])(` and `it.skip(` declarations
- **THEN** each one is still counted once

### Requirement: Initialised fixture variants are cached per shape

`test/fixtures/workspaces.ts` SHALL export initialised variants of `createSingleRepoFixture`
and `createSubmoduleFixture` that take the `init` argv. Each variant SHALL build its template
lazily, through the existing `template()` cache keyed by fixture kind plus argv. It does this
by running `cli(dir, ...argv)` once per process and asserting exit code 0. Each call SHALL
return a fresh copy.

#### Scenario: init runs once per shape

- **WHEN** two tests in one file ask for the same variant with `["init", "--no-graph"]`
- **THEN** `init` runs only once for that key in that process, and each test gets its own directory

#### Scenario: different argv gets a different template

- **WHEN** one test asks for the single-repo variant with `["init"]` and another with `["init", "--no-graph"]`
- **THEN** each gets a copy of a template built with its own argv

#### Scenario: the template is built lazily

- **WHEN** a test file sets an environment variable at module scope and its first test then asks for a variant
- **THEN** the template's `init` runs after that point, with the variable set

### Requirement: Initialised copies contain no template path

Each initialised copy SHALL have every absolute template path re-pointed to the copy. That
covers the paths `rewireTemplatePaths()` already handles and every other file that `init`
writes with the template directory or its realpath in it. A copy SHALL behave like a fresh
`init`.

#### Scenario: a copy contains no template path

- **WHEN** a regression test takes one copy of each initialised variant (single with `init`, single with `init --no-graph`, submodules with `init`)
- **THEN** no file in the copy, including `.git` metadata, `factory.config.jsonc`, `factory.lock.json`, `.opencode/`, `.factory/` and graph output, contains the template directory path or its realpath

#### Scenario: a copy behaves like a fresh init

- **WHEN** a test gets an initialised copy and runs `git status --porcelain` and `loomwright doctor` in it
- **THEN** the output matches what the same commands print right after `cli(root, ...argv)` on a fresh fixture

### Requirement: Plain init setups use the initialised fixtures

Every `beforeEach` that only creates a fixture and then runs `cli(fx.root, "init"[, …])` SHALL
use the matching initialised variant instead. "Only" means no file, config or environment change
between the two steps that affects `init` output. Suites whose subject is `init` or adopt or
install, and setups that change anything before `init`, SHALL keep the explicit call.

#### Scenario: a plain setup is switched

- **WHEN** a split pipeline file's `beforeEach` read `createSingleRepoFixture()` followed by `cli(fx.root, "init")`
- **THEN** it now calls the initialised single-repo variant with `["init"]` and its tests still pass

#### Scenario: init-subject suites keep the explicit init

- **WHEN** `packages/cli/test/init.test.ts` and the adopt and install suites are read after the change
- **THEN** their setups still call `cli(…, "init", …)` or the adopt or install command directly

### Requirement: The sandbox is off by default in tests

`test/setup.ts` SHALL contain `process.env.AI_FACTORY_SANDBOX ??= "off";` with a short
comment, and no other change. A `"wrapped"` value passed in by the factory SHALL be kept.
Tests that assert sandbox behaviour (`packages/cli/test/gates-run.test.ts`,
`packages/cli/test/doctor.test.ts`, `packages/core/test/sandbox.test.ts`,
`packages/core/test/policy-lists.test.ts`, `test/plugin.test.ts`) SHALL set the variable
explicitly where they rely on the sandbox being on, and restore it in `finally`.

#### Scenario: default suites run unsandboxed

- **WHEN** a test file that does not set `AI_FACTORY_SANDBOX` runs under the preload
- **THEN** `process.env.AI_FACTORY_SANDBOX` is `"off"` and no `sandbox-exec` subprocess is spawned for its gates

#### Scenario: the wrapped marker survives

- **WHEN** the suite starts with `AI_FACTORY_SANDBOX=wrapped`
- **THEN** the value stays `"wrapped"` after the preload

#### Scenario: the gates-run sandbox test still writes the profile on macOS

- **WHEN** `gates run without credentials, with pushes blocked, and (macOS) sandboxed` runs on darwin with the preload default `"off"`
- **THEN** it forces `"seatbelt"`, the Seatbelt profile is written and its assertions pass
- **AND** the variable is restored afterwards

#### Scenario: doctor reports the configured setting

- **WHEN** `doctor reports the configured setting, not the nesting state` runs with the preload default
- **THEN** it passes and asserts the same output as before the change

### Requirement: The suite meets the wall-clock target

With every other requirement in place, `bun run check` SHALL pass, and `bun run test` SHALL
finish in 100 s or less of wall clock on the reference machine (14 cores, macOS).

#### Scenario: the wall clock meets the target

- **WHEN** `bun run test` runs on the reference machine after the change
- **THEN** it passes in 100 s or less of wall clock

### Requirement: Production code and protected config are untouched

The change MUST NOT modify any file under `packages/*/src/` or `templates/`, nor
`package.json`, `bunfig.toml`, `biome.json` or `tsconfig.json`. It SHALL add an empty changeset.

#### Scenario: protected files are unchanged

- **WHEN** `git diff --name-only <base>...change/speed-up-test-suite` is listed
- **THEN** it contains no path under `packages/*/src/` or `templates/`, and none of `package.json`, `bunfig.toml`, `biome.json`, `tsconfig.json`

#### Scenario: an empty changeset is present

- **WHEN** `.changeset/` is listed on the change branch
- **THEN** it contains a new changeset with an empty frontmatter (no package bumps)

### Requirement: The final report gives timings and the test:fast follow-up

The final task report SHALL give the before and after wall clock of `bun run test`, the five
slowest test files (each timed alone), the test-name comparison, and the exact `test:fast`
edit a human must make in `package.json`.

#### Scenario: the report is complete

- **WHEN** task 1.14's report is read
- **THEN** it lists both wall-clock numbers, five file timings before and after, the name-comparison result, and the replacement globs for `**/pipeline.test.ts` and `**/reword.test.ts`
