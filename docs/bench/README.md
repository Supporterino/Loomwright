# Bench

The bench runs ten fixed changes (the golden tasks) through the whole factory in throwaway workspaces and records what came out: did the change finish, did a hidden acceptance script pass, how many tokens and dollars it cost, how many retries and fix rounds it needed. Run it before and after a change to prompts, models or the pipeline and compare the two results.

| What                                                            | Where                                                 |
| --------------------------------------------------------------- | ----------------------------------------------------- |
| Golden tasks, one directory each                                | `packages/core/test/bench/tasks/<id>/`                |
| Pinned models, prices, estimate assumptions, suites, thresholds | `packages/core/test/bench/bench.config.jsonc`         |
| Result files (JSON and markdown)                                | `docs/bench/<utc-date>-<suite>[-n].json` and `.md`    |
| Manual workflow (never run by CI)                               | `.github/workflows/bench.yml`                         |
| Why it is built this way                                        | ADR 0060, `docs/decisions/0060-bench-eval-harness.md` |

The catalogue lives in a Loomwright checkout; the published package does not ship it. Outside a checkout, pass `--dir <path>` or `bench run` stops with a precondition error. `loomwright bench list` shows the suites, tasks and past results.

`bench run` never reads your `factory.config.jsonc`: the models come from `bench.config.jsonc`, so results stay comparable over time. Change a pinned model only together with a new baseline. Each run builds its own workspace in a temp directory, approves the spec by itself (see ADR 0060 for why that is acceptable) and removes the directory at the end. Your workspace only gains result files under `docs/bench/`.

## Running it

```
loomwright bench run --repeat 3 --max-cost 40
loomwright bench run --task ts-paginate-fix --yes
loomwright bench compare 2026-12-11-golden 2026-12-18-golden
```

It makes real model calls. It checks the tools the tasks need (`requires`, for example `bun`, `go`, `helm`) before it prints the estimate, so a missing tool never costs you a confirmation.

## Adding a task

1. Create `packages/core/test/bench/tasks/<id>/`. The directory name is the id (lowercase letters, digits, dashes).
2. Write `task.json`. Unknown keys are rejected.

   | Field                  | Meaning                                                                                       |
   | ---------------------- | --------------------------------------------------------------------------------------------- |
   | `schemaVersion`        | `1`                                                                                           |
   | `id`                   | Must equal the directory name                                                                 |
   | `fixture`              | `single-ts` (one repo, `app`) or `ai-submodules` (a workspace with submodule repos)           |
   | `request`              | The change request the factory receives                                                       |
   | `difficulty`           | `easy`, `medium` or `hard`                                                                    |
   | `repos`                | Repos the change is expected to touch; each must be a repo of the fixture                     |
   | `expectedTasks`        | How many spec tasks you expect; drives the cost estimate                                      |
   | `timeoutSeconds`       | Wall-clock limit for the factory run                                                          |
   | `expect`               | `done` (default) or `paused` (the right outcome is to stop, e.g. for a contradictory request) |
   | `requires`             | Tools that must be on `PATH` (default none)                                                   |
   | `acceptTimeoutSeconds` | Limit for the acceptance script (default 300)                                                 |

