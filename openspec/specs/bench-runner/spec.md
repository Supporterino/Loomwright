# bench-runner Specification

## Purpose

TBD - created by archiving change add-bench-eval-harness. Update Purpose after archive.

## Requirements

### Requirement: bench run executes golden tasks in throwaway workspaces

`loomwright bench run` SHALL run each selected golden task end to end in a new temp directory built from the task's bench fixture. It MUST NOT read or write any file of the invoking workspace except new result files under `docs/bench/`. It SHALL delete the temp directory after each run, including when the run fails or throws. When a timed-out run is still running after its abort, it SHALL delete that directory later, once the run has stopped.

#### Scenario: the user's workspace is untouched

- **WHEN** `bench run --task ts-paginate-fix --yes` runs with the scripted runtime from a workspace whose `git status --porcelain` is empty
- **THEN** after the command exits, `git status --porcelain` lists only new files under `docs/bench/`
- **AND** no `.factory/runs/` entry is created in the invoking workspace

#### Scenario: the temp workspace is removed after a failure

- **WHEN** the scripted runtime throws during the run of a task
- **THEN** the temp directory created for that run no longer exists after the command returns
- **AND** the result file records the run with an `error` message and `acceptPassed: false`

### Requirement: Task and suite selection

`bench run` SHALL accept `--suite <name>` (default `golden`) and `--task <id>` (a comma list), and run the suite's tasks filtered to the given ids. An unknown suite or task id SHALL be a usage error (exit 2) that names the known values. `--suite ponytail` SHALL be a usage error that points to `bench ponytail`.

#### Scenario: a single task is selected

- **WHEN** `bench run --task ts-paginate-fix --yes` runs
- **THEN** the result file contains exactly one task entry, `ts-paginate-fix`

#### Scenario: an unknown task is rejected

- **WHEN** `bench run --task nope --yes` runs
- **THEN** the exit code is 2, stderr lists the known task ids, and no temp workspace or result file is created

#### Scenario: the ponytail suite is redirected

- **WHEN** `bench run --suite ponytail` runs
- **THEN** the exit code is 2 and stderr mentions `loomwright bench ponytail`

### Requirement: Repeats

`bench run` SHALL accept `--repeat <n>` with an integer from 1 to 20 (default 1) and run every selected task n times, each in its own temp workspace. Any other value SHALL be a usage error (exit 2).

#### Scenario: a task runs n times

- **WHEN** `bench run --task ts-paginate-fix --repeat 3 --yes` runs with the scripted runtime
- **THEN** the task entry in the result file has three runs with `repeat` values 1, 2 and 3

#### Scenario: an out-of-range repeat is rejected

- **WHEN** `bench run --repeat 0` or `bench run --repeat 21` runs
- **THEN** the exit code is 2 and no run starts

### Requirement: Cost estimate and confirmation

Before any run, `bench run` SHALL print the planned run count, the estimated tokens per role and in total, and the estimated USD cost from the bench config prices. Pinned models without a price SHALL be named as unpriced. Without `--yes` it SHALL ask through `io.confirm`, or exit 4 when no confirmation is available.

#### Scenario: no confirmation available

- **WHEN** `bench run --task ts-paginate-fix` runs without `--yes` and without an interactive confirm
- **THEN** the exit code is 4, stdout contains the estimate, and no temp workspace is created

#### Scenario: the user declines

- **WHEN** `io.confirm` returns false
- **THEN** stdout ends with `cancelled`, the exit code is 0 and no result file is written

#### Scenario: an unpriced model is named

- **WHEN** the bench config pins `reviewer` to a model that has no entry under `prices`
- **THEN** the estimate line names that model as unpriced and shows the cost of the priced models only

### Requirement: Cost estimator formula

The estimator SHALL plan `baseTokens + expectedTasks × tokensPerTask` tokens per run, split across roles by `estimate.roleShare`, and price each role's tokens at its pinned model's input and output price per million tokens using `estimate.outputRatio`. The totals SHALL be the sum over tasks × repeats.

#### Scenario: a known estimate

- **WHEN** baseTokens is 100000, tokensPerTask is 50000, expectedTasks is 2, repeat is 2, roleShare is `{implementer: 1}`, outputRatio is 0.1, and the implementer price is 3 (input) and 15 (output)
- **THEN** the estimate is 400000 tokens and 1.68 USD (360000 × 3 + 40000 × 15, divided by 1e6)

### Requirement: Cost cap

`bench run` SHALL accept `--max-cost <usd>`. If the estimate exceeds the cap, or a pinned model is unpriced while a cap is set, it SHALL exit 4 before any run. It SHALL start no new run once the recorded cost reaches the cap. It SHALL then mark the result `complete: false` with `stoppedReason: "cost-cap"` and exit 1.

#### Scenario: the estimate is over the cap

- **WHEN** the estimate is 12 USD and `--max-cost 10 --yes` is given
- **THEN** the exit code is 4, stderr names both amounts, and no run starts

#### Scenario: spend reaches the cap

- **WHEN** a scripted run records a cost of 6 USD, `--max-cost 10` is given, and three runs are planned
- **THEN** the third run does not start once the recorded cost reaches 10 USD or more, the result file has `complete: false` and `stoppedReason: "cost-cap"`, and the exit code is 1

### Requirement: Bench config is separate from the factory config

The bench SHALL read `bench.config.jsonc` from the bench directory (`--dir`, default `packages/core/test/bench` in the Loomwright checkout). It SHALL validate the file with a versioned schema whose `models` field uses the same model-id rules as `factory.config.jsonc`. The user's `factory.config.jsonc` MUST NOT affect `bench run`.

#### Scenario: pinned models reach the throwaway workspace

