## Why

The test suite checks the factory's plumbing against a stubbed model. Nothing checks whether a change to a prompt, standard, model or runtime makes the factory's output better or worse. `loomwright bench` only handles one A/B question (Ponytail on or off) on two toy cases, and its results can't be compared across commits. The upcoming AgentRuntime refactor (request 03) needs a repeatable, versioned quality baseline to be measured against.

## What Changes

- Add a generic eval runner in `packages/core/src/bench/`. It copies a bench fixture into a temp dir, sets the pinned models and gates, runs the change end to end, auto-approves the spec and records its hash, then runs a hidden acceptance check and a forbidden-path check.
- Add `loomwright bench run [--suite <name>] [--task <id>] [--repeat <n>] [--max-cost <usd>] [--dir <path>] [--yes] [--json]`. Before running, it prints a cost estimate (tokens × prices from the bench config) and asks for confirmation unless `--yes` is given.
- Add `loomwright bench compare <runA> <runB> [--json]`. It prints per-task and aggregate deltas and flags regressions past the thresholds set in the bench config. It exits with code 1 when it finds a regression.
- Add `loomwright bench list [--json]`. It lists suites, golden tasks and past result files.
- Move `bench ponytail` onto the generic runner. Its flags, files (`docs/bench/ponytail-<date>.{md,json}`) and markdown structure stay the same.
- Ship 10 golden tasks under `packages/core/test/bench/tasks/<id>/`: 3 TypeScript tasks (one of them is a contradictory request that must pause), 2 Go, 2 React, 1 Helm, and 2 cross-repo tasks that need a contract change (one OpenAPI, one Helm values schema). Each task has `task.json`, `accept/run.sh` plus hidden payload files, and an optional `forbidden.json`.
- Add bench-owned fixtures: `single-ts`, and `ai-submodules` with backend Go, frontend React and deploy Helm repos. Both are seeded from the test fixtures. The AI fixture is extended so the repos can run real gates (a Go test file, a `bun test` frontend setup) and so the golden tasks have something to work against.
- Add `packages/core/test/bench/bench.config.jsonc` with the pinned model set, model prices, the cost-estimate parameters, the suites and the compare thresholds. It is separate from `factory.config.jsonc`.
- Results go to `docs/bench/<utc-date>-<suite>.json` (schema-versioned raw data), with a markdown summary next to it. Each result records the environment: Loomwright version and git sha, the opencode, OpenSpec and Graphify versions, the pinned models and the repeat count.
- Add a manual `.github/workflows/bench.yml`. It runs on `workflow_dispatch` only and requires a `cost_cap` input. The default CI never triggers it.
- Add `docs/bench/README.md`, update the `docs/cli.md` `bench` section, add ADR 0060 (metric definitions and why auto-approving the spec is acceptable in the harness), and add a minor changeset.

## Capabilities

### New Capabilities

- `bench-runner`: the `bench run`, `bench list` and `bench ponytail` commands, isolated throwaway workspaces, the cost estimate, confirmation and cost cap, the bench config, spec auto-approval and the manual workflow.
- `bench-golden-tasks`: the golden task format, the acceptance and forbidden-path checks, the bench fixtures, and the task catalogue with its coverage rules.
- `bench-results`: the per-run metrics, the schema-versioned result file, the markdown summary, the recorded environment, and `bench compare` with its regression thresholds.

### Modified Capabilities

- none

## Impact

- Repo: `loomwright` only.
- Code: new modules under `packages/core/src/bench/`, a refactored `packages/core/src/bench/ponytail.ts`, new CLI handlers under `packages/cli/src/commands/bench-*.ts`, and changes to `packages/cli/src/commands/bench.ts` and `packages/cli/src/completion.ts`.
- Data: new golden task directories and a bench config under `packages/core/test/bench/`, and new result files under `docs/bench/`. No run-state, config-schema or lockfile migration is needed, and `factory.config.jsonc` is not touched.
- CI: a new manual workflow. `ci.yml` is unchanged.
- APIs/contracts: none (no workspace contracts are configured). The CLI surface gains the `run`, `compare` and `list` subcommands. `bench ponytail` behaves as before.
- Real model calls happen only through `bench run`/`bench ponytail` with confirmation. Tests use the scripted runtime and the stub model server only.
