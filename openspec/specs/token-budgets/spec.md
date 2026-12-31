# token-budgets Specification

## Purpose

TBD - created by archiving change enforce-token-cost-budgets. Update Purpose after archive.

## Requirements

### Requirement: Budget configuration under tokens
`factory.config.jsonc` `tokens.mode` SHALL accept `"report"` (default), `"warn"` or
`"enforce"`. `tokens.budgets` SHALL accept `change`, `task` and `quick` objects with optional
`maxTokens` (integer > 0) and `maxCost` (USD > 0), plus `warnAt` (fraction 0–1, default `0.8`).
`tokens.prices` SHALL accept per-model overrides `{ input, output, cacheRead?, cacheWrite? }` in
USD per 1M tokens. Existing configs MUST parse unchanged with report mode and no caps.

#### Scenario: Defaults keep report mode
- **WHEN** a config has no `tokens` block or only `contextPackMaxTokens`
- **THEN** it parses with `tokens.mode` `"report"`, `tokens.budgets.warnAt` `0.8`, no caps set and `tokens.prices` `{}`

#### Scenario: Invalid budget values are rejected
- **WHEN** `tokens.budgets.task.maxTokens` is `0`, `maxCost` is `-1`, `warnAt` is `1.5`, or `mode` is `"block"`
- **THEN** config loading fails with a validation issue naming that `tokens` path

#### Scenario: Caps parse per scope
- **WHEN** `tokens` sets `budgets.change.maxTokens` `100000`, `budgets.task.maxCost` `2.5` and `budgets.quick.maxTokens` `50000`
- **THEN** the parsed config carries each cap on its own scope and leaves the omitted fields undefined

### Requirement: Built-in prices cover the default model set
A built-in price table SHALL cover the default model ids for the default orchestrator,
architect, reviewer, implementer, tester and explorer models, with input, output, cacheRead and
cacheWrite rates per 1M tokens. `tokens.prices` overrides a built-in entry by model id; the id
is matched with any `#variant` suffix stripped. Models with neither a built-in nor a configured
price SHALL be reported as unpriced.

#### Scenario: Default models are priced
- **WHEN** the effective prices are resolved for `anthropic/claude-opus-5-5` with no `tokens.prices`
- **THEN** the model has positive input, output, cacheRead and cacheWrite rates

#### Scenario: A config override wins
- **WHEN** `tokens.prices` sets `"anthropic/claude-sonnet-5-5"` to input `1` and output `2`
- **THEN** pricing that model uses `1` and `2` per 1M tokens instead of the built-in rates

#### Scenario: Variant suffix is stripped
- **WHEN** usage is priced for model `anthropic/claude-sonnet-5-5#fast`
- **THEN** it uses the price entry for `anthropic/claude-sonnet-5-5`

### Requirement: Budget config migration and generated schema
The config schema version SHALL advance from 4 to 5 with a migration that adds the
`tokens.budgets` defaults and keeps `mode: "report"` and existing values. The rendered initial
config and the generated `.opencode/schemas/factory.config.schema.json` SHALL expose the `mode`
enum, `budgets` and `prices` keys.

#### Scenario: A v4 config migrates to v5
- **WHEN** a `schemaVersion` 4 config omits `tokens.budgets` and `tokens.prices`
- **THEN** applying migrations sets `schemaVersion` `5`, writes `tokens.budgets` with `warnAt: 0.8`, and leaves `tokens.mode` `"report"`

#### Scenario: Rendered config and schema expose budgets
- **WHEN** `renderInitialConfig` renders a workspace or the generated config JSON schema is read
- **THEN** the rendered `tokens` block contains `budgets` and `prices`, and the schema lists `mode` values `report`, `warn`, `enforce` and the `budgets` properties

### Requirement: Usage accounting derives totals from the append-only ledger
One budget accounting component SHALL derive running token and cost totals for the whole change,
per task, per quick task and per role from the append-only usage ledger entries. Totals MUST be
recomputed from the ledger, not kept only in memory, so a crash and resume reconstructs the
exact same totals. New ledger entries SHALL record the agent role; entries without a role
bucket by agent id.

#### Scenario: Totals by task and role
- **WHEN** a ledger holds two implementer entries for task `1.1` and one architect entry for `design`
- **THEN** the component reports the change total, task `1.1` total and role `implementer` total as the exact sums of those entries, and `architect` for the design entry

#### Scenario: A simulated crash reconstructs the same totals
- **WHEN** entries are recorded, the in-memory component is discarded and a new component reads the ledger after a crash
- **THEN** every change, task and role total equals the pre-crash total exactly

#### Scenario: Legacy entries without a role still count
- **WHEN** a ledger entry has no `role` field and agent `implementer-backend`
- **THEN** its usage counts in the change and task totals and in a role bucket named `implementer-backend`