- **WHEN** `bench run` runs a task while the invoking workspace's `factory.config.jsonc` pins `implementer` to `x/user-model`, and the bench config pins it to `x/bench-model`
- **THEN** the throwaway workspace's `factory.config.jsonc` has `models.implementer` set to `x/bench-model`

#### Scenario: an invalid model id is rejected

- **WHEN** the bench config has `models.implementer` set to a value that `factory.config.jsonc` would reject
- **THEN** `bench run` exits 3 and the message names the file and the `models.implementer` path

#### Scenario: no bench directory

- **WHEN** neither `--dir` nor the default bench directory exists (for example, a published install)
- **THEN** `bench run` and `bench list` exit 4 and the message says to pass `--dir` or run from a Loomwright checkout

### Requirement: Spec auto-approval with a recorded hash

After the run stops at `awaiting-approval`, the runner SHALL call `approve` on the change without `reword`. Before approving, it SHALL record `specHash`: a sha256 over the sorted relative paths and contents of `openspec/changes/<id>/`. A run that pauses or ends before approval SHALL be recorded without approval and with `specHash: null`.

#### Scenario: the spec is approved and hashed

- **WHEN** a scripted run reaches `awaiting-approval`
- **THEN** the runner invokes `approve <id>` once, never invokes `reword`, and records a 64-character hex `specHash`

#### Scenario: identical specs hash equally

- **WHEN** two runs produce byte-identical change folders
- **THEN** both runs record the same `specHash`

#### Scenario: a run paused before approval

- **WHEN** a scripted run pauses during design
- **THEN** `approve` is not invoked and the run records `specHash: null` and `phase: "paused"`

### Requirement: Task timeout

The runner SHALL enforce the task's `timeoutSeconds`. When it passes, the runner SHALL request an abort of the change, record `timedOut: true` and the phase reached, run the acceptance and forbidden-path checks, and continue with the next run. If the run is still running after the abort, or the process receives SIGINT or SIGTERM, the bench SHALL start no new run, write the result with `complete: false` and `stoppedReason: "interrupted"`, and exit 1.

#### Scenario: a run times out

- **WHEN** a task has `timeoutSeconds: 1` and the scripted runtime takes longer than that for one session, then stops when aborted
- **THEN** the run records `timedOut: true`, the command goes on to the next planned run, and it exits 0

#### Scenario: a timed-out run keeps running after the abort

- **WHEN** a task has `timeoutSeconds: 1`, two runs are planned, and the scripted runtime of the first run does not stop when aborted
- **THEN** the first run records `timedOut: true`, the second run does not start, the result file has `complete: false` and `stoppedReason: "interrupted"`, the exit code is 1, and the first run's temp directory no longer exists once that run has stopped

#### Scenario: the bench is interrupted by a signal

- **WHEN** the process receives SIGINT or SIGTERM while a run is in progress and more runs are planned
- **THEN** no further run starts, the result file has `complete: false` and `stoppedReason: "interrupted"`, and the exit code is 1

### Requirement: Toolchain preflight

A golden task MAY list required executables in `requires` (for example `go` or `helm`). Before printing the estimate, `bench run` SHALL check that every required executable is on `PATH`. If one is missing, it SHALL exit 4 and name the missing tool and the tasks that need it.

#### Scenario: helm is missing

- **WHEN** a selected task requires `helm` and `helm` is not on `PATH`
- **THEN** the exit code is 4, stderr names `helm` and the task id, and no estimate is printed

### Requirement: bench list

`loomwright bench list` SHALL print the suites with their task ids, each golden task's id, fixture, difficulty and repos, and the result files in `docs/bench/` with their suite, date and completeness. `--json` SHALL print the same data as one JSON document.

#### Scenario: listing suites, tasks and runs

- **WHEN** `bench list` runs with one result file `docs/bench/2026-12-11-golden.json` present
- **THEN** stdout contains the `golden` and `ponytail` suites, all 10 golden task ids, and `2026-12-11-golden`

### Requirement: bench ponytail runs on the generic runner

`bench ponytail` SHALL keep its flags (`--runs`, `--case`, `--levels`, `--yes`, `--json`), its cost prompt, its output files `docs/bench/ponytail-<date>.{md,json}`, its JSON keys (`date`, `complete`, `models`, `results`) and its markdown structure. It SHALL build, configure and drive each run through the generic runner.

#### Scenario: markdown structure is unchanged

- **WHEN** `benchMarkdown` renders a fixed `BenchResult[]`
- **THEN** the output is byte-identical to the output of the pre-change implementation for the same input

#### Scenario: the ponytail suite uses the runner

- **WHEN** `bench ponytail --runs 1 --case slugify --yes` runs with the scripted runtime
- **THEN** each variant's throwaway workspace is created by the generic runner's workspace builder, and `docs/bench/ponytail-<date>.md` contains `| Metric | With Ponytail | Without |`

### Requirement: Manual bench workflow

`.github/workflows/bench.yml` SHALL trigger only on `workflow_dispatch`. It SHALL require a `cost_cap` input and pass it to `bench run --max-cost`, run with `--yes`, and upload `docs/bench/` as an artifact without pushing. No other workflow SHALL reference it or run `bench`.

#### Scenario: the workflow is manual and capped

- **WHEN** `.github/workflows/bench.yml` is parsed as YAML
- **THEN** its `on` has only `workflow_dispatch`, `cost_cap` is a required input, a step runs `bench run` with `--max-cost` taken from `inputs.cost_cap` and with `--yes`, and no step runs `git push`

#### Scenario: default CI never runs the bench

- **WHEN** `.github/workflows/ci.yml` is read
- **THEN** it contains no `bench` command and does not call `bench.yml`
