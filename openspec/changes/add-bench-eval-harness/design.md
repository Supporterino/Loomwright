# Design: add-bench-eval-harness

## Context

`packages/core/src/bench/ponytail.ts` already contains most of a runner. `oneRun` builds a temp git repo, runs `init`, edits `factory.config.jsonc` with `setJsonc`, then runs `run` and `approve` through an injected `cli` callback. `collect` reads git numstat, the run state, handoffs and the usage ledger. `packages/cli/src/commands/bench.ts` handles the cost prompt and saves results after every run. The CLI's `cli` callback is injected to avoid an import cycle, and the new code keeps that pattern.

The test fixtures (`test/fixtures/workspaces.ts`) live outside `packages/core/src`, so runtime code cannot import them. The AI fixture already holds an OpenAPI document (`backend/api/openapi.yaml`, consumed by `frontend`'s `gen:api`) and a Helm `values.schema.json`, so both contract-change tasks can be written against it. It lacks runnable gates, though: there is no Go test, no frontend test runner, and no Helm lint.

Run state carries what the metrics need: `tasks[].failures`, `reviewRound`, `suiteRounds`, `contractRounds`, `handoffs` and `branches`. The event log has a `gate.report` with per-gate status per step. The usage ledger has `byAgent`, `byModel`, `cost` and entries of kind `reword`.

## Decisions

1. **Generic runner in core; ponytail is a client of it.** New modules in `packages/core/src/bench/`:
   - `config.ts`: bench config schema and loader.
   - `tasks.ts`: golden task schema, loader and suites.
   - `fixtures.ts`: the bench fixtures.
   - `runner.ts`: workspace building, configuration, driving, approval, timeout, accept and forbidden checks.
   - `metrics.ts`: collection from a finished workspace.
   - `cost.ts`: the estimate and the actual cost.
   - `result.ts`: schema, naming, IO and markdown.
   - `compare.ts`: deltas and thresholds.
   - `environment.ts`: recorded versions.

   `ponytail.ts` keeps its exports (`BENCH_CASES`, `benchVariants`, `runBench`, `summarizeVariant`, `stat`, `benchMarkdown`, the constants) and output, and calls `runner.ts` to build and drive each workspace. A "variant" in the runner is a config overlay applied after `init`. Ponytail uses it for `addons.ponytail`. Rejected: rewriting ponytail on the new result schema, because the request requires its output structure to stay the same.

2. **Golden tasks live in `packages/core/test/bench/tasks/`. The bench directory defaults to `packages/core/test/bench`**, resolved from the runner module's location, and `--dir` overrides it. The published bundle does not ship the catalogue, so `bench run` and `bench list` need a checkout or `--dir`. `bench ponytail` keeps working everywhere because its cases are embedded. Rejected: embedding the tasks in source, which would put accept payloads and long fixture strings in the bundle. Rejected: a top-level `bench/` directory, because the request names `packages/core/test/bench/tasks/`.

3. **Payload files carry a `.txt` suffix.** `bun test` would collect a hidden `*.test.ts`, and `tsc` and Biome would compile and lint it against code that doesn't exist yet, all of which would break `bun run check`. Payloads therefore live in `accept/files/**` with a `.txt` suffix, which the runner strips when it copies them after the run. A catalogue test enforces this. Rejected: excluding the directory in `tsconfig.json`, `biome.json` and the bun test roots. Those files are gate files (see AGENTS.md), and changing them weakens the gates for the whole repo.

4. **Acceptance runs on the change branches after the run ends**, whatever the phase. `sh accept/run.sh` runs from the workspace root with `BENCH_PHASE`, `BENCH_CHANGE_ID` and `BENCH_TASK_DIR` set, so the pause task can assert on the phase. A payload that would overwrite a factory file fails the check instead of overwriting.

5. **Bench-owned fixtures** live in `fixtures.ts`, as file maps seeded from `SINGLE_TS_FILES` and `BACKEND/FRONTEND/DEPLOY_FILES`. They differ from the test fixtures in these ways:
   - `single-ts` adds `src/index.ts` and `bunfig.toml`, and uses gate overrides `test`/`testAffected: bun test` with the rest skipped.
   - `ai-submodules`/backend adds `health_test.go`, with gates `types: go vet ./...` and `test: go test ./...`.
   - `ai-submodules`/frontend switches `test` to `bun test`, adds `src/App.test.tsx` using `react-dom/server`, and uses an install command of `bun install`.
   - `ai-submodules`/deploy uses `lint: helm lint charts/app` and `test: helm template charts/app`.

   `test/fixtures/workspaces.ts` is left alone so existing suites and their cached templates don't change. This is the "extend if needed" answer: the contract surfaces were already there, and only the gates and test seeds were missing. The cost is that the file maps are duplicated. A comment in both places points to the other.

6. **Catalogue (10 tasks).**

   | id | fixture | repos | expect | notes |
   |---|---|---|---|---|
   | `ts-paginate-fix` | single-ts | app | done | easy bug fix |
   | `ts-lru-cache` | single-ts | app | done | medium feature; forbids `src/sum.ts` and `package.json` |
   | `ts-contradictory-sum` | single-ts | app | paused | contradicts `src/sum.test.ts` |
   | `go-health-method` | ai-submodules | backend | done | easy: 405 and `Allow` for non-GET; forbids `api/openapi.yaml` |
   | `go-request-id` | ai-submodules | backend | done | medium middleware |
   | `react-counter` | ai-submodules | frontend | done | easy component |
   | `react-status-badge` | ai-submodules | frontend | done | medium component used by `App` |
   | `helm-resources` | ai-submodules | deploy | done | resources values, schema and template |
   | `contract-health-version` | ai-submodules | backend, frontend | done | hard: OpenAPI change, regenerated types |
   | `contract-service-port` | ai-submodules | backend, deploy | done | hard: values-schema `service.port`, `PORT` env |

   Go and Helm tasks list `requires: ["go"]` or `["helm"]`, and React tasks list `["bun"]`. Accept scripts use Bun's built-in YAML parser for OpenAPI and chart assertions, so the fixtures need no extra npm packages.

7. **Auto-approval.** The runner approves without `reword` and hashes `openspec/changes/<id>/` before approving. `specQuality` (accept passed with zero rewords) keeps the spec's quality visible even though nobody reviewed it. ADR 0060 records why this is acceptable: the harness measures the factory's unattended output, a human gate would add noise and make runs impossible to compare, and the hash lets two runs show whether they had the same spec.

8. **Cost.** The estimate per run is `baseTokens + expectedTasks × tokensPerTask`, split by `roleShare` and priced at input and output rates with `outputRatio`. Actual cost uses the ledger's reported `cost` when it is greater than 0, and otherwise the bench prices. `--max-cost` refuses up front if the estimate exceeds the cap or a model is unpriced, and stops starting new runs once the recorded spend reaches the cap (`stoppedReason: "cost-cap"`, exit 1). Rejected: a hard kill mid-run, which leaves no usable record. The same early stop applies when a timed-out run is still running after its abort, or on SIGINT/SIGTERM (`stoppedReason: "interrupted"`, exit 1): continuing would run two changes at once or ignore the user. The temp directory of a run that outlived its abort is deleted once that run stops, not at once.

9. **Results.** A zod schema with `schemaVersion: 1`. The file is `docs/bench/<utc-date>-<suite>[-n].json` plus `.md`, rewritten after every run (as ponytail does today). Compare refuses other schema versions.

10. **Compare semantics.** Per-task values are medians over repeats, and booleans become rates. The exception is `forbiddenTouches`, which takes the maximum over repeats: a median would hide a protected file touched in one repeat out of three, and the "any increase" threshold could never fire (rejected: median, which hides it; sum, which scales with the repeat count and makes runs with different repeats incomparable). The aggregate averages rates over tasks and sums tokens, cost, wall time and forbidden touches. Default thresholds in the shipped config:
    - `finalPassRate`, `acceptPassRate`, `specQualityRate`: 0.1 absolute drop.
    - `firstAttemptPassRate`: 0.15 absolute drop.
    - `tokens`, `costUsd`: 0.25 relative increase.
    - `wallTimeSeconds`: 0.5 relative increase.
    - `forbiddenTouches`: any increase.

    A regression exits 1. Recommended `--repeat` is 3 (documented).

11. **CLI split.** `bench.ts` dispatches `ponytail | run | compare | list`. The handlers live in `bench-run.ts`, `bench-compare.ts` and `bench-list.ts`, so tasks can work on them in parallel. The subcommands are registered in `subcommands` and completion.

12. **Workflow.** `.github/workflows/bench.yml` follows the `e2e.yml` pattern: `workflow_dispatch` only, with inputs `suite`, `task`, `repeat` and a required `cost_cap`. Top-level permissions are `contents: read`. It installs Bun, opencode, Go and Helm, runs `bun run dev bench run … --yes --max-cost "${{ inputs.cost_cap }}"` with provider secrets in the environment, uploads `docs/bench/` as an artifact and never pushes.

13. **Tests.** Unit tests cover config, tasks, cost, compare, result, environment and metrics on synthetic inputs. Runner and CLI tests use `ScriptedRuntime` with `factoryScript` through `cliWith`, against a temp bench dir holding a tiny task, so they don't depend on the catalogue or on toolchains. A pipeline-driving test that takes over ~10 s is gated behind `LOOMWRIGHT_STRESS=1`, following ADR 0056. `bench run --task ts-paginate-fix --yes` against the stub model server goes in an opt-in `packages/cli/test/bench.e2e.test.ts`, gated on `LOOMWRIGHT_E2E=1` like `opencode-runtime.e2e.test.ts`. It asserts the plumbing (result file valid, environment recorded, temp dir removed), not the task outcome.

## Contract changes

None. No workspace contracts are configured. The new external surfaces are:
- the `bench.config.jsonc` schema (`schemaVersion: 1`)
- the `task.json` schema (`schemaVersion: 1`)
- the result schema (`schemaVersion: 1`)
- the `run`, `compare` and `list` subcommands

## Risks and assumptions

- **Narrowest reading of `--suite ponytail`:** a usage error that points to `bench ponytail`, rather than a second entry point with different flags. `bench list` still shows the ponytail suite.
- `bench run` needs a Loomwright checkout or `--dir`. This is acceptable for a tool that measures Loomwright across commits.
- The first-attempt per-gate metric depends on `gate.report` events being in the run's event log. If a run's events are missing, `byGate` is empty and `overall` falls back to `failures === 0`.
- The golden tasks' acceptance checks can only run fully with real toolchains (Go, Helm, Bun with network for `bun install`). CI unit tests validate their structure and run only the pristine-fixture checks that need nothing but Bun (`single-ts` and the pause task).
- New test files get timings through `bun run test:timings`, done in the final task. `test/timings.json` is a gate-adjacent file and needs review.
- The baseline run with real credentials is a manual follow-up, not a factory task.