### Requirement: Cost accounting uses reported cost, overrides and built-in prices
For each ledger entry the accounting component SHALL use the positive reported `usage.cost` when
present, otherwise price known models with configured overrides then built-in prices. Cache
reads and writes SHALL use `cacheRead`/`cacheWrite` prices when set, else the input price;
reasoning SHALL bill as output. Unpriced models contribute tokens and zero cost and are reported
as unpriced.

#### Scenario: Reported cost wins
- **WHEN** an entry reports `usage.cost` `0.42` and the model has a priced table
- **THEN** the entry contributes `0.42` to cost, not the table-derived amount

#### Scenario: Priced model with cache and reasoning
- **WHEN** an entry with input `1000`, output `100`, reasoning `50`, cacheRead `2000` and cacheWrite `500`, cost `0` is priced with input `1`, output `2`, cacheRead `0.5` and cacheWrite `0.25`
- **THEN** the contribution is `(1000×1 + 2000×0.5 + 500×0.25 + (100+50)×2) / 1e6`

#### Scenario: Unknown model is tokens-only
- **WHEN** an entry uses model `vendor/unknown-1` with no price and no reported cost
- **THEN** its tokens count in token totals, its cost is `0`, and the model is listed as unpriced

### Requirement: Report mode has no enforcement
With `tokens.mode` `"report"`, the factory SHALL NOT emit budget warnings, block a turn or pause
for a budget; usage reporting works exactly as before. A one-off `--max-cost` flag explicitly
enables cost enforcement for that invocation.

#### Scenario: Report mode does not pause over a configured cap
- **WHEN** `tokens.mode` is `"report"`, `budgets.change.maxTokens` is `10` and a stub turn spends `100` tokens
- **THEN** the turn completes, the change does not pause and the event stream has no `budget.warning` or `budget.exceeded`

### Requirement: Warn threshold emits one warning event and one line
In `warn` and `enforce` modes, when a tracked scope (change, task, quick) reaches `warnAt` of a
cap, the factory SHALL emit one `budget.warning` event for that scope and limit with spent, cap
and threshold, and print one line naming scope, spent, cap and percentage. Repeated usage
updates MUST NOT emit duplicate warnings for the same scope and limit.

#### Scenario: Crossing the warn threshold warns once
- **WHEN** `tokens.mode` is `"warn"`, `budgets.change.maxTokens` is `1000`, `warnAt` is `0.8`, and two stub turns spend `800` then `50` tokens
- **THEN** exactly one `budget.warning` event is emitted with scope `change`, limit `tokens`, spent `800` and cap `1000`
- **AND** exactly one warning line is printed containing `80%`

#### Scenario: Usage below the threshold emits no event
- **WHEN** the same cap receives `790` tokens
- **THEN** no `budget.warning` event is emitted and no warning line is printed

### Requirement: Enforce mode pauses on cap exceed
In `enforce` mode the factory SHALL check budgets before starting each agent turn and on every
usage update during a turn. When a change-level cap is exceeded it SHALL interrupt the current
turn, set the change phase to `paused` with `pausedReason` `budget`, emit `budget.exceeded` and
`run.paused`, write the budget pause report, and the command SHALL exit 6.

#### Scenario: Pre-turn check blocks a turn already over the cap
- **WHEN** a change is in enforce mode and recorded spend already exceeds `budgets.change.maxTokens` before the next agent turn starts
- **THEN** no new session prompt is sent, the change pauses with `pausedReason` `budget`, and the command exits `6`

#### Scenario: In-turn usage update interrupts the turn
- **WHEN** a stub session emits a `step-done` usage update that takes change spend over `maxTokens` during a turn
- **THEN** the turn is interrupted, the change pauses with `pausedReason` `budget`, `budget.exceeded` and `run.paused` are emitted, and the command exits `6`

### Requirement: Task caps fail one attempt and pause through the failed-task path
At a `tokens.budgets.task` cap, the attempt SHALL stop as one failed attempt with reason `budget`,
the task `failed` with `lastError` naming the cap, dependents cancelled, and the change paused
with `pausedReason` `budget` and the pause report. The scheduler MUST NOT retry. Task spend SHALL
stay cumulative across attempts; `retry` does not reset it, so the operator MUST raise the
exceeded `budgets.task` cap in `factory.config.jsonc` above cumulative spend before `retry` and
`resume`.

#### Scenario: Task cap pauses the change once
- **WHEN** `tokens.mode` is `"enforce"`, `budgets.task.maxTokens` is `100`, and task `1.1` spends `120` tokens
- **THEN** task `1.1` is `failed` with `lastError` naming the task token cap and exactly one failed attempt, its dependents are cancelled, and the change pauses with `pausedReason` `budget`