3. Write `accept/run.sh`. It runs after the factory run, from the workspace root, on the change branches, whatever phase the run ended in. Exit 0 means the change is acceptable. Three variables are set: `BENCH_PHASE` (the final phase), `BENCH_CHANGE_ID` (empty when no change was created) and `BENCH_TASK_DIR` (the task's directory). A `paused` task usually checks that the files stayed untouched.
4. Put the files the script needs, such as a hidden test, under `accept/files/`. They are copied into the workspace after the factory run, at the same relative path with `.txt` stripped. If a target already exists, the acceptance fails with a collision: pick a name the factory would not choose (`*.bench-accept.test.ts`).
5. Optionally add `forbidden.json`: `{ "paths": ["package.json"] }`. The paths are globs relative to the workspace root (`*` crosses `/`). Every changed path that matches counts as a forbidden touch.
6. Add the id to the `golden` suite in `bench.config.jsonc`. The catalogue test (`packages/core/test/bench-catalogue.test.ts`) checks that every task loads, the `golden` suite lists each task exactly once and the catalogue keeps its coverage (counts per repo, two multi-repo contract tasks, one `paused` task); adding an eleventh task means updating those counts there.

`accept/` may hold only `run.sh` and `files/`.

## The payload `.txt` convention

Every file under `accept/files/` ends in `.txt`. A payload such as `page.bench-accept.test.ts` would otherwise be found by `bun test` in this repository, type-checked by `tsc` and linted and formatted by Biome, and it would fail because it targets a fixture workspace, not this repo. With the `.txt` suffix all three ignore it and no gate configuration changes.
- The source file is `accept/files/src/page.bench-accept.test.ts.txt`; the workspace gets `src/page.bench-accept.test.ts`. Only the last `.txt` is stripped.
- A file under `accept/files/` without `.txt` is a config error when the task loads.
- Nothing in the catalogue may be a `.ts`, `.tsx`, `.js` or `.jsx` file, or have a test-style name (`.test.`, `.spec.`, `_test.`, `_spec.`), unless it ends in `.txt`. The catalogue test enforces it.

## Interpreting `compare`

```
loomwright bench compare <runA> <runB>
```

`<runA>` is the baseline, `<runB>` the candidate. Each is a file path or a stem in `docs/bench/` (`2026-12-11-golden`). The command prints a table per task and an aggregate table with A, B and the change for every metric.

Metrics, per task, are the median over its repeats; the yes/no metrics become rates between 0 and 1:

| Column                  | Meaning                                                           |
| ----------------------- | ----------------------------------------------------------------- |
| Final pass              | The run ended in the phase the task expects (`done`, or `paused`) |
| Accept pass             | `accept/run.sh` exited 0                                          |
| Spec quality            | Acceptance passed and the spec needed no rewords                  |
| First-attempt pass      | Share of spec tasks whose first gate report passed                |
| Tokens, Cost, Wall time | Median per run; the aggregate sums the task medians               |
| Forbidden touches       | Changed paths that match `forbidden.json`                         |

The aggregate averages the rates over tasks and sums the other medians. A row is marked `REGRESSION` when B is worse than A by more than its threshold:

| Metric                                | Default threshold        |
| ------------------------------------- | ------------------------ |
| Final pass, accept pass, spec quality | Absolute drop of 0.1     |
| First-attempt pass                    | Absolute drop of 0.15    |
| Tokens, cost                          | Relative increase of 25% |
| Wall time                             | Relative increase of 50% |
| Forbidden touches                     | Any increase             |

The thresholds come from `bench.config.jsonc` (the defaults on a published install). Exit code 0 means no regression, 1 at least one regression, 2 an unknown run. `compare` refuses a result with another `schemaVersion`.

Read the warnings above the table first. `compare` warns when the pinned models, the repeat count or the suite differ between the two runs; a comparison across different models says something about the models, not about your change. A task that is in only one run is listed, not compared. Rows for a run with `"complete": false` (stopped at the cost cap) cover fewer tasks than the other run, so compare the same `--task` selection.

Check `specHash` in the JSON before you read a quality difference: when it differs between A and B for a task, the two runs wrote different specs, so the change may come from the spec stage and not from the later stages.

## Recommended `--repeat 3`

Model runs are noisy: one run of one task can pass or fail by chance. The default thresholds are sized for medians over three repeats, which turns a pass rate into one of 0, ⅓, ⅔ or 1 per task and makes one unlucky run unable to flip a median. Use `--repeat 3` for any run you want to compare. A single run (`--repeat 1`, the default) is for smoke checks and for debugging a task. More than three repeats cost proportionally more and rarely change the picture.

## Cost cap

Before it runs anything, `bench run` prints an estimate. It is a planning figure, not a measurement:
- tokens per run = `baseTokens + expectedTasks × tokensPerTask`, summed over the tasks and multiplied by `--repeat`;
- the tokens are split over the roles by `roleShare`;
- each role's model is priced from `prices` (USD per million tokens); `outputRatio` of the tokens bill at the output price, the rest at the input price.

For example, 360000 input and 40000 output tokens on a model priced 3 and 15 give (360000 × 3 + 40000 × 15) / 1e6 = 1.68 USD.

`--max-cost <usd>` enforces a cap:
- the run refuses to start (exit 4) when the estimate is above the cap, or when a pinned model has no price, because the estimate would be incomplete;
- during the run, once the money spent so far reaches the cap, no further run starts. The result is saved with `"complete": false` and `"stoppedReason": "cost-cap"` and the command exits 1. A run that is already going is never killed, so the final spend can pass the cap by up to one run.

Spent money is the cost the ledger reports, or the bench prices applied to the token counts (`costSource` is `reported`, `priced` or `unpriced`). Prices ignore cache discounts: cache reads and writes bill as input and reasoning tokens as output, so the priced figure leans high. Update `prices` when providers change theirs.

The manual workflow `.github/workflows/bench.yml` is started from the Actions tab (`workflow_dispatch`) and requires a `cost_cap` input that it passes as `--max-cost`. CI never runs the bench.

## Baseline

The first baseline run, with real credentials, is a manual step: `loomwright bench run --repeat 3 --max-cost <usd>`. Commit the resulting `docs/bench/<date>-golden.{json,md}` pair, and later runs compare against it.
