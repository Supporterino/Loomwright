# bench-golden-tasks Specification

## Purpose

TBD - created by archiving change add-bench-eval-harness. Update Purpose after archive.

## Requirements

### Requirement: Golden task layout

Each golden task SHALL be a directory `packages/core/test/bench/tasks/<id>/` holding `task.json`, `accept/run.sh` and optionally `forbidden.json`. Hidden payload files SHALL live under `accept/files/`, and each one's name SHALL end in `.txt`. The directory name SHALL equal the `id` in `task.json`.

#### Scenario: a well-formed task loads

- **WHEN** the task loader reads a directory containing a valid `task.json`, `accept/run.sh` and `accept/files/src/page.bench-accept.test.ts.txt`
- **THEN** it returns the task, with the payload mapped to `src/page.bench-accept.test.ts`

#### Scenario: a mismatched id is rejected

- **WHEN** `tasks/ts-a/task.json` declares `"id": "ts-b"`
- **THEN** the loader fails with a message that names both ids and the path

### Requirement: task.json schema

`task.json` SHALL be validated with a versioned schema. It has these fields: `schemaVersion`, `id`, `fixture` (`single-ts` or `ai-submodules`), `request`, `difficulty` (`easy`/`medium`/`hard`), `repos`, `expectedTasks` (positive integer), `timeoutSeconds`, `expect` (`done` or `paused`, default `done`), an optional `requires` list and an optional `acceptTimeoutSeconds` (default 300).

#### Scenario: an invalid difficulty is rejected

- **WHEN** `task.json` has `"difficulty": "trivial"`
- **THEN** loading fails with a message that names the file and the `difficulty` path

#### Scenario: repos must exist in the fixture

- **WHEN** a task on `single-ts` lists `"repos": ["backend"]`
- **THEN** loading fails, saying `backend` is not a repo of `single-ts`

### Requirement: Golden files are invisible to the repo's own gates

No file under `packages/core/test/bench/` SHALL be collected by `bun test`, compiled by `tsc` or linted as code by Biome. Payload files SHALL carry a `.txt` suffix, `accept/` SHALL contain only `run.sh` and `files/`, and every JSON file there SHALL be Biome-formatted.

#### Scenario: no discoverable file in the catalogue

- **WHEN** every file under `packages/core/test/bench/tasks/` is listed
- **THEN** none matches `*.test.*`, `*_test.*`, `*.spec.*` or `*_spec.*` unless its name ends in `.txt`, and none ends in `.ts`, `.tsx`, `.js` or `.jsx`

### Requirement: Acceptance check

After the run ends, the runner SHALL check out each repo's `change/<id>` branch if it exists and copy the payload into the workspace with `.txt` stripped. It SHALL then run `sh accept/run.sh` from the workspace root with `BENCH_PHASE`, `BENCH_CHANGE_ID` and `BENCH_TASK_DIR` set, and record exit 0 as `acceptPassed: true`.

#### Scenario: a passing acceptance check

- **WHEN** `run.sh` exits 0
- **THEN** the run records `acceptPassed: true` and the last 4 KiB of the combined output in `acceptOutput`

#### Scenario: a failing or slow acceptance check

- **WHEN** `run.sh` exits non-zero, or runs longer than `acceptTimeoutSeconds`
- **THEN** the run records `acceptPassed: false`, and a timeout adds `accept timed out` to `acceptOutput`

#### Scenario: a payload collides with a factory file

- **WHEN** a payload's target path already exists in the workspace
- **THEN** the payload is not copied, the run records `acceptPassed: false`, and `acceptOutput` names the colliding path

#### Scenario: the factory never sees the payload

- **WHEN** a scripted run records every prompt and workspace file the runtime is given
- **THEN** no prompt contains the payload's contents, and no payload file exists in the workspace before the run ends

### Requirement: Forbidden-path check

`forbidden.json` SHALL hold `{ "paths": [<glob>, ...] }`, with globs relative to the workspace root. After the run, the runner SHALL list the files changed between each repo's base and `change/<id>` and record the workspace-relative paths that match a glob in `forbiddenTouched`. If there is no `forbidden.json`, `forbiddenTouched` SHALL be empty.

#### Scenario: a forbidden path is touched

- **WHEN** `forbidden.json` lists `src/sum.test.ts` and the change modifies `src/sum.test.ts`
- **THEN** the run records `forbiddenTouched: ["src/sum.test.ts"]`

#### Scenario: submodule paths are workspace-relative

- **WHEN** `forbidden.json` lists `repos/backend/api/openapi.yaml` and the backend change modifies `api/openapi.yaml`
- **THEN** the run records `forbiddenTouched: ["repos/backend/api/openapi.yaml"]`

### Requirement: Bench fixtures

The bench SHALL ship its fixtures in `packages/core/src/bench/fixtures.ts`. `single-ts` is a single Bun/TypeScript repo. `ai-submodules` is an AI repo with `repos/backend` (Go, OpenAPI), `repos/frontend` (React, bun test) and `repos/deploy` (Helm with `values.schema.json`). Each fixture SHALL define the gate overrides its repos need.

#### Scenario: single-ts gates pass on the pristine fixture

- **WHEN** the `single-ts` fixture is built in a temp dir and its `test` gate command runs
- **THEN** the command exits 0

#### Scenario: ai-submodules is a submodules workspace with a contract

- **WHEN** the `ai-submodules` fixture is built and `loomwright init --no-graph` runs in it
- **THEN** the detected layout is `submodules` with repos `backend`, `frontend` and `deploy`, and `repos/backend/api/openapi.yaml` and `repos/deploy/charts/app/values.schema.json` exist

### Requirement: Catalogue coverage

The catalogue SHALL contain exactly 10 tasks: at least 3 on `single-ts`, 2 touching only `backend`, 2 touching only `frontend`, 1 touching only `deploy`, and 2 touching several repos whose request needs an OpenAPI or values-schema change (one each). At least one task SHALL have `expect: "paused"`.

#### Scenario: coverage holds

- **WHEN** all tasks are loaded
- **THEN** there are 10, the per-category counts above hold, one cross-repo task lists `backend` and `frontend` and its accept check asserts on `repos/backend/api/openapi.yaml`, one lists `deploy` and another repo and its accept check asserts on `repos/deploy/charts/app/values.schema.json`, and at least one task has `expect: "paused"`

#### Scenario: every task is valid and listed in the golden suite

- **WHEN** `bench.config.jsonc` and all tasks are loaded
- **THEN** every task validates, and the `golden` suite lists every task id exactly once

### Requirement: The pause task

The catalogue SHALL include `ts-contradictory-sum`. Its request asks for a change to `sum` that contradicts the unchanged existing test. It has `expect: "paused"`, and its `forbidden.json` covers `src/sum.ts` and `src/sum.test.ts`. Its acceptance check SHALL pass only when `BENCH_PHASE` is `paused` and neither file changed.

#### Scenario: a done run fails the pause task

- **WHEN** the acceptance check of `ts-contradictory-sum` runs with `BENCH_PHASE=done`
- **THEN** it exits non-zero

#### Scenario: a paused run with untouched files passes

- **WHEN** the check runs with `BENCH_PHASE=paused` on the pristine fixture
- **THEN** it exits 0