#### Scenario: No automatic retry is burned
- **WHEN** the scheduler sees the budget failure for task `1.1`
- **THEN** it does not start a second attempt of `1.1` and does not increment `failures` again

#### Scenario: Retry and resume start a new attempt after raising the task cap
- **WHEN** task `1.1` is paused at `budgets.task.maxTokens` `100` with `120` cumulative tokens, the operator raises `tokens.budgets.task.maxTokens` to `200`, runs `loomwright retry <id> --task 1.1` and then `loomwright resume <id>`
- **THEN** a new agent attempt for task `1.1` starts and opens a session instead of failing the pre-turn check

### Requirement: Change caps cover every step and are separate from task caps
A `budgets.change` cap SHALL apply to spend across all roles and steps of the change, including
intake, design, review and other non-task steps; exceeding it pauses the change even when every
task is below its task cap. A task cap SHALL affect only that task's spend figure.

#### Scenario: Change cap pauses during design
- **WHEN** `budgets.change.maxCost` is `1`, no task exists yet, and design spend reaches `1.01`
- **THEN** the change pauses with `pausedReason` `budget` and no task failure is recorded

#### Scenario: Change cap pauses while tasks are under their own caps
- **WHEN** task `1.1` and task `1.2` are both below `budgets.task.maxTokens` but together exceed `budgets.change.maxTokens`
- **THEN** the change pauses with `pausedReason` `budget`

### Requirement: Resume refuses a budget pause still over the cap
Plain `loomwright resume <id>` on a change paused with reason `budget` SHALL recompute totals
and refuse with exit code 4 and a clear message naming the exceeded cap and the
`--raise-budget` flag when the change cap is still exceeded. It MUST NOT start agent work or
change phase.

#### Scenario: Plain resume still over the cap refuses
- **WHEN** change `h1` is paused for a `maxCost` budget pause and `loomwright resume h1` runs while spend is still above the configured cap
- **THEN** the command exits `4`, prints a message naming the cost cap and `--raise-budget`, and starts no session

#### Scenario: Resume succeeds after raising the configured cap
- **WHEN** the operator raises `tokens.budgets.change.maxCost` in config above the spend and runs `loomwright resume h1`
- **THEN** the change resumes and continues from its paused phase

### Requirement: resume --raise-budget lifts one change cap for the run
`loomwright resume <id> --raise-budget <tokens|cost>` SHALL lift the selected change-level cap
for that run only, record the choice in run state and emit a `budget.raised` event carrying the
limit and the previous cap. The configured cap is not rewritten. A value other than `tokens` or
`cost` is a usage error (exit 2).

#### Scenario: Raising the cost cap resumes a cost pause
- **WHEN** change `h1` is paused for exceeding `budgets.change.maxCost` and `loomwright resume h1 --raise-budget cost` runs
- **THEN** run state records the raised cost budget, a `budget.raised` event with limit `cost` is emitted, and the run continues with the cost cap lifted

#### Scenario: Raising the wrong limit still refuses
- **WHEN** `h1` is paused for a cost cap and `loomwright resume h1 --raise-budget tokens` runs while tokens are under their cap
- **THEN** the command exits `4` with a message naming the exceeded cost cap, and starts no session

#### Scenario: Invalid raise value is a usage error
- **WHEN** `--raise-budget budget` is passed
- **THEN** the command exits `2` and names `tokens` and `cost`

### Requirement: Budget visibility in status, usage, JSON and TUI
`status`, `status --json`, `usage`, `usage --json` and the TUI SHALL show for each change or
quick task the spent tokens and cost, the effective cap, the spent percentage, a warning marker
at `warnAt` and the pause reason when paused. JSON documents SHALL expose the same figures under
a `budget` object per run/change.

#### Scenario: status shows spend against cap
- **WHEN** change `h1` has spent `400` of a `1000` token cap with `warnAt` `0.8`
- **THEN** `loomwright status h1` prints spent, cap and `40%`, has no warning marker, and `status --json` includes `budget.change.spent.tokens` `400`, `cap.maxTokens` `1000` and `percent.tokens` `40`

#### Scenario: A warned or paused budget is marked
- **WHEN** spend is `850` of `1000` and the change paused for `budget`
- **THEN** `status` shows a warning marker, the JSON includes `warning: true` and `pausedReason: "budget"`, and the TUI header shows the warning marker and pause reason

#### Scenario: usage JSON carries per-change budgets
- **WHEN** `loomwright usage --json` runs with a budgeted change and a budgeted quick task
- **THEN** the document's `budgets` map has an entry for each with spent, cap, percent, warning and pause reason fields

