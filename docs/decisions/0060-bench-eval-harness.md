# 0060 — Bench eval harness: golden tasks, metrics, compare thresholds

## Context

The only benchmark was `bench ponytail`, which compares the Ponytail add-on on two cases. A change to a prompt, a model or the pipeline had no way to show whether the factory got better or worse overall. Judging by one's own recent runs does not work: model output varies, so a single run proves little, and nothing recorded what a run cost.

## Decision

1. **A generic runner with golden tasks.** `bench run` runs a suite of fixed changes, each in a throwaway workspace built from a bench-owned fixture, with the models pinned in `bench.config.jsonc`. The user's own config is never read. `bench ponytail` is a client of the same runner and keeps its flags, file names, JSON keys and markdown. The runner lives in core; the CLI files only parse flags and print.
2. **Where the catalogue lives.** Tasks are in `packages/core/test/bench/tasks/<id>/`. The bench directory defaults to `packages/core/test/bench` and `--dir` overrides it. The published bundle does not ship the catalogue, so a published install needs `--dir`; `bench compare` falls back to the default thresholds there. The bench-owned fixtures duplicate the file maps of the test fixtures, so a change to a test fixture cannot move the bench baseline.
3. **Payloads end in `.txt`.** The hidden acceptance files must not be found by `bun test`, `tsc` or Biome in this repository. A `.txt` suffix hides them from all three and leaves the gate files unchanged; the runner strips it when it copies the payload into the workspace. The catalogue test rejects any discoverable file.
4. **Acceptance runs after the run, on the change branches, whatever the phase.** The runner copies the payload in and runs `accept/run.sh` from the workspace root with `BENCH_PHASE`, `BENCH_CHANGE_ID` and `BENCH_TASK_DIR`. A payload path that already exists fails the acceptance.
5. **Metrics.** Each run records:
   - `finalPass`: the phase equals the task's `expect` (`done` or `paused`).
   - `acceptPassed`: `accept/run.sh` exited 0.
   - `specQuality`: `acceptPassed` and zero rewords. `rewords` counts usage-ledger entries whose step or kind is `reword`.
   - `specHash`: sha256 over the sorted relative paths and contents of `openspec/changes/<id>/`, taken before auto-approval; `null` when the run never reached approval.
   - `firstAttemptPass`: the share of spec tasks whose first `gate.report` passed, as `overall` and `byGate`. Without events it falls back to `failures === 0`.
   - `retries`: the sum of task failures. `fixRounds`: `max(0, reviewRound − 1) + suiteRounds + contractRounds`. `findings`: must, should and nice counts from the review handoffs.
   - `diff`: files and lines over each repo's base to `change/<id>`, excluding `openspec/`.
   - `tokens.total` and `tokens.byRole`; the agent maps to its role, so `implementer-app` counts as `implementer`.
   - `costUsd` and `costSource`: the cost the ledger reports if it is above zero (`reported`), else the bench prices applied to the tokens (`priced`), else `unpriced`. Prices have no cache discount: cache reads and writes bill as input, reasoning tokens as output.
   - `timedOut`, `forbiddenTouched` (changed workspace-relative paths that match the globs of `forbidden.json`) and `wallTimeSeconds`.

   A task summary is the median over its repeats; booleans become rates with three decimals. The aggregate averages the rates over tasks and sums the medians of tokens, cost, wall time and forbidden touches.
6. **Cost estimate and cap.** The estimate is `baseTokens + expectedTasks × tokensPerTask` per run, split over the roles by `roleShare` and priced with `outputRatio`. `--max-cost` refuses to start when the estimate is above the cap or a pinned model is unpriced, and stops starting new runs once the spend reaches the cap (`stoppedReason: "cost-cap"`, `complete: false`, exit 1). There is no mid-run kill: a running task finishes.
7. **Spec auto-approval is acceptable.** The harness measures what the factory produces unattended. A human approval gate would add noise, make runs slow and make two runs impossible to compare. The risk, that a weak spec goes through unseen, is covered by recording instead of by a gate: `specHash` shows whether two runs worked from the same spec, and `specQuality` keeps the spec's quality visible by failing a run that needed a reword. Auto-approval happens only inside a throwaway workspace, in the runner's own calls; no flag or setting turns it on for a user's workspace.
8. **Results and compare.** A result is `docs/bench/<utc-date>-<suite>[-n].json` plus `.md`, with `schemaVersion: 1`, rewritten after every run so an interrupted bench keeps what it paid for. `bench compare` refuses another schema version and warns when the models, repeat count or suite differ. Default thresholds:
   - `finalPassRate`, `acceptPassRate`, `specQualityRate`: an absolute drop of 0.1.
   - `firstAttemptPassRate`: an absolute drop of 0.15.
   - `tokens`, `costUsd`: a relative increase of 0.25.
   - `wallTimeSeconds`: a relative increase of 0.5.
   - `forbiddenTouches`: any increase.

   A regression exits 1. Three repeats are recommended, because the thresholds are sized for medians.
9. **A manual workflow only.** `.github/workflows/bench.yml` runs on `workflow_dispatch` and requires a `cost_cap`. CI never runs the bench, and a test checks it.

Deviations found while building it:
- The version constant is `FACTORY_VERSION`, not `VERSION`; the environment record uses it.
- The spec's cost example (400000 tokens, 1.62 USD) does not match its own formula: 360000 × 3 + 40000 × 15 divided by 1e6 is 1.68. The code follows the formula and the tests use 1.68.
- There was no `completion.ts`; completion is built from command metadata, so the new subcommands and flags are declared on the commands.

## Consequences

- A change to prompts, models or the pipeline can be checked with two result files and `bench compare`. A full golden run at `--repeat 3` costs about three times the printed one-repeat estimate (about 10 USD per repeat at the current prices), so it is run by hand, with a cap.
- The bench prices and estimate numbers are assumptions kept in `bench.config.jsonc`. They need updating when providers change prices, and a pinned model changes only together with a new baseline.
- The first baseline needs real credentials and is a manual follow-up; until it is committed, `bench compare` has nothing to compare against.
- A task added to the catalogue changes the suite coverage counts that the catalogue test asserts, so the test is updated in the same change.
- Auto-approval means a bench result says nothing about the approval step itself; the approval flow is covered by the normal pipeline tests.
