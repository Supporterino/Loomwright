# bench-results Specification

## Purpose

TBD - created by archiving change add-bench-eval-harness. Update Purpose after archive.

## Requirements

### Requirement: Per-run outcome metrics

Each run record SHALL have: `repeat`, `changeId`, `phase`, `expected`, `finalPass` (phase equals `expected`), `timedOut`, `error`, `acceptPassed`, `acceptOutput`, `forbiddenTouched`, `specHash`, `rewords` (reword entries in the usage ledger), `specQuality` (`acceptPassed` and `rewords` is 0) and `wallTimeSeconds`.

#### Scenario: a clean scripted run

- **WHEN** a scripted run reaches `done`, the acceptance check passes, and there is no reword
- **THEN** the record has `finalPass: true`, `acceptPassed: true`, `rewords: 0`, `specQuality: true` and `wallTimeSeconds` greater than 0

#### Scenario: a reword spoils spec quality

- **WHEN** the usage ledger of a run contains an entry of kind or step `reword` and the acceptance check passes
- **THEN** the record has `rewords: 1` and `specQuality: false`

#### Scenario: an expected pause is a final pass

- **WHEN** a task with `expect: "paused"` ends in phase `paused`
- **THEN** the record has `finalPass: true`

### Requirement: Per-run gate and effort metrics

Each run record SHALL have: `firstAttemptPass` (`overall` and `byGate`, the share of spec tasks whose first `gate.report` passed, overall and per gate name), `retries` (sum of task failures), `fixRounds` (max(0, reviewRound − 1) + suiteRounds + contractRounds), and `findings` (`must`/`should`/`nice` counts from review handoffs).

#### Scenario: first-attempt pass by gate

- **WHEN** a run has two spec tasks, task 1.1's first gate report passes every gate, and task 1.2's first gate report fails `test` and passes `lint`
- **THEN** `firstAttemptPass.overall` is 0.5, `byGate.test` is 0.5 and `byGate.lint` is 1

#### Scenario: fix rounds and findings

- **WHEN** the run state has `reviewRound: 2`, `suiteRounds: 1` and `contractRounds: 0`, and the review handoffs hold one `must` and two `nice` findings
- **THEN** `fixRounds` is 2 and `findings` is `{ must: 1, should: 0, nice: 2 }`

### Requirement: Per-run size and cost metrics

