# 0067 — Token and cost budgets

## Context

Usage is already recorded per change and quick task in the append-only, locked ledger
`.factory/usage/<id>.json` and summarised by `usage`, `status`, the report and the TUI. Before
this decision `tokens.mode` accepted only `"report"`, so a looping agent or long review cycle
could spend without limit. Pause semantics already existed (`setPhase(..., "paused", reason)`,
the pause report writer, `resume` and `retry`). The bench harness already had its own price type
and `bench run --max-cost` stopped between runs only.

## Decision

- **Config shape and version.** `TokensConfig` gains `mode: "report" | "warn" | "enforce"`
  (default `"report"`), `tokens.budgets` (`change`, `task`, `quick` each with optional
  `maxTokens` > 0 integer and optional `maxCost` > 0 USD, plus `warnAt` 0–1 default `0.8`) and
  `tokens.prices` (`Record<model, { input, output, cacheRead?, cacheWrite? }>` USD per 1M
  tokens). The config schema advances to version 5 with a v4 → v5 migration that writes the
  `budgets` defaults and keeps `mode: "report"`, existing values and comments. The rendered
  config, generated JSON schema and plugin bundle are regenerated. _Rejected:_ accepting budgets in the report-only
  schema without a migration; completed configs would stay without the new keys.
- **Shared pricing.** Pricing lives in one module (`usage/pricing.ts`):
  `Price`, `DEFAULT_PRICES`, `effectivePrices`, `priceFor` and `priceUsage`. Built-in prices
  cover the default models (Opus, Sonnet, Haiku); a lookup strips a `#variant` suffix and a
  configured entry replaces the built-in entry. `cacheRead`/`cacheWrite` fall back to `input`
  and reasoning bills as `output`. A positive reported
  `usage.cost` wins; otherwise a known model is priced and an unknown model contributes tokens
  and zero cost. Bench pricing reuses the shared types and function. _Rejected:_ a second bench
  pricing path.
- **One accountant, derived from the ledger.** Budget accounting reads ledger entries every
  time it is consulted and keeps no authoritative in-memory state, so a crash and resume
  reconstruct exact change, per-task, per-quick and per-role totals. Ledger entries and
  `usage.delta` gain an optional `role`; old entries bucket by agent id, so existing ledgers
  need no migration. _Rejected:_ accumulating totals in run state; a crash between ledger write
  and state write would drift.
- **Enforcement seam.** The pipeline checks budgets before opening or prompting a turn and on
  each `step-done` per-step usage update during a turn. Exceeding a change cap sets a per-call
  abort, interrupts the current turn, records `pausedReason: "budget"` through `setPhase`,
  emits `budget.exceeded` and `run.paused`, writes the pause report and returns a paused
  outcome that exits 6. Warnings are deduplicated per scope and limit in the pipeline instance
  (`budget.warning` once, one printed line). _Rejected:_ checking only between turns; a looping
  turn could overshoot arbitrarily before the next check.
- **Task caps vs change caps.** A task cap exceedance is returned by the task runner as a new
  `AttemptResult` (`status: "budget"`, with reason). The scheduler records exactly one failed
  attempt, marks the task failed with reason `budget` and a `lastError` naming the cap, cancels
  dependents and pauses the change through the existing failed-task path. It does not
  auto-retry or spend further retry budget. Change caps cover every step (intake, design,
  review, quick-like) and pause the whole change. _Rejected:_ treating a task cap as a
  transient retry; that would burn attempts and keep spending.
- **Resume and `--raise-budget`.** Run state gains optional budget override fields for the
  one-off `--max-cost` and raised caps, while `pausedReason` uses the literal `"budget"`. Plain
  `resume` on a budget pause recomputes totals and refuses with exit 4 naming the exceeded cap
  and `--raise-budget` when still over. `resume --raise-budget <tokens|cost>` lifts that
  selected change-level cap for that run only, stores it in run state and emits `budget.raised`
  carrying the limit and previous cap; the configured value is untouched. The flag is literal
  `tokens` or `cost`; another value is a usage error (exit 2). A task cap recovers by raising
  the exceeded `tokens.budgets.task` cap above the task's cumulative spend, then retrying the
  task (`loomwright retry <id> --task <n>`), then resuming (`loomwright resume <id>`).
  _Rejected:_ a numeric raise amount was not specified and would
  widen the flag; lifting the selected cap is the narrowest reading and can be extended later.
- **Events.** `budget.warning`, `budget.exceeded` and `budget.raised` are added additively to
  protocol v1, with optional `role` on `usage.delta`. Payloads are non-strict and bounded;
  `reduce` treats budget events as display-only and does not project them into `RunSnapshot`.
  _Rejected:_ bumping `PROTOCOL_VERSION`; older readers already skip unknown types.
- **Visibility and report.** `Factory.status` adds a per-run `budget` object (change and task
  spent/cap/percent/warning/paused reason) computed by the accountant. `status` text, `usage`
  text, `usage --json` (`budgets` map) and the TUI render those same fields; the TUI reads budget
  figures only from `Factory.status()` and never reads budget or usage files itself. The budget
  pause report reuses `.factory/reports/<id>-paused.md`, adding the cap hit, spend by role and
  task and the exact resume command. The final report `.factory/reports/<id>.md` stays reserved
  for `done`, because `land` and close write it once the change finishes. _Rejected:_ writing
  the pause into `<id>.md`; that path is the completed-change report.
- **One-off flags and bench.** `--max-cost <usd>` on `run` and `quick` validates a positive
  number (exit 2), overrides the change or quick cost cap for that invocation and enables cost
  enforcement even in report mode. `run` records the one-off cap in run state so resume keeps
  it. `bench run --max-cost` now uses the same accounting and interrupts a golden run mid-turn
  as well as stopping before further runs, keeping exit 1 and `stoppedReason: "cost-cap"`.
- **Doctor and docs.** `doctor` prints a read-only warning for each configured role or fallback
  model with no built-in or configured price. The configuration guide, CLI reference, event
  reference, TUI guide and README document the feature; a minor changeset ships it.

## Consequences

- Report mode stays the default and behaves as before; existing configs parse unchanged and no
  ledger migration is needed. Budgets only enforce once `tokens.mode` is `"warn"` or
  `"enforce"`, or a one-off `--max-cost` is passed.
- Totals always match the append-only ledger, at the cost of re-reading it on status, budget
  checks and accounting calls. An unreadable ledger still reads as empty, so budgets cannot
  enforce on corrupt data; `doctor` and `status` still report the problem.
- In-turn enforcement depends on the runtime emitting `step-done` usage updates; a runtime
  without them is bounded between turns rather than mid-turn.
- Built-in prices reflect list prices at implementation time and may age; users override them
  through `tokens.prices`, and `doctor` warns when a configured model has no price.
- `--raise-budget` lifts a cap rather than setting a new amount; a cap raised for a run is
  recorded only in run state and does not rewrite `factory.config.jsonc`.
- The pause report stays at `.factory/reports/<id>-paused.md`; tooling and docs must not treat
  `<id>.md` as the pause output.
- The pause, task-cap and quick-cap paths keep exit code 6 distinct from usage errors (exit 2)
  and resume refusals (exit 4), and bench run keeps exit 1 at its cost cap.
