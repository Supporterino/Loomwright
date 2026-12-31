## Why

Token and cost usage is recorded in `.factory/usage/<id>.json` but never enforced:
`tokens.mode` only accepts `"report"`. A looping task, a long review cycle or an unattended
`run`/`quick`/`bench run` can therefore spend without bound. Users need enforceable budgets
that pause the run cleanly, survive crashes and resume, and show exactly what was spent against
what cap.

## What Changes

- Extend `tokens` config with `mode` (`report` | `warn` | `enforce`), `budgets.change`,
  `budgets.task`, `budgets.quick`, `budgets.warnAt` (default `0.8`) and per-model `prices`
  overrides, with built-in default prices for the default model set. Schema v5 migration and
  generated JSON schema/rendered config updated; defaults stay `report`.
- Add one budget accounting component that derives running totals per change, task, quick task
  and role from the append-only usage ledger, so crash recovery and resume reconstruct exact
  totals.
- Enforce budgets before each agent turn and on every in-turn usage update: `warn` emits one
  `budget.warning` event and one printed line at `warnAt`; `enforce` interrupts the turn, pauses
  the task or change with reason `budget`, writes the pause report and exits 6.
- Separate task and change caps: task caps fail one attempt with reason `budget` and pause
  through the failed-task path; task spend stays cumulative, so recovery raises the exceeded
  `budgets.task` cap before `retry` and `resume`. Change caps pause the whole change.
- `resume --raise-budget <tokens|cost>` lifts one change cap for that run only and records it
  in run state and events; plain resume refuses with exit 4 while still over.
- `status`, `usage`, their `--json` documents and the TUI show spent, cap, percentage, warning
  marker and pause reason.
- `run`, `quick` and `bench run` accept `--max-cost <usd>` as a one-off override; bench run
  enforces it during a run as well as between runs.
- `doctor` warns for configured unpriced models; docs, exit-code table, ADR 0067 and a minor
  changeset are added.

## Capabilities

### New Capabilities

- `token-budgets`: budget configuration, pricing, accounting, enforcement, task/change caps,
  resume rules, visibility, pause report and unattended overrides.

### Modified Capabilities

- `typed-event-stream`: additive `budget.warning`, `budget.exceeded` and `budget.raised` events
  plus optional `role` on `usage.delta`.
- `operator-cli`: `--max-cost` and `--raise-budget` flags and budget exit-code behaviour.
- `factory-tui`: budget spend, cap, percentage, warning marker and pause reason from the status
  document.

## Impact

- Repo `loomwright` only. Core: config schema/render/migration, usage pricing and budget
  accounting, pipeline turn enforcement, scheduler task failures, run state, pause report,
  factory API, bench runner, doctor. Protocol: budget events and `usage.delta.role`. CLI:
  `run`, `quick`, `resume`, `status`, `usage`, `bench run`. TUI: view-model, header, run list
  and activity facts. Docs, ADR 0067, changeset.
- Config schema version advances 4 → 5 with a migration; existing configs keep `mode: "report"`
  and behave unchanged.
- No provider billing API integration; budgets are estimates from reported usage.
