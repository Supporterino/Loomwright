## ADDED Requirements

### Requirement: The TUI shows spend against budget caps
The TUI view-model SHALL read a run's budget figures from `Factory.status()` and show spent
tokens and cost, the effective cap, the spent percentage and a warning marker at `warnAt` in the
run header and run list, plus the pause reason when paused for budget. `budget.warning` events
SHALL add an activity line; the TUI MUST NOT read budget or usage files directly.

#### Scenario: The header shows a warning marker
- **WHEN** a run has spent `850` tokens of a `1000` token cap with `warnAt` `0.8`
- **THEN** the run view-model reports a warning and the header renders spent, cap, `85%` and the warning marker

#### Scenario: A budget pause shows its reason
- **WHEN** a run's phase is `paused` with `pausedReason` `budget`
- **THEN** the run view-model exposes the budget pause reason and the header renders it

#### Scenario: A budget warning event adds an activity line
- **WHEN** the event tail receives `budget.warning`
- **THEN** the activity list gains a resolution line naming the scope, spent and cap