Each run record SHALL have: `diff` (`files`, `linesAdded`, `linesDeleted`, summed over each repo's base..`change/<id>` and excluding `openspec/`), `tokens` (`total` and `byRole`, with agent names mapped to roles such as `implementer-app` → `implementer`), `costUsd` and `costSource`.

#### Scenario: diff excludes the spec

- **WHEN** a change adds 10 lines to `src/a.ts` and 40 lines under `openspec/`
- **THEN** `diff` is `{ files: 1, linesAdded: 10, linesDeleted: 0 }`

#### Scenario: tokens by role

- **WHEN** the usage ledger has 100 tokens for `implementer-app`, 50 for `implementer-backend` and 30 for `architect`
- **THEN** `tokens.byRole` is `{ implementer: 150, architect: 30 }` and `tokens.total` is 180

### Requirement: Cost source

`costUsd` SHALL be the sum of the ledger's reported cost when that sum is greater than 0 (`costSource: "reported"`). Otherwise it SHALL be computed from the bench config prices per model (`"priced"`). If any used model has no price, the priced part is summed and `costSource` is `"unpriced"`.

#### Scenario: reported cost wins

- **WHEN** the ledger reports a cost of 0.42 for a run
- **THEN** `costUsd` is 0.42 and `costSource` is `"reported"`

#### Scenario: priced fallback

- **WHEN** the ledger reports a cost of 0, there are 1,000,000 input tokens and 100,000 output tokens on a model priced at 3 and 15
- **THEN** `costUsd` is 4.5 and `costSource` is `"priced"`

### Requirement: Result file

`bench run` SHALL write `docs/bench/<utc-date>-<suite>.json`, adding `-2`, `-3`… instead of overwriting. It SHALL rewrite the file after each run with `complete: false`, and with `complete: true` at the end. The document SHALL validate against a zod schema with `schemaVersion: 1`, `suite`, `taskFilter`, `startedAt`, `finishedAt`, `complete`, `environment`, `tasks`, `aggregate` and, when the bench stopped early, `stoppedReason` (`cost-cap` or `interrupted`).

#### Scenario: the schema round-trips

- **WHEN** a result produced by a scripted run is serialised and parsed with the result schema
- **THEN** parsing succeeds and yields an equal object

#### Scenario: a stopped result carries its reason

- **WHEN** a result with `complete: false` and `stoppedReason: "interrupted"` is parsed, and another with `stoppedReason: "cost-cap"`
- **THEN** both parse, and a `stoppedReason` of any other value fails parsing with a message that names the `stoppedReason` path

#### Scenario: same-day runs do not overwrite

- **WHEN** `docs/bench/2026-12-11-golden.json` exists and another golden run starts on 2026-12-11 UTC
- **THEN** the new run writes `docs/bench/2026-12-11-golden-2.json` and `.md`

#### Scenario: an unsupported schema version

- **WHEN** a file with `schemaVersion: 2` is read
- **THEN** reading fails with a message that names the file and the supported version 1

### Requirement: Recorded environment

`environment` SHALL record the Loomwright version, the git sha of the Loomwright checkout (or `unknown`), whether that checkout was dirty, the `opencode`, `openspec` and `graphify` versions (or `unavailable` when a binary is missing), the pinned models, the repeat count, the bench config hash and the platform.

#### Scenario: a missing binary does not fail the run

- **WHEN** `graphify` is not on `PATH`
- **THEN** `environment.graphify` is `"unavailable"` and the run proceeds

#### Scenario: the version comes from the CLI

- **WHEN** a result is written
- **THEN** `environment.loomwright.version` equals the `VERSION` exported by `packages/core/src/version.ts`

### Requirement: Aggregates

For each task, the summary SHALL hold the median over repeats of the numeric metrics, except `forbiddenTouches`, which SHALL be the maximum over repeats of the `forbiddenTouched` count. Boolean metrics become the share of repeats that pass. `aggregate` SHALL average those rates over tasks and sum the task values of tokens, cost, wall time and forbidden touches.

#### Scenario: medians and rates

- **WHEN** a task has three repeats with tokens 100, 300 and 200 and `acceptPassed` true, false and true
- **THEN** the task summary has `tokens` 200 and `acceptPassRate` 0.667, rounded to 3 decimals

#### Scenario: forbidden touches use the maximum

- **WHEN** a task has three repeats whose `forbiddenTouched` lists hold 0, 1 and 0 paths
- **THEN** the task summary has `forbiddenTouches` 1, not the median 0

### Requirement: Markdown summary

Next to each result JSON, the bench SHALL write a markdown file with the same stem. It SHALL contain the suite, date, environment, one table row per task (final pass, accept pass, spec quality, first-attempt pass, tokens, cost, wall time, forbidden touches), an aggregate row, and the runs that did not reach their expected phase.

#### Scenario: a summary row per task

- **WHEN** a result with tasks `ts-paginate-fix` and `go-health-method` is rendered
- **THEN** the markdown contains a table header that names those columns, one row starting with `| ts-paginate-fix |`, one row starting with `| go-health-method |`, and one row starting with `| aggregate |`

### Requirement: bench compare

`loomwright bench compare <runA> <runB>` SHALL accept result file paths or stems in `docs/bench/`. It SHALL print a table per task and an aggregate table with A, B and delta for each metric, and list tasks present in only one run. `--json` SHALL print the same data.

#### Scenario: deltas are printed

- **WHEN** A has `ts-paginate-fix` tokens 200 and B has 300
- **THEN** the `ts-paginate-fix` row for `tokens` shows `200`, `300` and `+100 (+50%)`

#### Scenario: a task in one run only

- **WHEN** B contains `go-health-method` and A does not
- **THEN** the output lists `go-health-method` under tasks only in B and computes no delta for it

#### Scenario: an unknown run

- **WHEN** `<runA>` matches no file
- **THEN** the exit code is 2 and stderr names the argument

### Requirement: Regression thresholds

The bench config SHALL define `thresholds` per metric: absolute drops for rates and relative increases for tokens, cost and wall time. Any increase in forbidden touches is a regression. `bench compare` SHALL mark each regressing row `REGRESSION` and exit 1 if any exist, otherwise 0. Different pinned models or repeat counts SHALL print a warning.

#### Scenario: an accept-rate drop past the threshold

- **WHEN** the `acceptPassRate` threshold is 0.1 and the aggregate rate drops from 0.9 to 0.7
- **THEN** that row is marked `REGRESSION` and the exit code is 1

#### Scenario: a change within the threshold

- **WHEN** the `tokens` threshold is 0.25 and aggregate tokens rise by 20%
- **THEN** no row is marked and the exit code is 0

#### Scenario: models differ

- **WHEN** A and B have different pinned `models.implementer`
- **THEN** stdout contains a warning that names both model ids, and the comparison still runs
