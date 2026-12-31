# Design: enforce-token-cost-budgets

## Context

Usage is already recorded per change and quick task in the append-only, locked ledger
`.factory/usage/<id>.json` (`packages/core/src/usage/usage.ts`) and summarised by `usage`,
`status`, the report and the TUI. `tokens.mode` currently only accepts `"report"`, so a loop or a
long review cycle spends without limit. Pause semantics exist: `drive.ts::setPhase(...,
"paused", reason)`, `finish.ts::writePauseReport`, `resume` and `retry`. Bench already has a
`Price` type and `priceUsage`/`actualCost` (`packages/core/src/bench/`), and `bench run
--max-cost` stops between runs only.

## Decisions

1. **Config shape and version.** Extend `TokensConfig` (`packages/core/src/config/schema.ts`)
   with `mode: "report" | "warn" | "enforce"` (default `"report"`), `budgets` (`change`,
   `task`, `quick`: optional `maxTokens` > 0 integer, optional `maxCost` > 0 USD; `warnAt`
   0–1 default `0.8`) and `prices` (`Record<model, { input, output, cacheRead?, cacheWrite? }>`).
   Advance `CONFIG_SCHEMA_VERSION` to 5 with migration `004-token-budgets.ts` that writes the
   `budgets` defaults and keeps `mode: "report"`; update `config/render.ts` canonical blocks,
   regenerate the JSON schema from the zod schema and rebuild the plugin bundle
   (`templates/plugin/factory-plugin.txt`) because the plugin imports the schema.
   *Rejected:* accepting budgets in report-only schema without a migration; that would leave
   completed configs without the new keys and hide the option.

2. **Shared pricing.** Move the reusable pricing logic into `packages/core/src/usage/pricing.ts`
   (`Price`, `DEFAULT_PRICES`, `effectivePrices`, `priceUsage`). Built-in defaults cover the
   default model ids in `config/render.ts::DEFAULT_MODELS` (Opus/Sonnet/Haiku). Model lookup
   strips a `#variant` suffix; config `prices` override built-ins; `cacheRead`/`cacheWrite` fall
   back to the input price; reasoning bills as output. Bench `config.ts`/`cost.ts` re-use the
   shared types and function rather than duplicating them. Per-entry cost uses positive reported
   `usage.cost` first, else priced cost, else zero while marking the model unpriced.

3. **One accountant, derived from the ledger.** `packages/core/src/budget/accounting.ts`
   computes change, per-task, per-quick and per-role totals by reading ledger entries every
   time it is consulted (`UsageEntry` append-only stream). It keeps no authoritative in-memory
   state, so a crash and resume reconstruct exact totals. `UsageEntry` and `usage.delta` gain an
   optional `role` written from `AgentCall.role`; old entries without `role` bucket under the
   agent id, so no migration of existing ledgers is needed. *Rejected:* accumulating totals in
   run state; a crash between ledger write and state write would drift.

4. **Enforcement seam.** `packages/core/src/budget/enforce.ts` compares accounting totals with
   the effective caps (config + run-state overrides + mode). `Pipeline.call` checks before
   opening/prompting a turn and `Pipeline.#activity` checks on each `step-done` activity (the
   per-step usage stream). Exceeding a change cap sets a per-call abort/cancel, interrupts the
   current turn, records `pausedReason: "budget"` through `setPhase`, emits `budget.exceeded`
   and `run.paused`, writes the pause report and returns a paused outcome that exits 6. Warnings
   are deduplicated per scope and limit in the pipeline instance (`budget.warning` once, one
   printed line). *Rejected:* checking only between turns; a looping turn could overshoot
   arbitrarily before the next turn.

5. **Task caps vs change caps.** Task cap exceedance is returned by the task runner as a new
   `AttemptResult` (`{ status: "budget", reason }`). The scheduler records exactly one failed
   attempt (`failures += 1`), marks the task `failed` with reason `budget` and a `lastError`
   naming the cap, cancels dependents and pauses the change through the existing failed-task
   path. It does not auto-retry or spend further retry budget. Task spend is derived from the
   ledger and stays cumulative across attempts: `retry` resets only `failures`/status, not the
   budget baseline. Recovering from a task-cap pause therefore requires raising the exceeded
   `tokens.budgets.task` cap in `factory.config.jsonc` above cumulative task spend before
   `retry` and `resume`, and the pause report prints that sequence; a retry+resume scenario
   proves a new attempt opens once the cap is raised. Change caps apply to every step (intake,
   design, review, quick-like) and pause the whole change. *Rejected:* treating a task cap as a
   transient retry, which would burn attempts and keep spending; also rejected resetting a
   task's budget baseline on human retry, which would need a run-state offset beyond ledger
   totals and allow spending the same cap again without an explicit config change.