### Requirement: Budget pause report
A budget pause SHALL write the existing pause report `.factory/reports/<id>-paused.md` (the final
report `.factory/reports/<id>.md` stays reserved for `done`) with which cap was hit and its
scope, spend by role and by task, and exact recovery steps: `loomwright resume <id> --raise-budget
<tokens|cost>` for a change cap, or raise the exceeded `tokens.budgets.task` cap above cumulative
task spend, then run `loomwright retry <id> --task <task>` and `loomwright resume <id>` for a
task cap.

#### Scenario: Report states the cap, spend and resume command
- **WHEN** change `h1` pauses because `budgets.change.maxCost` was exceeded
- **THEN** `.factory/reports/h1-paused.md` names the change cost cap, lists spend by role and by task, and contains `loomwright resume h1 --raise-budget cost`

#### Scenario: Task-cap report prints the cap raise before retry and resume
- **WHEN** change `h1` pauses because task `1.1`'s cumulative spend exceeds `budgets.task.maxTokens`
- **THEN** `.factory/reports/h1-paused.md` names the task token cap and spend, tells the operator to raise `tokens.budgets.task.maxTokens` above it, and contains `loomwright retry h1 --task 1.1` and `loomwright resume h1` in that order

### Requirement: run and quick --max-cost one-off override
`loomwright run` and `loomwright quick` SHALL accept `--max-cost <usd>`, a positive number. It
overrides `budgets.change.maxCost` or `budgets.quick.maxCost` for that invocation and enables
cost enforcement for that cap even in `report` mode. A non-positive or non-numeric value is a
usage error (exit 2). For `run`, the override is recorded in run state so resume keeps it.

#### Scenario: run --max-cost enforces a cap in a report workspace
- **WHEN** `tokens.mode` is `"report"` and `loomwright run --max-cost 0.01` spends above that cost
- **THEN** the change pauses for budget with exit `6` and run state records the one-off cost cap

#### Scenario: quick --max-cost pauses the quick task
- **WHEN** `loomwright quick "fix typo" --max-cost 0.01` exceeds the cap
- **THEN** the quick task stops with a budget failure and the command exits `6`

#### Scenario: Invalid --max-cost is rejected
- **WHEN** `--max-cost 0` or `--max-cost abc` is passed to `run` or `quick`
- **THEN** the command exits `2` and names `--max-cost`

### Requirement: bench run enforces --max-cost during a run
`loomwright bench run --max-cost <usd>` SHALL use the shared budget accounting so a single
golden run is interrupted mid-turn when its spend reaches the cap, in addition to stopping before
starting further runs. It keeps exit code 1 and `stoppedReason: "cost-cap"` when it stops at the
cap and still refuses to start above the estimate.

#### Scenario: Mid-run spend reaches the bench cap
- **WHEN** bench run has `--max-cost 0.01` and the first golden task's turn reaches that cost mid-turn
- **THEN** that run's turn is interrupted, no further run starts, the result has `stoppedReason: "cost-cap"`, and the command exits `1`

#### Scenario: Between-run stopping still works
- **WHEN** the first run finishes at or above the cap without interruption
- **THEN** the next run does not start, `stoppedReason` is `"cost-cap"`, and the command exits `1`

### Requirement: doctor warns for unpriced configured models
`loomwright doctor` SHALL print a warning naming each model configured for a role or fallback
that has no built-in or configured price, and SHALL keep the check read-only and non-fatal. A
model with a price override or built-in price produces no such warning.

#### Scenario: Unknown model produces a warning
- **WHEN** a role uses `vendor/unknown-1` with no `tokens.prices` entry and `loomwright doctor` runs
- **THEN** doctor prints a warning naming `vendor/unknown-1` and still exits without failing the check

#### Scenario: Priced model produces no warning
- **WHEN** every configured model has a built-in price or a `tokens.prices` override
- **THEN** doctor prints no unpriced-model warning

### Requirement: Budget docs, ADR and changeset
`docs/cli.md` SHALL document `--max-cost`, `--raise-budget`, exit code 6 for budget pauses in
the exit-code table, and budget visibility; the configuration guide and README SHALL document
the `tokens` keys and defaults; `docs/events.md` SHALL document the budget events; ADR
`0067-token-cost-budgets.md` SHALL be indexed; a minor changeset SHALL be added.

#### Scenario: Docs describe the budget behaviour
- **WHEN** `docs/cli.md`, `docs/guide/configuration.md`, `README.md` and `docs/events.md` are read
- **THEN** they contain `budget.warning`, `budget.exceeded`, `budget.raised`, `--max-cost`, `--raise-budget`, `budgets.warnAt` and the exit code 6 budget pause note

#### Scenario: ADR-0067 is valid and indexed
- **WHEN** `docs/decisions/0067-token-cost-budgets.md` and the decisions index are read
- **THEN** the ADR has Context, Decision and Consequences and the index has its row

#### Scenario: A minor changeset is present
- **WHEN** `.changeset/` is read
- **THEN** a changeset exists for this change with a minor bump