6. **Resume.** `RunState` gains optional/defaulted budget fields: `budgetOverride` for one-off
   `--max-cost` and raised caps (`{ tokens?: boolean, cost?: boolean }`), plus `pausedReason`
   staying the literal `"budget"`. Plain `Factory.resume` recomputes totals for a budget pause
   and throws `PreconditionError` (exit 4) naming the cap and `--raise-budget`. `--raise-budget
   <tokens|cost>` lifts that selected change-level cap for the run only, stores it in run state
   and emits `budget.raised`; the configured value is untouched. The flag is literal `tokens` or
   `cost`; an explicit amount was not specified, so lifting the selected cap is the narrowest
   reading (recorded under Risks). `run --max-cost` records its one-off cap in run state so
   resume keeps it.

7. **Events.** Extend `packages/protocol/src/events.ts` additively (protocol stays v1):
   `budget.warning`, `budget.exceeded`, `budget.raised`, and optional `role` on `usage.delta`.
   Payloads are non-strict and bounded; `reduce` treats budget events as display-only. Terminal
   sink, TUI facts, `docs/events.md` and protocol tests stay in parity.

8. **Visibility and report.** `Factory.status` adds a per-run `budget` object (change and task
   spent/cap/percent/warning/paused reason) computed by the accountant; `status` text, `usage`
   text and `usage --json` (`budgets` map) render the same fields, and the TUI reads them only
   from `Factory.status()`. The budget pause report reuses the existing pause report path
   `.factory/reports/<id>-paused.md`, adding the cap hit, spend by role/task and exact recovery
   steps: `--raise-budget` for a change cap, or raising the exceeded `tokens.budgets.task` cap
   and then `retry` plus `resume` for a task cap. The final report
   `.factory/reports/<id>.md` stays reserved for `done`, because `land` and `close` write it
   once the change finishes.

9. **Unattended flags and bench.** `--max-cost <usd>` on `run`/`quick` validates a positive
   number (exit 2), overrides the change/quick cost cap for that invocation and enables cost
   enforcement even in report mode. `bench run --max-cost` already exists; wire the shared
   accountant/enforcer into `bench/runner.ts` so a golden run's turn is interrupted mid-turn and
   keep exit 1 and `stoppedReason: "cost-cap"`. *Rejected:* a second bench pricing path; reuse
   the shared pricing and accounting.

10. **Doctor and docs.** Add a read-only doctor check warning for each configured role/fallback
    model with no built-in or configured price. Update `docs/cli.md` (flags and exit code 6
    budget note), `docs/guide/configuration.md`, `README.md`, `docs/events.md`, `docs/tui.md`,
    add ADR `0067-token-cost-budgets.md` indexed in `docs/decisions/README.md`, and add a minor
    changeset.

## Contract changes

- `packages/protocol`: new event types `budget.warning`, `budget.exceeded`, `budget.raised`;
  optional `role` field on `usage.delta`; `PROTOCOL_VERSION` unchanged.
- `factory.config.jsonc` schema v5: `tokens.mode` widened, `tokens.budgets`, `tokens.prices`.
- `Factory.status` run document gains `budget`; `usage --json` gains `budgets`.

## Risks and assumptions

- **Pause report path.** The request names `.factory/reports/<id>.md`, but that path is the
  existing final report. We keep `.factory/reports/<id>-paused.md` for pauses and document the
  resolution; code and tests should not overwrite `<id>.md`.
- **`--raise-budget` syntax.** Treated as a literal choice `tokens` or `cost` that lifts that
  change cap for the run; if a numeric increase is wanted, it can be added later without
  breaking the flag.
- **`--max-cost` in report mode.** Explicit flag enables enforcement for that cap only; the
  workspace default stays `report` with no behaviour change.
- **In-turn accounting.** The check uses `step-done` per-step usage from the runtime plus
  already-recorded ledger totals; a runtime without step events is bounded between turns.
- **Built-in prices.** The default table reflects public list prices at implementation time and
  is documented; users override them via `tokens.prices`.
- **Corrupt ledger.** Existing behaviour reads a corrupt ledger as empty; accounting inherits
  it and budgets cannot enforce on unreadable data (doctor/status still report the problem).
